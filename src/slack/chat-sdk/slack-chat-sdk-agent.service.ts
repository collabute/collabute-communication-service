import { Injectable, Logger } from '@nestjs/common';
import type { Message, StreamChunk, Thread } from 'chat';
import type { SlackAdapter } from '@chat-adapter/slack';
import {
  ContextPublisherService,
  type ToolCallData,
} from '../../context-graph/context-publisher.service';
import { MeetingServiceAgentBackend } from './meeting-service-agent.backend';
import { SlackConversationStateService } from './slack-conversation-state.service';
import { SlackMeetingStreamMapperService } from './slack-meeting-stream-mapper.service';
import { SlackPrincipalResolverService } from './slack-principal-resolver.service';
import type {
  SlackAssistantContext,
  SlackConversationState,
  SlackWorkspaceRef,
} from './slack-chat-sdk.types';

@Injectable()
export class SlackChatSdkAgentService {
  private readonly logger = new Logger(SlackChatSdkAgentService.name);

  constructor(
    private readonly backend: MeetingServiceAgentBackend,
    private readonly conversationState: SlackConversationStateService,
    private readonly contextPublisher: ContextPublisherService,
    private readonly mapper: SlackMeetingStreamMapperService,
    private readonly principalResolver: SlackPrincipalResolverService,
  ) {}

  async handleAssistantThreadStarted(
    workspace: SlackWorkspaceRef,
    slackAdapter: SlackAdapter,
    event: {
      channelId: string;
      context: SlackAssistantContext;
      threadId: string;
      threadTs: string;
      userId: string;
    },
  ): Promise<void> {
    await this.conversationState.touch(workspace.teamId, event.threadId, {
      assistantContext: event.context,
    });

    await slackAdapter.setSuggestedPrompts(
      event.channelId,
      event.threadTs,
      this.mapper.getSuggestedPrompts([]),
    );

    void this.contextPublisher.publishSlackConversation({
      channelId: event.channelId,
      channelType: 'im',
      conversationId: event.threadId,
      organizationId: workspace.organizationId,
      threadTs: event.threadTs,
      userId: event.userId,
    });
  }

  async handleAssistantContextChanged(
    workspace: SlackWorkspaceRef,
    threadId: string,
    context: SlackAssistantContext,
  ): Promise<void> {
    const current = await this.conversationState.get(workspace.teamId, threadId);
    await this.conversationState.setAssistantContext(
      workspace.teamId,
      threadId,
      this.mapper.mergeAssistantContext(current?.assistantContext, context),
    );
  }

  async handleIncomingMessage(
    workspace: SlackWorkspaceRef,
    slackAdapter: SlackAdapter,
    thread: Thread,
    message: Message,
    options?: { subscribe?: boolean },
  ): Promise<void> {
    const prompt = this.normalizePrompt(thread, message.text);
    if (!prompt) {
      return;
    }

    const resolution = await this.principalResolver.resolvePrincipal(
      workspace.teamId,
      message.author.userId,
    );

    if (!resolution.ok) {
      await this.postResolutionFailure(thread, message, resolution.message);
      return;
    }

    if (options?.subscribe && !(await thread.isSubscribed())) {
      await thread.subscribe();
    }

    const existingState = await this.conversationState.get(
      workspace.teamId,
      thread.id,
    );
    const decodedThread = slackAdapter.decodeThreadId(thread.id);
    const channelId = decodedThread.channel;
    const threadTs = decodedThread.threadTs;

    if (!existingState) {
      void this.contextPublisher.publishSlackConversation({
        channelId,
        channelType: thread.isDM ? 'im' : 'channel',
        conversationId: thread.id,
        organizationId: workspace.organizationId,
        threadTs,
        userId: resolution.principal.platformUserId,
      });
    }

    const history = await this.buildHistory(thread, message.id);
    const toolsUsed: string[] = [];
    const toolCalls: ToolCallData[] = [];
    const pendingToolCalls = new Map<
      string,
      { arguments: Record<string, unknown>; name: string; startedAt: number }
    >();
    let backendConversationId = existingState?.backendConversationId;
    let fullResponse = '';
    let streamFailed = false;
    const startedAt = Date.now();

    await slackAdapter.setAssistantStatus(channelId, threadTs, 'Thinking...');

    const stream = this.createStream({
      assistantContext: existingState?.assistantContext,
      backendConversationId,
      channelId,
      message: prompt,
      onConversationId: (conversationId) => {
        backendConversationId = conversationId;
      },
      onResponseChunk: (chunk) => {
        fullResponse += chunk;
      },
      onStreamError: () => {
        streamFailed = true;
      },
      pendingToolCalls,
      principal: resolution.principal,
      slackAdapter,
      threadId: thread.id,
      threadTs,
      toolCalls,
      toolsUsed,
      workspace,
      history,
    });

    try {
      await thread.post(stream);
    } catch (error) {
      streamFailed = true;
      this.logger.error('Failed to stream Slack assistant response', error);
      await thread.post(
        "I hit an error while processing that request. Please try again.",
      );
    } finally {
      await slackAdapter.setAssistantStatus(channelId, threadTs, '');
    }

    const nextState: Partial<SlackConversationState> = {};
    if (backendConversationId) {
      nextState.backendConversationId = backendConversationId;
    }

    if (fullResponse.trim() && !existingState?.title) {
      const title = this.mapper.buildTitleFromMessage(prompt);
      nextState.title = title;
      await slackAdapter.setAssistantTitle(channelId, threadTs, title);
    }

    const prompts = this.mapper.getSuggestedPrompts(toolsUsed);
    nextState.lastSuggestedPrompts = prompts;
    await slackAdapter.setSuggestedPrompts(channelId, threadTs, prompts);
    await this.conversationState.touch(workspace.teamId, thread.id, nextState);

    void this.contextPublisher.publishSlackAgentCompleted({
      contextSources: [],
      conversationId: backendConversationId ?? thread.id,
      duration: Date.now() - startedAt,
      input: prompt,
      model: 'meeting-service-delegated',
      organizationId: workspace.organizationId,
      output: fullResponse,
      slackChannelId: channelId,
      slackThreadTs: threadTs,
      toolCalls,
      traceId: backendConversationId ?? thread.id,
      userId: resolution.principal.platformUserId,
    });

    if (streamFailed) {
      this.logger.warn(`Assistant stream completed with errors for ${thread.id}`);
    }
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
    assistantContext?: SlackAssistantContext;
    backendConversationId?: string;
    channelId: string;
    history: Array<{ content: string; role: 'assistant' | 'user' }>;
    message: string;
    onConversationId: (conversationId?: string) => void;
    onResponseChunk: (chunk: string) => void;
    onStreamError: () => void;
    pendingToolCalls: Map<
      string,
      { arguments: Record<string, unknown>; name: string; startedAt: number }
    >;
    principal: {
      email: string | null;
      organizationId: string;
      platformUserId: string;
      slackUserId: string;
      teamId: string;
    };
    slackAdapter: SlackAdapter;
    threadId: string;
    threadTs: string;
    toolCalls: ToolCallData[];
    toolsUsed: string[];
    workspace: SlackWorkspaceRef;
  }): AsyncIterable<StreamChunk> {
    const self = this;

    return {
      async *[Symbol.asyncIterator]() {
        const backendStream = self.backend.streamConversation({
          assistantContext: params.assistantContext,
          conversationId: params.backendConversationId,
          history: params.history,
          message: params.message,
          principal: {
            ...params.workspace,
            email: params.principal.email,
            platformUserId: params.principal.platformUserId,
            slackDisplayName: null,
            slackUserId: params.principal.slackUserId,
            slackUsername: null,
          },
          threadId: params.threadId,
        });

        for await (const event of backendStream) {
          switch (event.type) {
            case 'text':
              params.onResponseChunk(event.text);
              yield {
                text: event.text,
                type: 'markdown_text',
              };
              break;

            case 'tool_call': {
              params.toolsUsed.push(event.name);
              params.pendingToolCalls.set(event.id, {
                arguments: event.arguments,
                name: event.name,
                startedAt: Date.now(),
              });

              await params.slackAdapter.setAssistantStatus(
                params.channelId,
                params.threadTs,
                self.mapper.getStatusForTool(event.name),
              );

              yield {
                id: event.id,
                status: 'in_progress',
                title: self.mapper.getTaskTitle(event.name),
                type: 'task_update',
              };
              break;
            }

            case 'tool_result': {
              const pending = params.pendingToolCalls.get(event.id);
              if (pending) {
                params.toolCalls.push({
                  arguments: pending.arguments,
                  duration: Date.now() - pending.startedAt,
                  id: event.id,
                  result:
                    event.result && typeof event.result === 'object'
                      ? (event.result as Record<string, unknown>)
                      : undefined,
                  success: event.ok,
                  toolName: pending.name,
                });
                params.pendingToolCalls.delete(event.id);
              }

              yield {
                id: event.id,
                output: event.output,
                status: event.ok ? 'complete' : 'error',
                title: self.mapper.getTaskTitle(pending?.name ?? event.id),
                type: 'task_update',
              };
              break;
            }

            case 'done':
              params.onConversationId(event.conversationId);
              break;

            case 'error':
              params.onStreamError();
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

  private async postResolutionFailure(
    thread: Thread,
    message: Message,
    failureMessage: string,
  ): Promise<void> {
    if (thread.isDM) {
      await thread.post(failureMessage);
      return;
    }

    await thread.postEphemeral(message.author, failureMessage, {
      fallbackToDM: false,
    });
  }
}
