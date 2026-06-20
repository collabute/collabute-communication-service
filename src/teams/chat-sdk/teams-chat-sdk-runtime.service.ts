import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ActionEvent, Chat, Message, Thread } from 'chat';
import type { TeamsAdapter } from '@chat-adapter/teams';
import { TeamsSuggestionService } from '../suggestions/teams-suggestion.service';
import { loadTeamsChatSdkModules } from './teams-chat-sdk.bridge';
import { TeamsChatSdkAgentService } from './teams-chat-sdk-agent.service';
import { TeamsChatSdkCommandService } from './teams-chat-sdk-command.service';
import { TeamsPrincipalResolverService } from './teams-principal-resolver.service';

interface TeamsRuntime {
  bot: Chat<{ teams: TeamsAdapter }>;
  teamsAdapter: TeamsAdapter;
}

interface BotActivityRaw {
  channelData?: { tenant?: { id?: string } };
  conversation?: { tenantId?: string };
}

/**
 * Chat SDK runtime for Microsoft Teams.
 *
 * Unlike Slack (per-workspace bot tokens), Teams uses one multi-tenant bot
 * for all connected tenants, so a single runtime serves every organization.
 * The tenant is resolved per-activity from the Bot Framework payload.
 */
@Injectable()
export class TeamsChatSdkRuntimeService implements OnModuleDestroy {
  private readonly logger = new Logger(TeamsChatSdkRuntimeService.name);
  private runtimePromise: Promise<TeamsRuntime> | null = null;

  constructor(
    private readonly agentService: TeamsChatSdkAgentService,
    private readonly commandService: TeamsChatSdkCommandService,
    private readonly configService: ConfigService,
    private readonly principalResolver: TeamsPrincipalResolverService,
    private readonly suggestionService: TeamsSuggestionService,
  ) {}

  isConfigured(): boolean {
    return Boolean(
      this.configService.get<string>('TEAMS_APP_ID') &&
      this.configService.get<string>('TEAMS_APP_PASSWORD'),
    );
  }

  /**
   * Hand a Bot Framework webhook request to the Chat SDK.
   * The Teams adapter performs its own Bot Framework JWT validation.
   */
  async handleWebhook(request: Request): Promise<globalThis.Response | null> {
    if (!this.isConfigured()) {
      return null;
    }

    const runtime = await this.getRuntime();
    return runtime.bot.webhooks.teams(request, {
      waitUntil: (task) => {
        void task.catch((error) => {
          this.logger.error('Teams Chat SDK background task failed', error);
        });
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    const runtime = await this.runtimePromise?.catch(() => null);
    if (runtime) {
      await runtime.bot.shutdown().catch(() => undefined);
    }
  }

  private getRuntime(): Promise<TeamsRuntime> {
    this.runtimePromise ??= this.createRuntime().catch((error) => {
      this.runtimePromise = null;
      throw error;
    });
    return this.runtimePromise;
  }

  private async createRuntime(): Promise<TeamsRuntime> {
    const modules = await loadTeamsChatSdkModules();
    const userName = this.configService.get<string>('TEAMS_CHAT_SDK_USER_NAME') ?? 'Collabute';
    const redisUrl = this.configService.get<string>('REDIS_URL');
    if (!redisUrl) {
      throw new Error('REDIS_URL is required for Teams Chat SDK state');
    }

    const state = modules.redisState.createRedisState({
      keyPrefix: 'collabute:teams-chat-sdk',
      url: redisUrl,
    });

    const teamsAdapter = modules.teams.createTeamsAdapter({
      appId: this.configService.get<string>('TEAMS_APP_ID'),
      appPassword: this.configService.get<string>('TEAMS_APP_PASSWORD'),
      appType: 'MultiTenant',
      userName,
    });

    const bot = new modules.chat.Chat({
      adapters: { teams: teamsAdapter },
      dedupeTtlMs: 10 * 60 * 1000,
      logger: 'warn',
      state,
      userName,
    });

    this.registerHandlers(bot);
    await bot.initialize();

    this.logger.log('Teams Chat SDK runtime initialized');
    return { bot, teamsAdapter };
  }

  private registerHandlers(bot: Chat<{ teams: TeamsAdapter }>): void {
    bot.onNewMention(async (thread: Thread, message: Message) => {
      await this.handleMessage(thread, message, { subscribe: true });
    });

    bot.onSubscribedMessage(async (thread: Thread, message: Message) => {
      await this.handleMessage(thread, message);
    });

    bot.onAction(async (event: ActionEvent) => {
      await this.handleAction(event);
    });
  }

  private async handleMessage(
    thread: Thread,
    message: Message,
    options?: { subscribe?: boolean },
  ): Promise<void> {
    const tenantId = this.extractTenantId(message);
    if (!tenantId) {
      this.logger.warn(`Could not resolve tenant for Teams message in thread ${thread.id}`);
      return;
    }

    const tenant = await this.principalResolver.getTenant(tenantId);
    if (!tenant) {
      await thread.post(
        'This Microsoft Teams tenant is not connected to Collabute. An admin can connect it from the Collabute desktop app settings.',
      );
      return;
    }

    const handledAsCommand = await this.commandService.maybeHandleCommand(
      tenant,
      thread,
      message.text,
    );
    if (handledAsCommand) {
      return;
    }

    await this.agentService.handleIncomingMessage(tenantId, thread, message, options);
  }

  private async handleAction(event: ActionEvent): Promise<void> {
    const data = (event.value ?? {}) as Record<string, unknown>;
    const suggestionId = typeof data.suggestionId === 'string' ? data.suggestionId : null;
    const organizationId = typeof data.organizationId === 'string' ? data.organizationId : null;
    if (!suggestionId || !organizationId || !event.thread) {
      return;
    }

    if (event.actionId === 'teams_suggestion_dismiss') {
      await this.suggestionService.updateStatus(organizationId, suggestionId, 'dismissed');
      await event.thread.post('Suggestion dismissed.');
      return;
    }

    if (event.actionId === 'teams_suggestion_send') {
      const result = await this.suggestionService.send(organizationId, 'system', suggestionId);
      await event.thread.post(
        result.success ? 'Suggestion sent.' : `Could not send suggestion: ${result.error}`,
      );
    }
  }

  private extractTenantId(message: Message): string | null {
    const raw = message.raw as BotActivityRaw | undefined;
    return raw?.channelData?.tenant?.id ?? raw?.conversation?.tenantId ?? null;
  }
}
