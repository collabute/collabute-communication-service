import type { NotificationChannel, NotificationStatus } from '../database';
import type {
  ReactionAddedEvent,
  ReactionRemovedEvent,
  AppMentionEvent,
  MessageEvent,
  SlackEventContext,
} from '../slack/types/events.types';

// Events emitted by Communication Service
export interface NotificationSentEventData {
  userId: string;
  taskId: string;
  channel: NotificationChannel;
  status: NotificationStatus;
}

// Slack event data types
export interface SlackReactionEventData extends SlackEventContext {
  event: ReactionAddedEvent | ReactionRemovedEvent;
}

export interface SlackAppMentionEventData extends SlackEventContext {
  event: AppMentionEvent;
}

export interface SlackMessageEventData extends SlackEventContext {
  event: MessageEvent;
}

export type SlackAppUninstalledEventData = SlackEventContext;

export interface SlackTokensRevokedEventData extends SlackEventContext {
  tokens: {
    oauth?: string[];
    bot?: string[];
  };
}

/**
 * Standalone type (does not extend SlackEventContext) because this event
 * is synthesized from a reaction_added event after enrichment, not directly
 * from a raw Slack event. It carries pre-resolved org/user IDs.
 */
export interface SlackDecisionMarkedEventData {
  organizationId: string;
  channelId: string;
  threadTs: string;
  messageTs: string;
  emoji: string;
  reactingUserId: string;
  reactingSlackUserId: string;
}

// Event names
export const INNGEST_EVENTS = {
  NOTIFICATION_SENT: 'communication/notification.sent',
  // Slack events
  SLACK_REACTION_ADDED: 'slack/reaction.added',
  SLACK_REACTION_REMOVED: 'slack/reaction.removed',
  SLACK_APP_MENTION: 'slack/app.mention',
  SLACK_MESSAGE_RECEIVED: 'slack/message.received',
  SLACK_APP_UNINSTALLED: 'slack/app.uninstalled',
  SLACK_TOKENS_REVOKED: 'slack/tokens.revoked',
  SLACK_DECISION_MARKED: 'slack/decision.marked',
  // Suggestion events
  SUGGESTION_GENERATE: 'suggestion/generate',
  SUGGESTION_CREATED: 'suggestion/created',
  SUGGESTION_SENT: 'suggestion/sent',
  SUGGESTION_SKIPPED: 'suggestion/skipped',
  SLACK_PROACTIVE_TRIGGER: 'slack/proactive.trigger',
  TEAMS_PROACTIVE_TRIGGER: 'teams/proactive.trigger',
} as const;

export type InngestEventName = (typeof INNGEST_EVENTS)[keyof typeof INNGEST_EVENTS];

// Suggestion event data types
export interface SuggestionGenerateEventData {
  trigger: string;
  organizationId: string;
  userId: string;
  contextType: string;
  contextId: string;
  metadata: Record<string, unknown>;
}

export interface SuggestionCreatedEventData {
  suggestionId: string;
  organizationId: string;
  userId: string;
  contextType: string;
  contextId: string;
  preview: string;
}

export interface SuggestionSentEventData {
  suggestionId: string;
  recipientId: string;
  messageTs: string;
}

export interface SuggestionSkippedEventData {
  suggestionId: string;
  organizationId: string;
  userId: string;
}

// Cross-service notification event for WebSocket push
// Meeting service listens to this and pushes to connected clients
export interface SuggestionReadyNotificationData {
  userId: string;
  organizationId: string;
  suggestion: {
    id: string;
    contextType: string;
    contextId: string;
    preview: string;
  };
}

export interface SlackProactiveTriggerEventData {
  organizationId: string;
  userId: string;
  proactiveType:
    | 'post_meeting_auto_draft'
    | 'owner_nudge_reminder'
    | 'blocker_escalation_alert'
    | 'decision_broadcast_suggestion'
    | 'no_response_follow_up';
  meetingId?: string;
  taskId?: string;
  contextId?: string;
  recipientId?: string;
  recipientType?: 'user' | 'channel';
  severity?: 'low' | 'med' | 'high';
  evidenceSnippet?: string;
  dryRun?: boolean;
}

export type TeamsProactiveTriggerEventData = SlackProactiveTriggerEventData;
