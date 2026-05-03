import { z } from 'zod';
import type { SlackChannelAccessCapabilities } from './slack-channel-access.util';

export type { SlackChannelAccessCapabilities } from './slack-channel-access.util';

export const SlackOAuthCallbackSchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

export const SendMessageSchema = z.object({
  channelId: z.string(),
  text: z.string().min(1),
  blocks: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const SendDmSchema = z.object({
  slackUserId: z.string(),
  text: z.string().min(1),
  blocks: z.array(z.record(z.string(), z.unknown())).optional(),
});

export type SlackOAuthCallbackInput = z.infer<typeof SlackOAuthCallbackSchema>;
export type SendMessageInput = z.infer<typeof SendMessageSchema>;
export type SendDmInput = z.infer<typeof SendDmSchema>;

export interface SlackUser {
  id: string;
  name: string;
  realName?: string;
  email?: string;
  isBot: boolean;
  isDeleted: boolean;
  profile?: {
    email?: string;
    displayName?: string;
    realName?: string;
    image72?: string;
  };
}

export interface SlackChannel {
  id: string;
  name: string;
  isPrivate: boolean;
  isMember: boolean;
}

export interface SlackChannelInfo extends SlackChannel {
  topic?: string;
  purpose?: string;
  memberCount?: number;
  created?: number;
}

export interface SlackMessage {
  ts: string;
  text: string;
  userId?: string;
  userName?: string;
  channelId: string;
  channelName?: string;
  threadTs?: string;
  replyCount?: number;
  timestamp: string;
}

export interface SlackSearchResult {
  messages: SlackMessage[];
  total: number;
}

export interface SlackWorkspaceInfo {
  id: string;
  teamId: string;
  teamName: string;
  isConnected: boolean;
  botUserId?: string;
}

export interface SlackWorkspaceConnectionStatus {
  workspaceId: string;
  workspaceName: string;
  installedAt: Date | null;
  capabilities: SlackChannelAccessCapabilities | null;
  warnings: string[];
}

export interface UserMatchResult {
  slackUserId: string;
  slackUsername: string | null;
  slackEmail: string | null;
  platformUserId: string | null;
  confidence: number;
}

export interface SlackOAuthResponse {
  ok: boolean;
  access_token?: string;
  scope?: string;
  team?: {
    id: string;
    name: string;
  };
  bot_user_id?: string;
  authed_user?: {
    id: string;
  };
  error?: string;
}

// Reactions
export const AddReactionSchema = z.object({
  channel: z.string(),
  timestamp: z.string(),
  emoji: z.string(),
});

export const RemoveReactionSchema = z.object({
  channel: z.string(),
  timestamp: z.string(),
  emoji: z.string(),
});

export const GetReactionsSchema = z.object({
  channel: z.string(),
  timestamp: z.string(),
});

export type AddReactionInput = z.infer<typeof AddReactionSchema>;
export type RemoveReactionInput = z.infer<typeof RemoveReactionSchema>;
export type GetReactionsInput = z.infer<typeof GetReactionsSchema>;

export interface SlackReaction {
  name: string;
  count: number;
  users: string[];
}

export interface SlackReactionsResponse {
  channel: string;
  timestamp: string;
  reactions: SlackReaction[];
}

// Match Participants
export const MatchParticipantsSchema = z.object({
  meetingId: z.string(),
  participantEmails: z.array(z.string().email()),
});

export type MatchParticipantsInput = z.infer<typeof MatchParticipantsSchema>;

export type MatchConfidence = 'high' | 'medium' | 'low' | 'none';

export interface SlackRecipientMatch {
  participantEmail: string;
  participantName: string;
  slackUserId: string | null;
  slackUserName: string | null;
  slackAvatarUrl: string | null;
  matchConfidence: MatchConfidence;
}

export interface MatchParticipantsResponse {
  matches: SlackRecipientMatch[];
}

// Channel monitors
export const CreateChannelMonitorSchema = z.object({
  channelId: z.string().min(1),
  channelName: z.string().trim().min(1).optional(),
  filterKeywords: z.array(z.string().trim().min(1)).max(25).optional(),
  monitorThreads: z.boolean().default(true),
});

export const UpdateChannelMonitorSchema = z.object({
  isActive: z.boolean().optional(),
  filterKeywords: z.array(z.string().trim().min(1)).max(25).nullable().optional(),
  monitorThreads: z.boolean().optional(),
});

export type CreateChannelMonitorInput = z.infer<typeof CreateChannelMonitorSchema>;
export type UpdateChannelMonitorInput = z.infer<typeof UpdateChannelMonitorSchema>;

export interface ChannelMonitor {
  id: string;
  organizationId: string;
  channelId: string;
  channelName: string | null;
  isActive: boolean;
  filterKeywords: string[] | null;
  monitorThreads: boolean;
  createdAt: string;
  updatedAt: string;
}

// Meeting share endpoint
export const ShareToSlackSourceEnum = z.enum(['manual', 'proactive']);
export const ShareToSlackRecipientTypeEnum = z.enum(['user', 'channel']);

export const ShareMeetingToSlackSchema = z.object({
  meetingId: z.string().min(1),
  recipientType: ShareToSlackRecipientTypeEnum,
  recipientId: z.string().min(1),
  messageOverride: z.string().min(1).optional(),
  source: ShareToSlackSourceEnum.default('manual'),
});

export type ShareMeetingToSlackInput = z.infer<typeof ShareMeetingToSlackSchema>;

export interface ShareMeetingToSlackResult {
  success: boolean;
  messageId?: string;
  errorCode?: string;
  errorMessage?: string;
}

// Proactive Slack features
export const SlackProactiveTypeEnum = z.enum([
  'post_meeting_auto_draft',
  'owner_nudge_reminder',
  'blocker_escalation_alert',
  'decision_broadcast_suggestion',
  'no_response_follow_up',
]);
export type SlackProactiveType = z.infer<typeof SlackProactiveTypeEnum>;

export const SlackProactiveFeatureTogglesSchema = z.object({
  postMeetingAutoDraft: z.boolean(),
  ownerNudgeReminders: z.boolean(),
  blockerEscalationAlerts: z.boolean(),
  decisionBroadcastSuggestions: z.boolean(),
  noResponseFollowUp: z.boolean(),
});

export const SlackProactiveConfigSchema = z.object({
  enabled: z.boolean(),
  approvalRequired: z.boolean(),
  quietHoursStart: z.string(),
  quietHoursEnd: z.string(),
  timezone: z.string(),
  confidenceThreshold: z.number().min(0).max(1),
  features: SlackProactiveFeatureTogglesSchema,
});

export const UpdateSlackProactiveConfigSchema = z.object({
  enabled: z.boolean().optional(),
  approvalRequired: z.boolean().optional(),
  quietHoursStart: z.string().optional(),
  quietHoursEnd: z.string().optional(),
  timezone: z.string().optional(),
  confidenceThreshold: z.number().min(0).max(1).optional(),
  features: SlackProactiveFeatureTogglesSchema.partial().optional(),
});

export const SlackProactiveRunSchema = z.object({
  proactiveType: SlackProactiveTypeEnum,
  meetingId: z.string().optional(),
  taskId: z.string().optional(),
  contextId: z.string().optional(),
  recipientId: z.string().optional(),
  recipientType: ShareToSlackRecipientTypeEnum.optional(),
  severity: z.enum(['low', 'med', 'high']).optional(),
  evidenceSnippet: z.string().max(300).optional(),
  dryRun: z.boolean().optional().default(false),
});

export const InternalSlackProactiveTriggerSchema = SlackProactiveRunSchema.extend({
  userId: z.string().min(1).optional(),
});

export type SlackProactiveConfig = z.infer<typeof SlackProactiveConfigSchema>;
export type UpdateSlackProactiveConfigInput = z.infer<typeof UpdateSlackProactiveConfigSchema>;
export type SlackProactiveRunInput = z.infer<typeof SlackProactiveRunSchema>;
export type InternalSlackProactiveTriggerInput = z.infer<
  typeof InternalSlackProactiveTriggerSchema
>;

export interface SlackProactiveRunResult {
  success: boolean;
  createdSuggestionIds?: string[];
  reason?: string;
}
