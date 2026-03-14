import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  ActionEvent,
  AssistantContextChangedEvent,
  AssistantThreadStartedEvent,
  Chat,
  Message,
  ReactionEvent,
  Thread,
} from 'chat';
import type { SlackAdapter } from '@chat-adapter/slack';
import { eq } from 'drizzle-orm';
import { TokenEncryptionService } from '../../common';
import { DrizzleService, slackWorkspaces } from '../../database';
import { SlackEventsService } from '../slack-events.service';
import { SlackInteractiveService } from '../slack-interactive.service';
import type { SlackInteractivePayload } from '../types/interactive.types';
import type { SlackEventCallback } from '../types/events.types';
import { loadChatSdkModules } from './slack-chat-sdk.bridge';
import { SlackChatSdkAgentService } from './slack-chat-sdk-agent.service';
import { SlackChatSdkCommandService } from './slack-chat-sdk-command.service';
import type { SlackWorkspaceRef } from './slack-chat-sdk.types';

interface WorkspaceRuntime {
  bot: Chat<{ slack: SlackAdapter }>;
  fingerprint: string;
  slackAdapter: SlackAdapter;
  workspace: SlackWorkspaceRef;
}

interface WorkspaceRecord extends SlackWorkspaceRef {
  accessToken: string;
  botUserId: string;
}

@Injectable()
export class SlackChatSdkRuntimeService implements OnModuleDestroy {
  private readonly logger = new Logger(SlackChatSdkRuntimeService.name);
  private readonly runtimeCache = new Map<string, Promise<WorkspaceRuntime>>();

  constructor(
    private readonly agentService: SlackChatSdkAgentService,
    private readonly commandService: SlackChatSdkCommandService,
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly eventsService: SlackEventsService,
    private readonly interactiveService: SlackInteractiveService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {}

  async handleWebhook(
    teamId: string,
    request: Request,
  ): Promise<globalThis.Response | null> {
    const runtime = await this.getRuntime(teamId);
    if (!runtime) {
      return null;
    }

    return runtime.bot.webhooks.slack(request, {
      waitUntil: (task) => {
        void task.catch((error) => {
          this.logger.error('Slack Chat SDK background task failed', error);
        });
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    for (const runtimePromise of this.runtimeCache.values()) {
      const runtime = await runtimePromise.catch(() => null);
      if (runtime) {
        await runtime.bot.shutdown().catch(() => undefined);
      }
    }
  }

  private async createRuntime(
    workspace: WorkspaceRecord,
    fingerprint: string,
  ): Promise<WorkspaceRuntime> {
    const modules = await loadChatSdkModules();
    const userName =
      this.configService.get<string>('SLACK_CHAT_SDK_USER_NAME') ??
      'collabute';
    const signingSecret =
      this.configService.get<string>('SLACK_SIGNING_SECRET') ?? '';
    const redisUrl = this.configService.get<string>('REDIS_URL');
    if (!redisUrl) {
      throw new Error('REDIS_URL is required for Slack Chat SDK state');
    }
    const botToken = this.tokenEncryption.decrypt(workspace.accessToken);
    const state = modules.redisState.createRedisState({
      keyPrefix: `collabute:slack-chat-sdk:${workspace.teamId}`,
      url: redisUrl,
    });
    const slackAdapter = modules.slack.createSlackAdapter({
      botToken,
      botUserId: workspace.botUserId,
      signingSecret,
      userName,
    });
    const bot = new modules.chat.Chat({
      adapters: { slack: slackAdapter },
      dedupeTtlMs: 10 * 60 * 1000,
      logger: 'warn',
      state,
      userName,
    });

    this.registerHandlers(bot, slackAdapter, workspace);
    await bot.initialize();

    return {
      bot,
      fingerprint,
      slackAdapter,
      workspace,
    };
  }

  private async getRuntime(teamId: string): Promise<WorkspaceRuntime | null> {
    const workspace = await this.getWorkspaceRecord(teamId);
    if (!workspace) {
      return null;
    }

    const fingerprint = `${workspace.accessToken}:${workspace.botUserId}`;
    const cachedPromise = this.runtimeCache.get(teamId);
    if (cachedPromise) {
      const cached = await cachedPromise.catch(() => null);
      if (cached && cached.fingerprint === fingerprint) {
        return cached;
      }

      if (cached) {
        await cached.bot.shutdown().catch(() => undefined);
      }
    }

    const runtimePromise = this.createRuntime(workspace, fingerprint).catch(
      (error) => {
        this.runtimeCache.delete(teamId);
        throw error;
      },
    );
    this.runtimeCache.set(teamId, runtimePromise);
    return runtimePromise;
  }

  private async getWorkspaceRecord(
    teamId: string,
  ): Promise<WorkspaceRecord | null> {
    const [workspace] = await this.drizzle.db
      .select({
        accessToken: slackWorkspaces.accessToken,
        botUserId: slackWorkspaces.botUserId,
        organizationId: slackWorkspaces.organizationId,
        teamId: slackWorkspaces.teamId,
        teamName: slackWorkspaces.teamName,
        workspaceId: slackWorkspaces.id,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    return workspace ?? null;
  }

  private registerHandlers(
    bot: Chat<{ slack: SlackAdapter }>,
    slackAdapter: SlackAdapter,
    workspace: SlackWorkspaceRef,
  ): void {
    bot.onAssistantThreadStarted(async (event: AssistantThreadStartedEvent) => {
      await this.agentService.handleAssistantThreadStarted(
        workspace,
        slackAdapter,
        event,
      );
    });

    bot.onAssistantContextChanged(
      async (event: AssistantContextChangedEvent) => {
        await this.agentService.handleAssistantContextChanged(
          workspace,
          event.threadId,
          event.context,
        );
      },
    );

    bot.onNewMention(async (thread: Thread, message: Message) => {
      await this.agentService.handleIncomingMessage(
        workspace,
        slackAdapter,
        thread,
        message,
        { subscribe: true },
      );
    });

    bot.onSubscribedMessage(async (thread: Thread, message: Message) => {
      await this.agentService.handleIncomingMessage(
        workspace,
        slackAdapter,
        thread,
        message,
      );
    });

    bot.onSlashCommand('/collabute', async (event) => {
      await this.commandService.handleSlashCommand(workspace, event);
    });

    bot.onAction(async (event: ActionEvent) => {
      const raw = event.raw as SlackInteractivePayload;
      if (raw.type !== 'block_actions') {
        return;
      }

      await this.interactiveService.handleInteraction(raw);
    });

    bot.onReaction(async (event: ReactionEvent) => {
      const raw = event.raw as Record<string, unknown>;
      if (raw.type !== 'reaction_added' && raw.type !== 'reaction_removed') {
        return;
      }

      await this.eventsService.handleEvent({
        api_app_id: 'chat-sdk',
        event: raw as SlackEventCallback['event'],
        event_id:
          typeof raw.event_ts === 'string'
            ? `chat-sdk:${raw.event_ts}`
            : `chat-sdk:${Date.now()}`,
        event_time:
          typeof raw.event_ts === 'string'
            ? parseInt(raw.event_ts.split('.')[0] ?? '0', 10)
            : Math.floor(Date.now() / 1000),
        team_id: workspace.teamId,
        token: 'chat-sdk',
        type: 'event_callback',
      });
    });
  }
}
