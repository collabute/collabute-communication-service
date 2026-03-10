import type { AgentStreamEvent } from '../../common/clients/meeting-service.client';

export interface SlackWorkspaceRef {
  organizationId: string;
  teamId: string;
  teamName: string;
  workspaceId: string;
}

export interface ResolvedSlackPrincipal extends SlackWorkspaceRef {
  email: string | null;
  platformUserId: string;
  slackDisplayName: string | null;
  slackUserId: string;
  slackUsername: string | null;
}

export type SlackPrincipalResolution =
  | {
      message: string;
      ok: false;
      reason: 'user_not_linked' | 'workspace_not_connected';
      workspace?: SlackWorkspaceRef;
    }
  | {
      ok: true;
      principal: ResolvedSlackPrincipal;
    };

export interface SlackAssistantContext {
  channelId?: string;
  enterpriseId?: string;
  forceSearch?: boolean;
  teamId?: string;
  threadEntryPoint?: string;
}

export interface SlackConversationState {
  assistantContext?: SlackAssistantContext;
  backendConversationId?: string;
  createdAt: string;
  lastMessageAt?: string;
  lastSuggestedPrompts?: Array<{ message: string; title: string }>;
  title?: string;
}

export type SlackAgentBackendEvent =
  | {
      text: string;
      type: 'text';
    }
  | {
      arguments: Record<string, unknown>;
      id: string;
      name: string;
      type: 'tool_call';
    }
  | {
      id: string;
      ok: boolean;
      output?: string;
      result: unknown;
      type: 'tool_result';
    }
  | {
      conversationId?: string;
      type: 'done';
    }
  | {
      error: string;
      type: 'error';
    };

export interface SlackAgentBackendRequest {
  assistantContext?: SlackAssistantContext;
  conversationId?: string;
  history: Array<{ content: string; role: 'assistant' | 'user' }>;
  message: string;
  principal: ResolvedSlackPrincipal;
  threadId: string;
}

export interface SlackAgentBackend {
  streamConversation(
    request: SlackAgentBackendRequest,
  ): AsyncGenerator<SlackAgentBackendEvent>;
}

export interface SlackWebhookRequestSummary {
  challenge?: string;
  contentType: string;
  eventType?: string;
  formFields?: Record<string, string>;
  kind:
    | 'event_callback'
    | 'interactive'
    | 'slash_command'
    | 'unknown'
    | 'url_verification';
  payload?: Record<string, unknown>;
  rawBody: string;
  teamId?: string;
}

export const CHAT_SDK_SUPPORTED_EVENT_TYPES = new Set([
  'app_home_opened',
  'app_mention',
  'assistant_thread_context_changed',
  'assistant_thread_started',
  'member_joined_channel',
  'message',
  'reaction_added',
  'reaction_removed',
]);

export const CHAT_SDK_SUPPORTED_INTERACTIVE_TYPES = new Set(['block_actions']);

export function isMeetingServiceStreamEvent(
  value: unknown,
): value is AgentStreamEvent {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'type' in value &&
      typeof (value as { type?: unknown }).type === 'string',
  );
}
