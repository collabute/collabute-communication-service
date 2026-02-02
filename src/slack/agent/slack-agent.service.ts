import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SlackApiService } from '../slack-api.service';
import {
  MeetingServiceClient,
  type AgentStreamEvent,
} from '../../common/clients/meeting-service.client';
import { RedisService } from '../../redis';
import {
  ContextPublisherService,
  type ToolCallData,
} from '../../context-graph/context-publisher.service';
import type { ConversationMessage, SuggestedPrompt } from './agent.types';
import { DEFAULT_SUGGESTED_PROMPTS } from './agent.types';

interface AssistantMessageContext {
  teamId: string;
  channelId: string;
  userId: string;
  slackUserId: string;
  text: string;
  threadTs?: string;
  eventTs: string;
}

interface ProcessMessageData {
  organizationId: string;
  channelId: string;
  messageThreadTs: string;
  userId: string;
  slackUserId: string;
  text: string;
  history: ConversationMessage[];
}

/** Rate limit Redis key prefix */
const RATE_KEY_PREFIX = 'agent_rate:';

/**
 * Slack AI Agent Service
 *
 * Handles conversations with users in Slack DMs.
 * Delegates AI processing to Meeting Service and handles Slack-specific UX.
 */
@Injectable()
export class SlackAgentService {
  private readonly logger = new Logger(SlackAgentService.name);

  // Redis key prefix for thread -> conversation ID mapping
  private readonly CONV_KEY_PREFIX = 'slack_conv:';
  // TTL for conversation mapping (7 days)
  private readonly CONV_TTL = 7 * 24 * 60 * 60;

  /** Max messages per user per rate limit window */
  private readonly rateLimitMax: number;
  /** Rate limit sliding window in seconds */
  private readonly rateLimitWindow: number;

  constructor(
    private readonly slackApi: SlackApiService,
    private readonly meetingClient: MeetingServiceClient,
    private readonly redis: RedisService,
    private readonly contextPublisher: ContextPublisherService,
    private readonly configService: ConfigService,
  ) {
    this.rateLimitMax = this.configService.get<number>('AGENT_RATE_LIMIT_MAX', 20);
    this.rateLimitWindow = this.configService.get<number>('AGENT_RATE_LIMIT_WINDOW', 3600);
  }

  /**
   * Handle assistant_thread_started event
   * User opened a DM with the bot from Agents & AI Apps section
   */
  async handleThreadStarted(
    teamId: string,
    userId: string,
    channelId: string,
  ): Promise<void> {
    this.logger.log(
      `Assistant thread started: user=${userId}, channel=${channelId}`,
    );

    const workspace = await this.slackApi.getWorkspaceByTeamId(teamId);
    if (!workspace) {
      this.logger.warn(`No workspace found for team ${teamId}`);
      return;
    }

    // Publish conversation start event to context graph
    void this.contextPublisher.publishSlackConversation({
      conversationId: `${channelId}:thread_start`,
      organizationId: workspace.organizationId,
      channelId,
      threadTs: '',
      userId,
      channelType: 'im',
    });

    // Set initial suggested prompts
    await this.slackApi.setAssistantSuggestedPrompts(
      workspace.organizationId,
      channelId,
      '',
      DEFAULT_SUGGESTED_PROMPTS,
    );
  }

  /**
   * Handle a direct message to the assistant
   */
  async handleDirectMessage(context: AssistantMessageContext): Promise<void> {
    const { teamId, channelId, userId, text, threadTs, eventTs } = context;

    this.logger.log(
      `Agent message: user=${userId}, text="${text.slice(0, 50)}..."`,
    );

    const workspace = await this.slackApi.getWorkspaceByTeamId(teamId);
    if (!workspace) {
      this.logger.warn(`No workspace found for team ${teamId}`);
      // 7c: Send friendly error instead of silent return
      await this.slackApi.sendMessage(
        '', // Will fail gracefully if no org
        channelId,
        'Slack integration is not configured for your organization. Please ask your admin to connect Slack in Settings.',
        { threadTs: threadTs ?? eventTs },
      ).catch(() => {
        // Can't send without org — truly nothing to do
      });
      return;
    }

    const organizationId = workspace.organizationId;
    const messageThreadTs = threadTs ?? eventTs;

    // 7a: Check rate limit before processing
    const isRateLimited = await this.checkRateLimit(organizationId, userId);
    if (isRateLimited) {
      await this.slackApi.sendMessage(
        organizationId,
        channelId,
        `You've reached the message limit (${this.rateLimitMax} messages per ${Math.round(this.rateLimitWindow / 60)} minutes). Please try again later.`,
        { threadTs: messageThreadTs },
      );
      return;
    }

    try {
      // 1. Set thinking status immediately (Slack 3-second requirement)
      await this.slackApi.setAssistantThreadStatus(
        organizationId,
        channelId,
        messageThreadTs,
        'Thinking...',
      );

      // 2. Get conversation history for context
      const history = await this.getConversationHistory(
        organizationId,
        channelId,
        messageThreadTs,
      );

      // 3. Process message by delegating to Meeting Service
      await this.processMessage({
        organizationId,
        channelId,
        messageThreadTs,
        userId,
        slackUserId: context.slackUserId,
        text,
        history,
      });
    } catch (error) {
      this.logger.error('Failed to handle agent message', error);

      // Clear status and send error message
      await this.slackApi.setAssistantThreadStatus(
        organizationId,
        channelId,
        messageThreadTs,
        '',
      );

      // 7c: User-friendly error on any failure
      await this.slackApi.sendMessage(
        organizationId,
        channelId,
        'Something went wrong processing your request. Please try again.',
        { threadTs: messageThreadTs },
      );
    }
  }

  /**
   * Invalidate conversation ID for a thread (7d: context change)
   */
  async invalidateConversation(
    organizationId: string,
    channelId: string,
    threadTs: string,
  ): Promise<void> {
    if (!this.redis.isAvailable()) return;

    const key = this.buildConversationKey(organizationId, channelId, threadTs);
    try {
      await this.redis.del(key);
      this.logger.debug(`Invalidated conversation: ${key}`);
    } catch (error) {
      this.logger.warn('Failed to invalidate conversation ID', error);
    }
  }

  /**
   * 7a: Check and increment rate limit for a user.
   * Returns true if rate limited.
   */
  private async checkRateLimit(
    organizationId: string,
    userId: string,
  ): Promise<boolean> {
    if (!this.redis.isAvailable()) return false;

    const key = `${RATE_KEY_PREFIX}${organizationId}:${userId}`;
    try {
      const count = await this.redis.incr(key);
      if (count === 1) {
        // First message in window — set expiry
        await this.redis.expire(key, this.rateLimitWindow);
      }
      return count > this.rateLimitMax;
    } catch (error) {
      this.logger.warn('Rate limit check failed', error);
      return false; // Fail open
    }
  }

  /**
   * Process message by delegating to Meeting Service AI
   */
  private async processMessage(data: ProcessMessageData): Promise<void> {
    const {
      organizationId,
      channelId,
      messageThreadTs,
      userId,
      slackUserId,
      text,
      history,
    } = data;

    // Track start time for duration calculation
    const startTime = Date.now();

    // Get user email for context
    const userInfo = await this.slackApi.getUserInfo(organizationId, slackUserId);
    const userEmail = userInfo?.email;

    // Get or create conversation ID for this thread
    let conversationId = await this.getOrCreateConversationId(
      organizationId,
      channelId,
      messageThreadTs,
    );

    // Build context for Meeting Service
    const ctx = {
      userId,
      organizationId,
      userEmail,
    };

    // Convert history to Meeting Service format
    const apiHistory = history.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));

    // Track tool calls for follow-up prompts and audit trail
    const toolsUsed: string[] = [];
    const toolCalls: ToolCallData[] = [];
    const pendingToolCalls: Map<string, { name: string; arguments: Record<string, unknown>; startTime: number }> = new Map();
    let fullResponse = '';

    try {
      // Stream from Meeting Service
      const stream = this.meetingClient.streamAgentChat(
        ctx,
        text,
        apiHistory,
        conversationId,
      );

      for await (const event of stream) {
        // Track tool calls for audit trail
        if (event.type === 'tool_call' && event.toolCall) {
          pendingToolCalls.set(event.toolCall.id, {
            name: event.toolCall.name,
            arguments: event.toolCall.arguments as Record<string, unknown>,
            startTime: Date.now(),
          });
        }

        if (event.type === 'tool_result' && event.toolResult) {
          const pending = pendingToolCalls.get(event.toolResult.id);
          if (pending) {
            toolCalls.push({
              id: event.toolResult.id,
              toolName: pending.name,
              arguments: pending.arguments,
              result: event.toolResult.result as Record<string, unknown>,
              duration: Date.now() - pending.startTime,
              success: true,
            });
            pendingToolCalls.delete(event.toolResult.id);
          }
        }

        await this.handleStreamEvent(
          event,
          organizationId,
          channelId,
          messageThreadTs,
          toolsUsed,
          (chunk) => {
            fullResponse += chunk;
          },
        );

        // Update conversation ID if Meeting Service returns a new one
        if (event.type === 'done' && event.content) {
          conversationId = event.content;
          await this.saveConversationId(
            organizationId,
            channelId,
            messageThreadTs,
            event.content,
          );
        }
      }

      // Clear status
      await this.slackApi.setAssistantThreadStatus(
        organizationId,
        channelId,
        messageThreadTs,
        '',
      );

      // Send response if we have one
      if (fullResponse.trim()) {
        await this.slackApi.sendMessage(organizationId, channelId, fullResponse, {
          threadTs: messageThreadTs,
        });
      }

      // Set contextual follow-up prompts
      const prompts = this.getContextualPrompts(toolsUsed);
      if (prompts.length > 0) {
        await this.slackApi.setAssistantSuggestedPrompts(
          organizationId,
          channelId,
          messageThreadTs,
          prompts,
        );
      }

      // Publish trace to context graph for audit trail
      void this.contextPublisher.publishSlackAgentCompleted({
        traceId: conversationId ?? `slack_${channelId}_${messageThreadTs}`,
        conversationId: conversationId ?? `${channelId}:${messageThreadTs}`,
        organizationId,
        userId,
        model: 'meeting-service-delegated',
        input: text,
        output: fullResponse,
        duration: Date.now() - startTime,
        toolCalls,
        contextSources: [],
        slackChannelId: channelId,
        slackThreadTs: messageThreadTs,
      });
    } catch (error) {
      this.logger.error('Stream processing failed', error);
      throw error;
    }
  }

  /**
   * Handle individual stream events from Meeting Service
   */
  private async handleStreamEvent(
    event: AgentStreamEvent,
    organizationId: string,
    channelId: string,
    messageThreadTs: string,
    toolsUsed: string[],
    onChunk: (chunk: string) => void,
  ): Promise<void> {
    switch (event.type) {
      case 'tool_call':
        if (event.toolCall) {
          toolsUsed.push(event.toolCall.name);
          const status = this.getToolStatusMessage(event.toolCall.name);
          await this.slackApi.setAssistantThreadStatus(
            organizationId,
            channelId,
            messageThreadTs,
            status,
          );
          this.logger.debug(
            `Tool call: ${event.toolCall.name}`,
            event.toolCall.arguments,
          );
        }
        break;

      case 'tool_result':
        if (event.toolResult) {
          this.logger.debug(
            `Tool result: ${event.toolResult.id}`,
            typeof event.toolResult.result === 'object'
              ? JSON.stringify(event.toolResult.result).slice(0, 200)
              : event.toolResult.result,
          );
        }
        break;

      case 'chunk':
        if (event.content) {
          onChunk(event.content);
        }
        break;

      case 'error':
        this.logger.error(`Stream error: ${event.error}`);
        break;

      case 'done':
        this.logger.debug('Stream completed');
        break;
    }
  }

  /**
   * Get or create conversation ID for a Slack thread
   */
  private async getOrCreateConversationId(
    organizationId: string,
    channelId: string,
    threadTs: string,
  ): Promise<string | undefined> {
    if (!this.redis.isAvailable()) {
      return undefined;
    }

    const key = this.buildConversationKey(organizationId, channelId, threadTs);
    try {
      return (await this.redis.get(key)) ?? undefined;
    } catch (error) {
      this.logger.warn('Failed to get conversation ID from Redis', error);
      return undefined;
    }
  }

  /**
   * Save conversation ID mapping for a Slack thread
   */
  private async saveConversationId(
    organizationId: string,
    channelId: string,
    threadTs: string,
    conversationId: string,
  ): Promise<void> {
    if (!this.redis.isAvailable()) {
      return;
    }

    const key = this.buildConversationKey(organizationId, channelId, threadTs);
    try {
      await this.redis.set(key, conversationId, this.CONV_TTL);
      this.logger.debug(`Saved conversation mapping: ${key} -> ${conversationId}`);
    } catch (error) {
      this.logger.warn('Failed to save conversation ID to Redis', error);
    }
  }

  /**
   * Build Redis key for thread -> conversation ID mapping
   */
  private buildConversationKey(
    organizationId: string,
    channelId: string,
    threadTs: string,
  ): string {
    return `${this.CONV_KEY_PREFIX}${organizationId}:${channelId}:${threadTs}`;
  }

  /**
   * Get status message for tool execution
   */
  private getToolStatusMessage(toolName: string): string {
    const statusMap: Record<string, string> = {
      getUpcomingCalendarEvents: 'Checking calendar...',
      getCalendarEventsForDate: 'Checking calendar...',
      getRecentMeetings: 'Searching meetings...',
      getMeetingSummary: 'Fetching meeting details...',
      searchEmails: 'Searching emails...',
      getMyTasks: 'Loading tasks...',
      getOverdueTasks: 'Checking overdue tasks...',
      createTask: 'Creating task...',
      getTaskSuggestions: 'Finding suggestions...',
      getProjectStats: 'Getting project stats...',
      getRecentActivity: 'Loading activity...',
      searchTasks: 'Searching tasks...',
      // Slack tools
      getSlackConversations: 'Reading Slack messages...',
      searchSlackMessages: 'Searching Slack...',
      listSlackChannels: 'Listing channels...',
      getSlackChannelInfo: 'Getting channel info...',
      listSlackUsers: 'Listing users...',
      getSlackUserInfo: 'Getting user info...',
      getSlackThreadReplies: 'Loading thread...',
      sendSlackMessage: 'Sending message...',
    };
    return statusMap[toolName] ?? 'Working...';
  }

  /**
   * Get contextual follow-up prompts based on tools used
   */
  private getContextualPrompts(toolsUsed: string[]): SuggestedPrompt[] {
    const lastTool = toolsUsed[toolsUsed.length - 1];

    const promptMap: Record<string, SuggestedPrompt[]> = {
      getUpcomingCalendarEvents: [
        { title: 'Tomorrow', message: "What's on my calendar tomorrow?" },
        { title: 'This week', message: 'Show my schedule for this week' },
        { title: 'Tasks', message: 'Show my tasks' },
      ],
      getCalendarEventsForDate: [
        { title: 'Today', message: "What's on my calendar today?" },
        { title: 'Tasks', message: 'Show my tasks' },
      ],
      getRecentMeetings: [
        { title: 'Summary', message: 'Summarize the most recent meeting' },
        {
          title: 'Action items',
          message: 'What action items came from meetings?',
        },
      ],
      getMeetingSummary: [
        {
          title: 'Action items',
          message: 'What action items came from this meeting?',
        },
        { title: 'Other meetings', message: 'Show other recent meetings' },
        { title: 'Create task', message: 'Create a task from this meeting' },
      ],
      searchEmails: [
        { title: 'Another search', message: 'Search for something else' },
        { title: 'Calendar', message: "What's on my calendar?" },
      ],
      getMyTasks: [
        { title: 'Create task', message: 'Create a new task' },
        { title: 'Overdue', message: 'Show overdue tasks' },
        { title: 'Project stats', message: 'Show project progress' },
      ],
      getOverdueTasks: [
        { title: 'All tasks', message: 'Show all my tasks' },
        { title: 'Create task', message: 'Create a new task' },
      ],
      createTask: [
        { title: 'My tasks', message: 'Show my tasks' },
        { title: 'Create another', message: 'Create another task' },
      ],
      getTaskSuggestions: [
        { title: 'Create task', message: 'Create a task from suggestion' },
        { title: 'My tasks', message: 'Show my existing tasks' },
      ],
      getProjectStats: [
        { title: 'My tasks', message: 'Show my tasks' },
        { title: 'Activity', message: 'Show recent activity' },
      ],
      getRecentActivity: [
        { title: 'My tasks', message: 'Show my tasks' },
        { title: 'Project stats', message: 'Show project progress' },
      ],
      searchTasks: [
        { title: 'My tasks', message: 'Show my tasks' },
        { title: 'Overdue', message: 'Show overdue tasks' },
      ],
      // Slack tools
      getSlackConversations: [
        { title: 'Search Slack', message: 'Search for messages about...' },
        { title: 'Other channel', message: 'Show messages from another channel' },
      ],
      searchSlackMessages: [
        { title: 'Search again', message: 'Search for something else' },
        { title: 'Channels', message: 'List my Slack channels' },
      ],
      listSlackChannels: [
        { title: 'Messages', message: 'Show messages from #general' },
        { title: 'Search', message: 'Search Slack messages' },
      ],
      getSlackChannelInfo: [
        { title: 'Messages', message: 'Show recent messages from this channel' },
        { title: 'Channels', message: 'List all channels' },
      ],
      listSlackUsers: [
        { title: 'User info', message: 'Tell me about a specific user' },
        { title: 'Channels', message: 'List Slack channels' },
      ],
      getSlackUserInfo: [
        { title: 'All users', message: 'List all Slack users' },
        { title: 'Messages', message: 'Show recent messages' },
      ],
      getSlackThreadReplies: [
        { title: 'Channel', message: 'Show more from this channel' },
        { title: 'Search', message: 'Search Slack messages' },
      ],
      sendSlackMessage: [
        { title: 'Messages', message: 'Show recent messages' },
        { title: 'Channels', message: 'List Slack channels' },
      ],
    };

    return promptMap[lastTool] ?? DEFAULT_SUGGESTED_PROMPTS;
  }

  /**
   * Get conversation history from Slack thread
   */
  private async getConversationHistory(
    organizationId: string,
    channelId: string,
    threadTs: string,
  ): Promise<ConversationMessage[]> {
    const messages = await this.slackApi.getConversationHistory(
      organizationId,
      channelId,
      threadTs,
      10,
    );

    return messages
      .filter((m) => m.text)
      .map(
        (m): ConversationMessage => ({
          role: m.bot_id ? 'assistant' : 'user',
          content: m.text ?? '',
          timestamp: m.ts,
        }),
      )
      .slice(-10);
  }
}
