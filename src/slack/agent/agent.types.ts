import { z } from 'zod';

// ============================================================================
// Slack AI Agent Event Types
// ============================================================================

/**
 * Event: assistant_thread_started
 * Triggered when a user opens a DM with the bot in the Agents & AI Apps section
 */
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

/**
 * Event: assistant_thread_context_changed
 * Triggered when the thread context changes (e.g., user switches channels)
 */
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

export type AssistantThreadStartedEvent = z.infer<
  typeof AssistantThreadStartedEventSchema
>;
export type AssistantThreadContextChangedEvent = z.infer<
  typeof AssistantThreadContextChangedEventSchema
>;

// ============================================================================
// Agent Intent Types
// ============================================================================

export type AgentIntent =
  | MeetingSummaryIntent
  | TaskListIntent
  | TaskCreateIntent
  | SearchMeetingsIntent
  | ShareToChannelIntent
  | GeneralQuestionIntent
  | GreetingIntent
  | HelpIntent;

export interface MeetingSummaryIntent {
  type: 'meeting_summary';
  meetingId?: string;
  query?: string;
  timeframe?: 'today' | 'yesterday' | 'this_week' | 'last_week';
}

export interface TaskListIntent {
  type: 'task_list';
  filter?: 'assigned' | 'created' | 'all' | 'overdue';
}

export interface TaskCreateIntent {
  type: 'task_create';
  title: string;
  assignee?: string;
  dueDate?: string;
}

export interface SearchMeetingsIntent {
  type: 'search_meetings';
  query: string;
  dateRange?: { start?: string; end?: string };
}

export interface ShareToChannelIntent {
  type: 'share_to_channel';
  content: string;
  channel: string;
  contentType: 'meeting_summary' | 'action_items' | 'custom';
}

export interface GeneralQuestionIntent {
  type: 'general_question';
  query: string;
}

export interface GreetingIntent {
  type: 'greeting';
}

export interface HelpIntent {
  type: 'help';
}

// ============================================================================
// Conversation Context
// ============================================================================

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface ConversationContext {
  threadTs: string;
  channelId: string;
  userId: string;
  teamId: string;
  history: ConversationMessage[];
}

// ============================================================================
// Suggested Prompts
// ============================================================================

export interface SuggestedPrompt {
  title: string;
  message: string;
}

export const DEFAULT_SUGGESTED_PROMPTS: SuggestedPrompt[] = [
  { title: 'Meeting summary', message: "What happened in today's meetings?" },
  { title: 'My tasks', message: 'What tasks are assigned to me?' },
  {
    title: 'Action items',
    message: 'Show me action items from recent meetings',
  },
  { title: 'Help', message: 'What can you help me with?' },
];

export const INTENT_FOLLOW_UP_PROMPTS: Record<
  AgentIntent['type'],
  SuggestedPrompt[]
> = {
  meeting_summary: [
    {
      title: 'Action items',
      message: 'What are the action items from this meeting?',
    },
    { title: 'Share', message: 'Share this summary to a channel' },
    { title: 'Attendees', message: 'Who attended this meeting?' },
  ],
  task_list: [
    { title: 'Create task', message: 'Create a new task' },
    { title: 'Overdue', message: 'Show overdue tasks' },
    { title: 'Meeting tasks', message: 'Show tasks from meetings' },
  ],
  task_create: [
    { title: 'My tasks', message: 'Show my tasks' },
    { title: 'Create another', message: 'Create another task' },
  ],
  search_meetings: [
    { title: 'Summary', message: 'Summarize the most relevant meeting' },
    { title: 'Refine', message: 'Search for something else' },
  ],
  share_to_channel: [
    { title: 'Share more', message: 'Share something else' },
    { title: 'Meetings', message: 'Show recent meetings' },
  ],
  general_question: [
    { title: 'Meetings', message: "What happened in today's meetings?" },
    { title: 'Tasks', message: 'Show my tasks' },
  ],
  greeting: DEFAULT_SUGGESTED_PROMPTS,
  help: DEFAULT_SUGGESTED_PROMPTS,
};

// ============================================================================
// Agent Response Types
// ============================================================================

export interface AgentResponse {
  text: string;
  blocks?: SlackBlock[];
  suggestedPrompts?: SuggestedPrompt[];
}

export type SlackBlock = Record<string, unknown>;

// ============================================================================
// Streaming Types
// ============================================================================

export interface StreamingSession {
  streamId: string;
  channelId: string;
  threadTs?: string;
  startedAt: Date;
}

// ============================================================================
// Cross-Service Types
// ============================================================================

export interface MeetingContext {
  id: string;
  title: string;
  summary?: string;
  actionItems?: ActionItem[];
  attendees?: string[];
  date: string;
}

export interface ActionItem {
  id: string;
  text: string;
  assignee?: string;
  dueDate?: string;
  completed: boolean;
}

export interface TaskContext {
  id: string;
  title: string;
  status: string;
  assignee?: string;
  dueDate?: string;
  source?: 'manual' | 'meeting' | 'linear';
}
