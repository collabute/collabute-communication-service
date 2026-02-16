import { z } from 'zod';

// URL verification challenge (sent when setting up Events API)
export const SlackUrlVerificationSchema = z.object({
  type: z.literal('url_verification'),
  token: z.string(),
  challenge: z.string(),
});

// Base event callback envelope
export const SlackEventCallbackSchema = z.object({
  type: z.literal('event_callback'),
  token: z.string(),
  team_id: z.string(),
  api_app_id: z.string(),
  event: z
    .object({
      type: z.string(),
    })
    .passthrough(),
  event_id: z.string(),
  event_time: z.number(),
});

// Combined schema for incoming Slack events
export const SlackEventPayloadSchema = z.discriminatedUnion('type', [
  SlackUrlVerificationSchema,
  SlackEventCallbackSchema,
]);

export type SlackUrlVerification = z.infer<typeof SlackUrlVerificationSchema>;
export type SlackEventCallback = z.infer<typeof SlackEventCallbackSchema>;
export type SlackEventPayload = z.infer<typeof SlackEventPayloadSchema>;

// Specific event types

export const ReactionAddedEventSchema = z.object({
  type: z.literal('reaction_added'),
  user: z.string(),
  reaction: z.string(),
  item: z.object({
    type: z.string(),
    channel: z.string(),
    ts: z.string(),
  }),
  item_user: z.string().optional(),
  event_ts: z.string(),
});

export const ReactionRemovedEventSchema = z.object({
  type: z.literal('reaction_removed'),
  user: z.string(),
  reaction: z.string(),
  item: z.object({
    type: z.string(),
    channel: z.string(),
    ts: z.string(),
  }),
  item_user: z.string().optional(),
  event_ts: z.string(),
});

export const AppMentionEventSchema = z.object({
  type: z.literal('app_mention'),
  user: z.string(),
  text: z.string(),
  ts: z.string(),
  channel: z.string(),
  event_ts: z.string(),
  thread_ts: z.string().optional(),
});

export const MessageEventSchema = z.object({
  type: z.literal('message'),
  subtype: z.string().optional(),
  user: z.string().optional(),
  text: z.string().optional(),
  ts: z.string(),
  channel: z.string(),
  channel_type: z.string().optional(),
  event_ts: z.string(),
  thread_ts: z.string().optional(),
});

export const AppUninstalledEventSchema = z.object({
  type: z.literal('app_uninstalled'),
});

export const TokensRevokedEventSchema = z.object({
  type: z.literal('tokens_revoked'),
  tokens: z.object({
    oauth: z.array(z.string()).optional(),
    bot: z.array(z.string()).optional(),
  }),
});

export const MemberJoinedChannelEventSchema = z.object({
  type: z.literal('member_joined_channel'),
  user: z.string(),
  channel: z.string(),
  channel_type: z.string(),
  team: z.string(),
  inviter: z.string().optional(),
  event_ts: z.string(),
});

// ============================================================================
// Slack AI Agent Events (Phase 7)
// ============================================================================

export const AssistantThreadStartedEventSchema = z.object({
  type: z.literal('assistant_thread_started'),
  assistant_thread: z.object({
    user_id: z.string(),
    context: z.object({
      channel_id: z.string(),
      team_id: z.string(),
      enterprise_id: z.string().optional(),
    }),
  }),
  event_ts: z.string(),
});

export const AssistantThreadContextChangedEventSchema = z.object({
  type: z.literal('assistant_thread_context_changed'),
  assistant_thread: z.object({
    user_id: z.string(),
    context: z.object({
      channel_id: z.string(),
      team_id: z.string(),
      enterprise_id: z.string().optional(),
    }),
  }),
  event_ts: z.string(),
});

export type ReactionAddedEvent = z.infer<typeof ReactionAddedEventSchema>;
export type ReactionRemovedEvent = z.infer<typeof ReactionRemovedEventSchema>;
export type AppMentionEvent = z.infer<typeof AppMentionEventSchema>;
export type MessageEvent = z.infer<typeof MessageEventSchema>;
export type AppUninstalledEvent = z.infer<typeof AppUninstalledEventSchema>;
export type TokensRevokedEvent = z.infer<typeof TokensRevokedEventSchema>;
export type MemberJoinedChannelEvent = z.infer<
  typeof MemberJoinedChannelEventSchema
>;
export type AssistantThreadStartedEvent = z.infer<
  typeof AssistantThreadStartedEventSchema
>;
export type AssistantThreadContextChangedEvent = z.infer<
  typeof AssistantThreadContextChangedEventSchema
>;

export type SlackEvent =
  | ReactionAddedEvent
  | ReactionRemovedEvent
  | AppMentionEvent
  | MessageEvent
  | AppUninstalledEvent
  | TokensRevokedEvent
  | MemberJoinedChannelEvent
  | AssistantThreadStartedEvent
  | AssistantThreadContextChangedEvent;

// Internal event names for Inngest
export const SLACK_INNGEST_EVENTS = {
  REACTION_ADDED: 'slack/reaction.added',
  REACTION_REMOVED: 'slack/reaction.removed',
  APP_MENTION: 'slack/app.mention',
  MESSAGE_RECEIVED: 'slack/message.received',
  APP_UNINSTALLED: 'slack/app.uninstalled',
  TOKENS_REVOKED: 'slack/tokens.revoked',
  MEMBER_JOINED: 'slack/member.joined',
  // AI Agent events
  ASSISTANT_THREAD_STARTED: 'slack/assistant.thread_started',
  ASSISTANT_THREAD_CONTEXT_CHANGED: 'slack/assistant.context_changed',
  ASSISTANT_MESSAGE: 'slack/assistant.message',
} as const;

export interface SlackEventContext {
  teamId: string;
  eventId: string;
  eventTime: number;
}
