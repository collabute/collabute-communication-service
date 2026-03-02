import { z } from 'zod';

// Suggestion Triggers - Events that can generate suggestions
export const SuggestionTriggerEnum = z.enum([
  'meeting.ended',
  'task.created',
  'task.assigned',
  'action_items.extracted',
  'blocker.identified',
  'chat.response',
]);

export type SuggestionTrigger = z.infer<typeof SuggestionTriggerEnum>;

// Suggestion Types - How to deliver the suggestion
export const SuggestionTypeEnum = z.enum(['dm', 'channel', 'multi']);
export type SuggestionType = z.infer<typeof SuggestionTypeEnum>;

// Suggestion Status
export const SuggestionStatusEnum = z.enum([
  'pending',
  'sent',
  'skipped',
  'edited',
  'snoozed',
  'expired',
]);
export type SuggestionStatus = z.infer<typeof SuggestionStatusEnum>;

// Context Types - What kind of content triggered the suggestion
export const ContextTypeEnum = z.enum([
  'meeting',
  'task',
  'action_item',
  'chat',
  'blocker',
]);
export type ContextType = z.infer<typeof ContextTypeEnum>;

// Trigger Context - Data passed when a trigger fires
export interface TriggerContext {
  trigger: SuggestionTrigger;
  organizationId: string;
  userId: string;
  contextType: ContextType;
  contextId: string;
  metadata: TriggerMetadata;
}

export interface TriggerMetadata {
  // Meeting context
  meetingId?: string;
  meetingTitle?: string;
  summary?: string;
  participants?: ParticipantInfo[];
  absentMentioned?: string[];
  decisions?: string[];
  actionItems?: ActionItemInfo[];

  // Task context
  taskId?: string;
  taskTitle?: string;
  taskDescription?: string;
  assigneeId?: string;
  assigneeName?: string;
  priority?: string;
  dueDate?: string;

  // Chat context
  chatSessionId?: string;
  question?: string;
  answer?: string;
  relevantChannels?: string[];

  // Blocker context
  blockerId?: string;
  blockerDescription?: string;
  blockedTaskId?: string;
  escalationPath?: string[];

  // Org context (injected by memory system)
  orgContext?: {
    communicationPreferences?: Record<string, unknown>;
    preferredChannels?: string[];
    teamStructure?: Record<string, string>;
  };
}

export interface ParticipantInfo {
  userId: string;
  name: string;
  email?: string;
  wasPresent: boolean;
}

export interface ActionItemInfo {
  id: string;
  title: string;
  assigneeId?: string;
  assigneeName?: string;
  dueDate?: string;
}

// Recipient Types
export interface Recipient {
  type: 'user' | 'channel';
  id: string;
  name: string;
  slackId?: string;
}

export interface RecipientHint {
  strategy: 'assignee' | 'participants' | 'mentioned' | 'channel' | 'manager';
  fallbackChannel?: string;
}

// Suggestion Rule Definition
export interface SuggestionRule {
  id: string;
  trigger: SuggestionTrigger;
  name: string;
  description: string;
  condition: (context: TriggerContext) => boolean;
  suggestionType: SuggestionType;
  recipientHint: RecipientHint;
  priority: number;
  messageTemplate?: string;
}

// AI Refinement Input/Output
export interface AIRefinementInput {
  rule: SuggestionRule;
  context: TriggerContext;
  recipients: Recipient[];
}

export interface AIRefinementOutput {
  shouldSuggest: boolean;
  relevanceScore: number;
  message: string;
  messageBlocks?: SlackBlock[];
  refinedRecipients: Recipient[];
  reasoning?: string;
}

// Slack Block Kit (simplified types)
export interface SlackBlock {
  type: string;
  [key: string]: unknown;
}

// Full Suggestion Object (as stored in DB)
export interface SlackSuggestion {
  id: string;
  organizationId: string;
  userId: string;
  trigger: SuggestionTrigger;
  contextType: ContextType;
  contextId: string;
  suggestionType: SuggestionType;
  recipientId: string;
  recipientName: string;
  recipientType: 'user' | 'channel';
  message: string;
  messageBlocks: SlackBlock[] | null;
  status: SuggestionStatus;
  relevanceScore: number;
  aiReasoning?: string;
  metadata: Record<string, unknown>;
  proactiveType?:
    | 'post_meeting_auto_draft'
    | 'owner_nudge_reminder'
    | 'blocker_escalation_alert'
    | 'decision_broadcast_suggestion'
    | 'no_response_follow_up';
  priority?: 'low' | 'medium' | 'high';
  dedupeKey?: string;
  scheduledFor?: string | null;
  originMessageId?: string | null;
  originChannelId?: string | null;
  originMessageTs?: string | null;
  hasReply?: boolean;
  lastCheckedAt?: string | null;
  followUpSentAt?: string | null;
  createdAt: Date;
  actedAt: Date | null;
  expiresAt: Date;
}

// API DTOs
export const CreateSuggestionSchema = z.object({
  trigger: SuggestionTriggerEnum,
  contextType: ContextTypeEnum,
  contextId: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const UpdateSuggestionSchema = z.object({
  message: z.string().optional(),
  recipientId: z.string().optional(),
  recipientName: z.string().optional(),
  recipientType: z.enum(['user', 'channel']).optional(),
});

export const SuggestionQuerySchema = z.object({
  status: SuggestionStatusEnum.optional(),
  contextType: ContextTypeEnum.optional(),
  contextId: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).default(20),
  offset: z.coerce.number().min(0).default(0),
});

export const SnoozeSuggestionSchema = z.object({
  until: z.coerce.date(),
});

export type CreateSuggestionInput = z.infer<typeof CreateSuggestionSchema>;
export type UpdateSuggestionInput = z.infer<typeof UpdateSuggestionSchema>;
export type SuggestionQueryInput = z.infer<typeof SuggestionQuerySchema>;
export type SnoozeSuggestionInput = z.infer<typeof SnoozeSuggestionSchema>;

// Inngest Event Types
export const SUGGESTION_INNGEST_EVENTS = {
  GENERATE_SUGGESTION: 'suggestion/generate',
  SUGGESTION_CREATED: 'suggestion/created',
  SUGGESTION_SENT: 'suggestion/sent',
  SUGGESTION_SKIPPED: 'suggestion/skipped',
} as const;

export interface GenerateSuggestionEvent {
  name: typeof SUGGESTION_INNGEST_EVENTS.GENERATE_SUGGESTION;
  data: TriggerContext;
}

export interface SuggestionCreatedEvent {
  name: typeof SUGGESTION_INNGEST_EVENTS.SUGGESTION_CREATED;
  data: {
    suggestionId: string;
    organizationId: string;
    userId: string;
    contextType: ContextType;
    contextId: string;
    preview: string;
  };
}

export interface SuggestionSentEvent {
  name: typeof SUGGESTION_INNGEST_EVENTS.SUGGESTION_SENT;
  data: {
    suggestionId: string;
    recipientId: string;
    messageTs: string;
  };
}

// WebSocket Event (sent to desktop)
export interface SuggestionWebSocketEvent {
  type: 'slack-suggestion-created' | 'slack-suggestion-updated';
  suggestionId: string;
  contextType: ContextType;
  contextId: string;
  preview: string;
  status: SuggestionStatus;
}
