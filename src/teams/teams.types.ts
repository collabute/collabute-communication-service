import { z } from 'zod';

export const TeamsOAuthCallbackSchema = z.object({
  tenant: z.string().optional(),
  state: z.string().optional(),
  admin_consent: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

export const SendChannelMessageSchema = z.object({
  teamId: z.string().optional(),
  channelId: z.string(),
  text: z.string().min(1),
  card: z.record(z.string(), z.unknown()).optional(),
});

export const SendDmSchema = z.object({
  aadUserId: z.string(),
  text: z.string().min(1),
  card: z.record(z.string(), z.unknown()).optional(),
});

export type TeamsOAuthCallbackInput = z.infer<typeof TeamsOAuthCallbackSchema>;
export type SendChannelMessageInput = z.infer<typeof SendChannelMessageSchema>;
export type SendDmInput = z.infer<typeof SendDmSchema>;

export interface TeamsUser {
  id: string;
  displayName: string;
  email?: string;
  userPrincipalName?: string;
}

export interface TeamsTeam {
  id: string;
  name: string;
  description?: string;
}

export interface TeamsChannel {
  id: string;
  teamId: string;
  teamName?: string;
  name: string;
  channelType: 'standard' | 'private' | 'shared';
  /** Whether the Collabute app is installed in the parent team. */
  appInstalled: boolean;
}

export interface TeamsMessage {
  id: string;
  text: string;
  userId?: string;
  userName?: string;
  teamId?: string;
  channelId: string;
  replyToId?: string;
  createdAt: string;
}

export interface TeamsTenantConnectionStatus {
  tenantRecordId: string;
  tenantId: string;
  tenantName: string | null;
  installedAt: Date | null;
  botInstalled: boolean;
  warnings: string[];
}

export interface UserMatchResult {
  aadUserId: string;
  teamsDisplayName: string | null;
  teamsEmail: string | null;
  platformUserId: string | null;
  confidence: number;
}

// Match Participants
export const MatchParticipantsSchema = z.object({
  meetingId: z.string(),
  participantEmails: z.array(z.string().email()),
});

export type MatchParticipantsInput = z.infer<typeof MatchParticipantsSchema>;

export type MatchConfidence = 'high' | 'medium' | 'low' | 'none';

export interface TeamsRecipientMatch {
  participantEmail: string;
  participantName: string;
  aadUserId: string | null;
  teamsUserName: string | null;
  teamsAvatarUrl: string | null;
  matchConfidence: MatchConfidence;
}

export interface MatchParticipantsResponse {
  matches: TeamsRecipientMatch[];
}

// Channel monitors
export const CreateChannelMonitorSchema = z.object({
  teamId: z.string().min(1),
  teamName: z.string().trim().min(1).optional(),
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
  teamId: string;
  teamName: string | null;
  channelId: string;
  channelName: string | null;
  isActive: boolean;
  filterKeywords: string[] | null;
  monitorThreads: boolean;
  createdAt: string;
  updatedAt: string;
}

// Meeting share endpoint
export const ShareToTeamsSourceEnum = z.enum(['manual', 'proactive']);
export const ShareToTeamsRecipientTypeEnum = z.enum(['user', 'channel']);

export const ShareMeetingToTeamsSchema = z.object({
  meetingId: z.string().min(1),
  recipientType: ShareToTeamsRecipientTypeEnum,
  recipientId: z.string().min(1),
  /** Required for channel shares unless recipientId is 'default'. */
  teamId: z.string().min(1).optional(),
  messageOverride: z.string().min(1).optional(),
  source: ShareToTeamsSourceEnum.default('manual'),
});

export type ShareMeetingToTeamsInput = z.infer<typeof ShareMeetingToTeamsSchema>;

export interface ShareMeetingToTeamsResult {
  success: boolean;
  messageId?: string;
  errorCode?: string;
  errorMessage?: string;
}

// Proactive Teams features
export const TeamsProactiveTypeEnum = z.enum([
  'post_meeting_auto_draft',
  'owner_nudge_reminder',
  'blocker_escalation_alert',
  'decision_broadcast_suggestion',
  'no_response_follow_up',
]);
export type TeamsProactiveType = z.infer<typeof TeamsProactiveTypeEnum>;

export const TeamsProactiveFeatureTogglesSchema = z.object({
  postMeetingAutoDraft: z.boolean(),
  ownerNudgeReminders: z.boolean(),
  blockerEscalationAlerts: z.boolean(),
  decisionBroadcastSuggestions: z.boolean(),
  noResponseFollowUp: z.boolean(),
});

export const TeamsProactiveConfigSchema = z.object({
  enabled: z.boolean(),
  approvalRequired: z.boolean(),
  quietHoursStart: z.string(),
  quietHoursEnd: z.string(),
  timezone: z.string(),
  confidenceThreshold: z.number().min(0).max(1),
  features: TeamsProactiveFeatureTogglesSchema,
});

export const UpdateTeamsProactiveConfigSchema = z.object({
  enabled: z.boolean().optional(),
  approvalRequired: z.boolean().optional(),
  quietHoursStart: z.string().optional(),
  quietHoursEnd: z.string().optional(),
  timezone: z.string().optional(),
  confidenceThreshold: z.number().min(0).max(1).optional(),
  features: TeamsProactiveFeatureTogglesSchema.partial().optional(),
});

export const TeamsProactiveRunSchema = z.object({
  proactiveType: TeamsProactiveTypeEnum,
  meetingId: z.string().optional(),
  taskId: z.string().optional(),
  contextId: z.string().optional(),
  recipientId: z.string().optional(),
  recipientType: ShareToTeamsRecipientTypeEnum.optional(),
  severity: z.enum(['low', 'med', 'high']).optional(),
  evidenceSnippet: z.string().max(300).optional(),
  dryRun: z.boolean().optional().default(false),
});

export const InternalTeamsProactiveTriggerSchema = TeamsProactiveRunSchema.extend({
  userId: z.string().min(1).optional(),
});

export type TeamsProactiveConfig = z.infer<typeof TeamsProactiveConfigSchema>;
export type UpdateTeamsProactiveConfigInput = z.infer<typeof UpdateTeamsProactiveConfigSchema>;
export type TeamsProactiveRunInput = z.infer<typeof TeamsProactiveRunSchema>;
export type InternalTeamsProactiveTriggerInput = z.infer<
  typeof InternalTeamsProactiveTriggerSchema
>;

export interface TeamsProactiveRunResult {
  success: boolean;
  createdSuggestionIds?: string[];
  reason?: string;
}

// Suggestions (proactive sharing inbox)
export const SuggestionStatusEnum = z.enum(['pending', 'sent', 'dismissed', 'expired']);
export type SuggestionStatus = z.infer<typeof SuggestionStatusEnum>;

export const ListSuggestionsQuerySchema = z.object({
  status: SuggestionStatusEnum.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const SendSuggestionSchema = z.object({
  messageOverride: z.string().min(1).optional(),
});

export type ListSuggestionsQueryInput = z.infer<typeof ListSuggestionsQuerySchema>;
export type SendSuggestionInput = z.infer<typeof SendSuggestionSchema>;

export interface TeamsSuggestionDto {
  id: string;
  trigger: string;
  contextType: string;
  contextId: string;
  suggestionType: string;
  recipientId: string;
  recipientName: string;
  recipientType: string;
  message: string;
  status: string;
  relevanceScore: number;
  aiReasoning: string | null;
  createdAt: string;
  expiresAt: string;
}

// Bot Framework activity (subset we consume)
export interface BotActivity {
  type: string;
  id?: string;
  timestamp?: string;
  serviceUrl?: string;
  channelId?: string;
  from?: { id?: string; name?: string; aadObjectId?: string };
  recipient?: { id?: string; name?: string };
  conversation?: {
    id?: string;
    conversationType?: string;
    tenantId?: string;
    isGroup?: boolean;
  };
  channelData?: {
    tenant?: { id?: string };
    team?: { id?: string; name?: string };
    channel?: { id?: string; name?: string };
    eventType?: string;
  };
  membersAdded?: Array<{ id?: string; aadObjectId?: string }>;
  membersRemoved?: Array<{ id?: string; aadObjectId?: string }>;
  text?: string;
  attachments?: Array<{ contentType?: string; content?: unknown }>;
  value?: Record<string, unknown>;
  replyToId?: string;
  name?: string;
  entities?: Array<Record<string, unknown>>;
}
