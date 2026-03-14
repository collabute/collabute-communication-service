import { Injectable } from '@nestjs/common';
import type { AgentStreamEvent } from '../../common/clients/meeting-service.client';
import type {
  SlackAgentBackendEvent,
  SlackAssistantContext,
} from './slack-chat-sdk.types';

@Injectable()
export class SlackMeetingStreamMapperService {
  mapEvent(event: AgentStreamEvent): SlackAgentBackendEvent | null {
    switch (event.type) {
      case 'chunk':
        return event.content
          ? {
              text: event.content,
              type: 'text',
            }
          : null;

      case 'tool_call':
        return event.toolCall
          ? {
              arguments: event.toolCall.arguments,
              id: event.toolCall.id,
              name: event.toolCall.name,
              type: 'tool_call',
            }
          : null;

      case 'tool_result':
        return event.toolResult
          ? {
              id: event.toolResult.id,
              ok: !this.isErrorResult(event.toolResult.result),
              output: this.formatToolResult(event.toolResult.result),
              result: event.toolResult.result,
              type: 'tool_result',
            }
          : null;

      case 'done':
        return {
          conversationId: event.content,
          type: 'done',
        };

      case 'error':
        return {
          error: event.error ?? 'Unknown meeting-service stream error',
          type: 'error',
        };

      default:
        return null;
    }
  }

  getStatusForTool(toolName: string): string {
    const statusMap: Record<string, string> = {
      createTask: 'Creating task...',
      getCalendarEventsForDate: 'Checking calendar...',
      getMeetingSummary: 'Fetching meeting details...',
      getMyTasks: 'Loading tasks...',
      getOverdueTasks: 'Checking overdue tasks...',
      getProjectStats: 'Getting project stats...',
      getRecentActivity: 'Loading activity...',
      getRecentMeetings: 'Searching meetings...',
      getSlackChannelInfo: 'Getting channel info...',
      getSlackConversations: 'Reading Slack messages...',
      getSlackThreadReplies: 'Loading thread...',
      getSlackUserInfo: 'Getting user info...',
      getTaskSuggestions: 'Finding suggestions...',
      getUpcomingCalendarEvents: 'Checking calendar...',
      listSlackChannels: 'Listing channels...',
      listSlackUsers: 'Listing users...',
      searchEmails: 'Searching emails...',
      searchSlackMessages: 'Searching Slack...',
      searchTasks: 'Searching tasks...',
      sendSlackMessage: 'Sending message...',
    };

    return statusMap[toolName] ?? 'Working...';
  }

  getTaskTitle(toolName: string): string {
    const titleMap: Record<string, string> = {
      createTask: 'Create task',
      getCalendarEventsForDate: 'Calendar search',
      getMeetingSummary: 'Meeting summary lookup',
      getMyTasks: 'Task lookup',
      getOverdueTasks: 'Overdue task lookup',
      getProjectStats: 'Project stats lookup',
      getRecentActivity: 'Recent activity lookup',
      getRecentMeetings: 'Recent meetings lookup',
      getSlackChannelInfo: 'Slack channel info',
      getSlackConversations: 'Slack conversation lookup',
      getSlackThreadReplies: 'Slack thread replies',
      getSlackUserInfo: 'Slack user info',
      getTaskSuggestions: 'Task suggestion lookup',
      getUpcomingCalendarEvents: 'Upcoming calendar lookup',
      listSlackChannels: 'Slack channel list',
      listSlackUsers: 'Slack user list',
      searchEmails: 'Email search',
      searchSlackMessages: 'Slack message search',
      searchTasks: 'Task search',
      sendSlackMessage: 'Slack message send',
    };

    return titleMap[toolName] ?? toolName;
  }

  getSuggestedPrompts(
    toolsUsed: string[],
  ): Array<{ message: string; title: string }> {
    const lastTool = toolsUsed[toolsUsed.length - 1];

    const promptMap: Record<string, Array<{ message: string; title: string }>> =
      {
        createTask: [
          { message: 'Show my tasks', title: 'My tasks' },
          { message: 'Create another task', title: 'Create another' },
        ],
        getMeetingSummary: [
          {
            message: 'What action items came from this meeting?',
            title: 'Action items',
          },
          { message: 'Show other recent meetings', title: 'Other meetings' },
          { message: 'Create a task from this meeting', title: 'Create task' },
        ],
        getMyTasks: [
          { message: 'Create a new task', title: 'Create task' },
          { message: 'Show overdue tasks', title: 'Overdue' },
          { message: 'Show project progress', title: 'Project stats' },
        ],
        getRecentMeetings: [
          {
            message: 'Summarize the most recent meeting',
            title: 'Summary',
          },
          {
            message: 'What action items came from meetings?',
            title: 'Action items',
          },
        ],
        getUpcomingCalendarEvents: [
          { message: "What's on my calendar tomorrow?", title: 'Tomorrow' },
          { message: 'Show my schedule for this week', title: 'This week' },
          { message: 'Show my tasks', title: 'Tasks' },
        ],
      };

    return (
      promptMap[lastTool] ?? [
        {
          message: "What happened in today's meetings?",
          title: 'Meeting summary',
        },
        { message: 'What tasks are assigned to me?', title: 'My tasks' },
        {
          message: 'Show me action items from recent meetings',
          title: 'Action items',
        },
      ]
    );
  }

  buildTitleFromMessage(message: string): string {
    const normalized = message
      .replace(/^@\S+\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!normalized) {
      return 'Collabute conversation';
    }

    return normalized.length > 60
      ? `${normalized.slice(0, 57).trimEnd()}...`
      : normalized;
  }

  mergeAssistantContext(
    current: SlackAssistantContext | undefined,
    next: SlackAssistantContext,
  ): SlackAssistantContext {
    return {
      ...current,
      ...next,
    };
  }

  private formatToolResult(result: unknown): string | undefined {
    if (result === undefined || result === null) {
      return undefined;
    }

    if (typeof result === 'string') {
      return result;
    }

    try {
      const json = JSON.stringify(result);
      return json.length > 280 ? `${json.slice(0, 277)}...` : json;
    } catch {
      return String(result);
    }
  }

  private isErrorResult(result: unknown): boolean {
    return Boolean(
      result &&
        typeof result === 'object' &&
        'error' in result &&
        typeof (result as { error?: unknown }).error === 'string',
    );
  }
}
