import { Injectable, Logger } from '@nestjs/common';
import { inngest } from '../inngest/inngest.client';
import { INNGEST_EVENTS } from '../inngest/inngest.types';
import {
  type SlackEventCallback,
  type ReactionAddedEvent,
  type ReactionRemovedEvent,
  type AppMentionEvent,
  type MessageEvent,
  type TokensRevokedEvent,
  type AssistantThreadStartedEvent,
  type AssistantThreadContextChangedEvent,
  ReactionAddedEventSchema,
  ReactionRemovedEventSchema,
  AppMentionEventSchema,
  MessageEventSchema,
  TokensRevokedEventSchema,
  AssistantThreadStartedEventSchema,
  AssistantThreadContextChangedEventSchema,
} from './types/events.types';
import { SlackAgentService } from './agent';

@Injectable()
export class SlackEventsService {
  private readonly logger = new Logger(SlackEventsService.name);

  constructor(private readonly agentService: SlackAgentService) {}

  async handleEvent(payload: SlackEventCallback): Promise<void> {
    const {
      event,
      team_id: teamId,
      event_id: eventId,
      event_time: eventTime,
    } = payload;
    const eventType = event.type;

    this.logger.log(`Received Slack event: ${eventType} from team ${teamId}`);

    const context = { teamId, eventId, eventTime };

    switch (eventType) {
      case 'reaction_added':
        await this.handleReactionAdded(event as ReactionAddedEvent, context);
        break;

      case 'reaction_removed':
        await this.handleReactionRemoved(
          event as ReactionRemovedEvent,
          context,
        );
        break;

      case 'app_mention':
        await this.handleAppMention(event as AppMentionEvent, context);
        break;

      case 'message':
        await this.handleMessage(event as MessageEvent, context);
        break;

      case 'app_uninstalled':
        await this.handleAppUninstalled(context);
        break;

      case 'tokens_revoked':
        await this.handleTokensRevoked(event as TokensRevokedEvent, context);
        break;

      // AI Agent events (Phase 7)
      case 'assistant_thread_started':
        await this.handleAssistantThreadStarted(
          event as AssistantThreadStartedEvent,
          context,
        );
        break;

      case 'assistant_thread_context_changed':
        await this.handleAssistantContextChanged(
          event as AssistantThreadContextChangedEvent,
          context,
        );
        break;

      default:
        this.logger.debug(`Unhandled event type: ${eventType}`);
    }
  }

  private async handleReactionAdded(
    event: ReactionAddedEvent,
    context: { teamId: string; eventId: string; eventTime: number },
  ): Promise<void> {
    const parsed = ReactionAddedEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn('Invalid reaction_added event', parsed.error);
      return;
    }

    await inngest.send({
      name: INNGEST_EVENTS.SLACK_REACTION_ADDED,
      data: { ...context, event: parsed.data },
    });

    this.logger.debug(`Dispatched reaction_added event for ${event.reaction}`);
  }

  private async handleReactionRemoved(
    event: ReactionRemovedEvent,
    context: { teamId: string; eventId: string; eventTime: number },
  ): Promise<void> {
    const parsed = ReactionRemovedEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn('Invalid reaction_removed event', parsed.error);
      return;
    }

    await inngest.send({
      name: INNGEST_EVENTS.SLACK_REACTION_REMOVED,
      data: { ...context, event: parsed.data },
    });

    this.logger.debug(
      `Dispatched reaction_removed event for ${event.reaction}`,
    );
  }

  private async handleAppMention(
    event: AppMentionEvent,
    context: { teamId: string; eventId: string; eventTime: number },
  ): Promise<void> {
    const parsed = AppMentionEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn('Invalid app_mention event', parsed.error);
      return;
    }

    await inngest.send({
      name: INNGEST_EVENTS.SLACK_APP_MENTION,
      data: { ...context, event: parsed.data },
    });

    this.logger.debug(`Dispatched app_mention event from ${event.user}`);
  }

  private async handleMessage(
    event: MessageEvent,
    context: { teamId: string; eventId: string; eventTime: number },
  ): Promise<void> {
    // Skip bot messages and message subtypes we don't care about
    if (
      event.subtype === 'bot_message' ||
      event.subtype === 'message_changed'
    ) {
      return;
    }

    const parsed = MessageEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn('Invalid message event', parsed.error);
      return;
    }

    // Check if this is a DM to the bot (AI agent message)
    if (event.channel_type === 'im' && event.user && event.text) {
      this.logger.log(`Agent DM received from ${event.user}`);
      await this.agentService.handleDirectMessage({
        teamId: context.teamId,
        channelId: event.channel,
        userId: event.user,
        slackUserId: event.user,
        text: event.text,
        threadTs: event.thread_ts,
        eventTs: event.event_ts,
      });
      return;
    }

    await inngest.send({
      name: INNGEST_EVENTS.SLACK_MESSAGE_RECEIVED,
      data: { ...context, event: parsed.data },
    });

    this.logger.debug(`Dispatched message event in channel ${event.channel}`);
  }

  private async handleAppUninstalled(context: {
    teamId: string;
    eventId: string;
    eventTime: number;
  }): Promise<void> {
    await inngest.send({
      name: INNGEST_EVENTS.SLACK_APP_UNINSTALLED,
      data: context,
    });

    this.logger.log(`App uninstalled from team ${context.teamId}`);
  }

  private async handleTokensRevoked(
    event: TokensRevokedEvent,
    context: { teamId: string; eventId: string; eventTime: number },
  ): Promise<void> {
    const parsed = TokensRevokedEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn('Invalid tokens_revoked event', parsed.error);
      return;
    }

    await inngest.send({
      name: INNGEST_EVENTS.SLACK_TOKENS_REVOKED,
      data: { ...context, tokens: parsed.data.tokens },
    });

    this.logger.log(`Tokens revoked for team ${context.teamId}`);
  }

  // ============================================================================
  // AI Agent Event Handlers (Phase 7)
  // ============================================================================

  private async handleAssistantThreadStarted(
    event: AssistantThreadStartedEvent,
    context: { teamId: string; eventId: string; eventTime: number },
  ): Promise<void> {
    const parsed = AssistantThreadStartedEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn('Invalid assistant_thread_started event', parsed.error);
      return;
    }

    const { user_id: userId, context: threadContext } =
      parsed.data.assistant_thread;

    this.logger.log(
      `Assistant thread started: user=${userId}, channel=${threadContext.channel_id}`,
    );

    // Handle synchronously - set initial prompts
    await this.agentService.handleThreadStarted(
      context.teamId,
      userId,
      threadContext.channel_id,
    );
  }

  private async handleAssistantContextChanged(
    event: AssistantThreadContextChangedEvent,
    context: { teamId: string; eventId: string; eventTime: number },
  ): Promise<void> {
    void context;
    const parsed = AssistantThreadContextChangedEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn(
        'Invalid assistant_thread_context_changed event',
        parsed.error,
      );
      return;
    }

    const { user_id: userId, context: threadContext } =
      parsed.data.assistant_thread;

    this.logger.debug(
      `Assistant context changed: user=${userId}, channel=${threadContext.channel_id}`,
    );

    // Context changes are informational - no action needed currently
  }
}
