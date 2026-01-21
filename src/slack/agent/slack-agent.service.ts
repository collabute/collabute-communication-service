import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiService } from '../../ai';
import { SlackApiService } from '../slack-api.service';
import { IntentParserService } from './intent-parser.service';
import type {
  AgentIntent,
  AgentResponse,
  ConversationContext,
  ConversationMessage,
  SuggestedPrompt,
  MeetingContext,
  TaskContext,
} from './agent.types';
import {
  DEFAULT_SUGGESTED_PROMPTS,
  INTENT_FOLLOW_UP_PROMPTS,
} from './agent.types';

const RESPONSE_SYSTEM_PROMPT = `You are Collabute, a helpful meeting and task management assistant.
Keep responses concise and friendly. Use markdown formatting sparingly.
When presenting lists, use bullet points.
If you don't have information to answer a question, say so honestly.`;

interface AssistantMessageContext {
  teamId: string;
  channelId: string;
  userId: string;
  text: string;
  threadTs?: string;
  eventTs: string;
}

@Injectable()
export class SlackAgentService {
  private readonly logger = new Logger(SlackAgentService.name);
  private readonly meetingServiceUrl: string;
  private readonly taskServiceUrl: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly slackApi: SlackApiService,
    private readonly intentParser: IntentParserService,
    private readonly aiService: AiService,
  ) {
    this.meetingServiceUrl = this.configService.get<string>(
      'MEETING_SERVICE_URL',
      'http://localhost:3001',
    );
    this.taskServiceUrl = this.configService.get<string>(
      'TASK_SERVICE_URL',
      'http://localhost:3004',
    );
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
    this.logger.log(`Assistant thread started: user=${userId}, channel=${channelId}`);

    const workspace = await this.slackApi.getWorkspaceByTeamId(teamId);
    if (!workspace) {
      this.logger.warn(`No workspace found for team ${teamId}`);
      return;
    }

    // Set initial suggested prompts
    await this.slackApi.setAssistantSuggestedPrompts(
      workspace.organizationId,
      channelId,
      '', // No thread_ts for initial prompts
      DEFAULT_SUGGESTED_PROMPTS,
    );
  }

  /**
   * Handle a direct message to the assistant
   */
  async handleDirectMessage(context: AssistantMessageContext): Promise<void> {
    const { teamId, channelId, userId, text, threadTs, eventTs } = context;

    this.logger.log(`Agent message: user=${userId}, text="${text.slice(0, 50)}..."`);

    const workspace = await this.slackApi.getWorkspaceByTeamId(teamId);
    if (!workspace) {
      this.logger.warn(`No workspace found for team ${teamId}`);
      return;
    }

    const organizationId = workspace.organizationId;
    const messageThreadTs = threadTs ?? eventTs;

    try {
      // 1. Set thinking status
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

      // 3. Parse user intent
      const intent = await this.intentParser.parseIntent(text, history);
      this.logger.debug(`Parsed intent: ${intent.type}`);

      // 4. Update status based on intent
      await this.setStatusForIntent(organizationId, channelId, messageThreadTs, intent);

      // 5. Generate response
      const response = await this.generateResponse(intent, {
        threadTs: messageThreadTs,
        channelId,
        userId,
        teamId,
        history,
      });

      // 6. Clear status
      await this.slackApi.setAssistantThreadStatus(
        organizationId,
        channelId,
        messageThreadTs,
        '',
      );

      // 7. Send response message
      await this.slackApi.sendMessage(
        organizationId,
        channelId,
        response.text,
        {
          threadTs: messageThreadTs,
          blocks: response.blocks,
        },
      );

      // 8. Set follow-up prompts
      const prompts = response.suggestedPrompts ?? INTENT_FOLLOW_UP_PROMPTS[intent.type];
      if (prompts?.length) {
        await this.slackApi.setAssistantSuggestedPrompts(
          organizationId,
          channelId,
          messageThreadTs,
          prompts,
        );
      }
    } catch (error) {
      this.logger.error('Failed to handle agent message', error);

      // Clear status and send error message
      await this.slackApi.setAssistantThreadStatus(
        organizationId,
        channelId,
        messageThreadTs,
        '',
      );

      await this.slackApi.sendMessage(
        organizationId,
        channelId,
        "I'm sorry, I encountered an error processing your request. Please try again.",
        { threadTs: messageThreadTs },
      );
    }
  }

  private async setStatusForIntent(
    organizationId: string,
    channelId: string,
    threadTs: string,
    intent: AgentIntent,
  ): Promise<void> {
    const statusMap: Record<AgentIntent['type'], string> = {
      meeting_summary: 'Searching meetings...',
      task_list: 'Fetching tasks...',
      task_create: 'Creating task...',
      search_meetings: 'Searching meetings...',
      share_to_channel: 'Preparing to share...',
      general_question: 'Thinking...',
      greeting: '',
      help: '',
    };

    const status = statusMap[intent.type];
    if (status) {
      await this.slackApi.setAssistantThreadStatus(
        organizationId,
        channelId,
        threadTs,
        status,
      );
    }
  }

  private async generateResponse(
    intent: AgentIntent,
    context: ConversationContext,
  ): Promise<AgentResponse> {
    switch (intent.type) {
      case 'greeting':
        return this.generateGreetingResponse();

      case 'help':
        return this.generateHelpResponse();

      case 'meeting_summary':
        return this.generateMeetingSummaryResponse(intent, context);

      case 'task_list':
        return this.generateTaskListResponse(intent, context);

      case 'task_create':
        return this.generateTaskCreateResponse(intent, context);

      case 'search_meetings':
        return this.generateSearchMeetingsResponse(intent, context);

      case 'share_to_channel':
        return this.generateShareToChannelResponse(intent, context);

      case 'general_question':
        return this.generateGeneralResponse(intent, context);

      default:
        return { text: "I'm not sure how to help with that. Try asking about meetings or tasks!" };
    }
  }

  private generateGreetingResponse(): AgentResponse {
    return {
      text: "Hello! I'm Collabute, your meeting and task assistant. I can help you with:\n\n" +
        "• *Meeting summaries* - See what happened in your meetings\n" +
        "• *Task management* - View and create tasks\n" +
        "• *Action items* - Track follow-ups from meetings\n\n" +
        "What would you like to know?",
      suggestedPrompts: DEFAULT_SUGGESTED_PROMPTS,
    };
  }

  private generateHelpResponse(): AgentResponse {
    return {
      text: "Here's what I can help you with:\n\n" +
        "*Meetings*\n" +
        "• \"What happened in today's standup?\" - Get meeting summaries\n" +
        "• \"Summarize yesterday's meetings\" - Review past meetings\n" +
        "• \"Search for meetings about X\" - Find specific discussions\n\n" +
        "*Tasks*\n" +
        "• \"Show my tasks\" - View tasks assigned to you\n" +
        "• \"Create a task: [title]\" - Create a new task\n" +
        "• \"Show overdue tasks\" - See what needs attention\n\n" +
        "*Sharing*\n" +
        "• \"Share summary to #channel\" - Post content to Slack channels\n\n" +
        "Just ask naturally, and I'll do my best to help!",
      suggestedPrompts: DEFAULT_SUGGESTED_PROMPTS,
    };
  }

  private async generateMeetingSummaryResponse(
    intent: AgentIntent & { type: 'meeting_summary' },
    context: ConversationContext,
  ): Promise<AgentResponse> {
    // TODO: Integrate with meeting service
    // For now, return a placeholder
    const timeframeText = intent.timeframe
      ? `for ${intent.timeframe.replace('_', ' ')}`
      : intent.query
        ? `matching "${intent.query}"`
        : 'recent';

    // Placeholder - would fetch from meeting service
    const meetings = await this.fetchMeetings(context, intent);

    if (meetings.length === 0) {
      return {
        text: `I couldn't find any meetings ${timeframeText}. Try broadening your search or check that meetings are being recorded.`,
      };
    }

    const summary = meetings
      .map((m) => `*${m.title}* (${m.date})\n${m.summary ?? 'No summary available'}`)
      .join('\n\n');

    return {
      text: `Here are the meetings ${timeframeText}:\n\n${summary}`,
    };
  }

  private async generateTaskListResponse(
    intent: AgentIntent & { type: 'task_list' },
    context: ConversationContext,
  ): Promise<AgentResponse> {
    // TODO: Integrate with task service
    const tasks = await this.fetchTasks(context, intent.filter);

    if (tasks.length === 0) {
      const filterText = intent.filter === 'overdue' ? 'overdue ' : '';
      return {
        text: `You don't have any ${filterText}tasks right now. Great job staying on top of things!`,
      };
    }

    const taskList = tasks
      .map((t) => {
        const status = t.status === 'done' ? '✅' : '⬜';
        const due = t.dueDate ? ` (due: ${t.dueDate})` : '';
        return `${status} ${t.title}${due}`;
      })
      .join('\n');

    return {
      text: `Here are your tasks:\n\n${taskList}`,
    };
  }

  private async generateTaskCreateResponse(
    intent: AgentIntent & { type: 'task_create' },
    context: ConversationContext,
  ): Promise<AgentResponse> {
    // TODO: Integrate with task service to create task
    const { title, assignee, dueDate } = intent;

    // Placeholder - would create task via task service
    const created = await this.createTask(context, title, assignee, dueDate);

    if (created) {
      let response = `✅ Created task: *${title}*`;
      if (assignee) response += `\nAssigned to: ${assignee}`;
      if (dueDate) response += `\nDue: ${dueDate}`;
      return { text: response };
    }

    return {
      text: `I wasn't able to create the task "${title}". Please try again or create it directly in the app.`,
    };
  }

  private async generateSearchMeetingsResponse(
    intent: AgentIntent & { type: 'search_meetings' },
    context: ConversationContext,
  ): Promise<AgentResponse> {
    const { query } = intent;
    const meetings = await this.fetchMeetings(context, { query });

    if (meetings.length === 0) {
      return {
        text: `I couldn't find any meetings matching "${query}". Try different keywords or check your meeting history in the app.`,
      };
    }

    const results = meetings
      .slice(0, 5)
      .map((m) => `• *${m.title}* (${m.date})`)
      .join('\n');

    return {
      text: `Found ${meetings.length} meeting(s) matching "${query}":\n\n${results}${meetings.length > 5 ? '\n\n...and more' : ''}`,
    };
  }

  private async generateShareToChannelResponse(
    intent: AgentIntent & { type: 'share_to_channel' },
    _context: ConversationContext,
  ): Promise<AgentResponse> {
    // TODO: Implement sharing flow
    return {
      text: `Sharing to channels is coming soon! For now, you can copy the content and share it manually, or use the desktop app's share suggestions.`,
    };
  }

  private async generateGeneralResponse(
    intent: AgentIntent & { type: 'general_question' },
    context: ConversationContext,
  ): Promise<AgentResponse> {
    if (!this.aiService.isAvailable()) {
      return {
        text: "I can help you with meeting summaries and tasks. Try asking about your recent meetings or tasks!",
      };
    }

    try {
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: RESPONSE_SYSTEM_PROMPT },
        ...context.history.slice(-5).map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        })),
        { role: 'user', content: intent.query },
      ];

      const response = await this.aiService.generateText({
        model: 'groq/llama-3.1-8b-instant',
        messages,
        temperature: 0.7,
      });

      return { text: response };
    } catch (error) {
      this.logger.error('Failed to generate AI response', error);
      return {
        text: "I can help you with meeting summaries and tasks. What would you like to know?",
      };
    }
  }

  private async getConversationHistory(
    organizationId: string,
    channelId: string,
    threadTs: string,
  ): Promise<ConversationMessage[]> {
    const botUserId = await this.slackApi.getBotUserId(organizationId);
    const messages = await this.slackApi.getConversationHistory(
      organizationId,
      channelId,
      threadTs,
      10,
    );

    return messages
      .filter((m) => m.text)
      .map((m): ConversationMessage => ({
        role: m.bot_id ? 'assistant' : 'user',
        content: m.text ?? '',
        timestamp: m.ts,
      }))
      .slice(-10);
  }

  // ============================================================================
  // Service Integration Methods (Placeholders)
  // ============================================================================

  private async fetchMeetings(
    _context: ConversationContext,
    _intent: { query?: string; timeframe?: string },
  ): Promise<MeetingContext[]> {
    // TODO: Call meeting service
    // For now, return empty array - will be implemented when cross-service integration is added
    this.logger.debug('fetchMeetings: Integration pending');
    return [];
  }

  private async fetchTasks(
    _context: ConversationContext,
    _filter?: string,
  ): Promise<TaskContext[]> {
    // TODO: Call task service
    // For now, return empty array - will be implemented when cross-service integration is added
    this.logger.debug('fetchTasks: Integration pending');
    return [];
  }

  private async createTask(
    _context: ConversationContext,
    _title: string,
    _assignee?: string,
    _dueDate?: string,
  ): Promise<boolean> {
    // TODO: Call task service
    // For now, return false - will be implemented when cross-service integration is added
    this.logger.debug('createTask: Integration pending');
    return false;
  }
}
