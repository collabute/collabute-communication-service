import { Injectable, Logger } from '@nestjs/common';
import type { Message, StreamChunk, Thread } from 'chat';
import { MeetingServiceClient } from '../../common';
import { TeamsConversationStateService } from './teams-conversation-state.service';
import { TeamsPrincipalResolverService } from './teams-principal-resolver.service';
import type { ResolvedTeamsPrincipal } from './teams-chat-sdk.types';

const TOOL_TITLES: Record<string, string> = {
  createTask: 'Create task',
  getMeetingSummary: 'Meeting summary lookup',
  getMyTasks: 'Task lookup',
  getRecentMeetings: 'Recent meetings lookup',
  getUpcomingCalendarEvents: 'Upcoming calendar lookup',
  searchTasks: 'Task search',
  searchTeamsMessages: 'Teams message search',
  getTeamsConversations: 'Teams conversation lookup',
  listTeamsChannels: 'Teams channel list',
  sendTeamsMessage: 'Teams message send',
};

/**
 * Agent conversations in Teams (personal chats and @Collabute mentions).
 * Delegates to the meeting-service agent and streams the response back
 * through the Chat SDK thread.
 */
@Injectable()
export class TeamsChatSdkAgentService {
  private readonly logger = new Logger(TeamsChatSdkAgentService.name);

  constructor(
    private readonly meetingClient: MeetingServiceClient,
    private readonly conversationState: TeamsConversationStateService,
    private readonly principalResolver: TeamsPrincipalResolverService,
  ) {}

  async handleIncomingMessage(
    tenantId: string,
    thread: Thread,
    message: Message,
    options?: { subscribe?: boolean },
  ): Promise<void> {
    const prompt = this.normalizePrompt(thread, message.text);
    if (!prompt) {
      return;
    }

    const resolution = await this.principalResolver.resolvePrincipal(
      tenantId,
      message.author.userId,
    );

    if (!resolution.ok) {
      await thread.post(resolution.message);
      return;
    }

    if (options?.subscribe && !(await thread.isSubscribed())) {
      await thread.subscribe();
    }

    const existingState = await this.conversationState.get(tenantId, thread.id);
    const history = await this.buildHistory(thread, message.id);

    let backendConversationId = existingState?.backendConversationId;
    let fullResponse = '';

    const stream = this.createStream({
      conversationId: backendConversationId,
      history,
      message: prompt,
      onConversationId: (conversationId) => {
        backendConversationId = conversationId;
      },
      onResponseChunk: (chunk) => {
        fullResponse += chunk;
      },
      principal: resolution.principal,
    });

    try {
      await thread.post(stream);
    } catch (error) {
      this.logger.error('Failed to stream Teams assistant response', error);
      await thread.post('I hit an error while processing that request. Please try again.');
    }

    await this.conversationState.touch(tenantId, thread.id, {
      backendConversationId,
      title:
        existingState?.title ?? (fullResponse.trim() ? this.buildTitle(prompt) : undefined),
    });
  }

  private async buildHistory(
    thread: Thread,
    currentMessageId: string,
  ): Promise<Array<{ content: string; role: 'assistant' | 'user' }>> {
    const result = await thread.adapter.fetchMessages(thread.id, { limit: 20 });
    return result.messages
      .filter((entry) => entry.id !== currentMessageId && entry.text.trim())
      .map((entry) => ({
        content: entry.text,
        role: entry.author.isMe ? 'assistant' : 'user',
      }));
  }

  private createStream(params: {
    conversationId?: string;
    history: Array<{ content: string; role: 'assistant' | 'user' }>;
    message: string;
    onConversationId: (conversationId?: string) => void;
    onResponseChunk: (chunk: string) => void;
    principal: ResolvedTeamsPrincipal;
  }): AsyncIterable<StreamChunk> {
    const meetingClient = this.meetingClient;
    const pendingToolNames = new Map<string, string>();

    return {
      async *[Symbol.asyncIterator]() {
        const backendStream = meetingClient.streamAgentChat(
          {
            organizationId: params.principal.organizationId,
            userEmail: params.principal.email ?? undefined,
            userId: params.principal.platformUserId,
          },
          params.message,
          params.history,
          params.conversationId,
        );

        for await (const event of backendStream) {
          switch (event.type) {
            case 'chunk':
              if (event.content) {
                params.onResponseChunk(event.content);
                yield { text: event.content, type: 'markdown_text' };
              }
              break;

            case 'tool_call':
              if (event.toolCall) {
                pendingToolNames.set(event.toolCall.id, event.toolCall.name);
                yield {
                  id: event.toolCall.id,
                  status: 'in_progress',
                  title: TOOL_TITLES[event.toolCall.name] ?? event.toolCall.name,
                  type: 'task_update',
                };
              }
              break;

            case 'tool_result':
              if (event.toolResult) {
                const name = pendingToolNames.get(event.toolResult.id);
                pendingToolNames.delete(event.toolResult.id);
                yield {
                  id: event.toolResult.id,
                  status: 'complete',
                  title: TOOL_TITLES[name ?? ''] ?? name ?? event.toolResult.id,
                  type: 'task_update',
                };
              }
              break;

            case 'done':
              params.onConversationId(event.content);
              break;

            case 'error':
              yield {
                text: '\n\nI ran into an error while finishing that request.',
                type: 'markdown_text',
              };
              break;
          }
        }
      },
    };
  }

  private normalizePrompt(thread: Thread, text: string): string {
    const trimmed = text.trim();
    if (!trimmed) {
      return '';
    }

    if (thread.isDM) {
      return trimmed;
    }

    return trimmed.replace(/^@\S+\s+/, '').trim();
  }

  private buildTitle(message: string): string {
    const normalized = message.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return 'Collabute conversation';
    }
    return normalized.length > 60 ? `${normalized.slice(0, 57).trimEnd()}...` : normalized;
  }
}
