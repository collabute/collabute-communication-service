import { Injectable, Logger } from '@nestjs/common';
import { eq, and, ne } from 'drizzle-orm';
import { ConfigService } from '@nestjs/config';
import {
  DrizzleService,
  slackWorkspaces,
  slackIdentities,
  tasks,
  meetings,
  users,
  type TaskStatus,
  type TaskPriority,
} from '../database';
import {
  type SlackCommandPayload,
  type SlackCommandResponse,
  type SlackBlock,
  type ParsedCommand,
  COLLABUTE_COMMANDS,
} from './types/commands.types';

@Injectable()
export class SlackCommandsService {
  private readonly logger = new Logger(SlackCommandsService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {
    this.frontendUrl = this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000';
  }

  async handleCommand(payload: SlackCommandPayload): Promise<SlackCommandResponse> {
    const parsed = this.parseCommand(payload.text);

    this.logger.log(
      `Processing command: ${payload.command} ${parsed.action} from ${payload.user_name}`,
    );

    switch (parsed.action) {
      case COLLABUTE_COMMANDS.TASKS:
        return this.handleTasksCommand(payload);

      case COLLABUTE_COMMANDS.TASK:
        return this.handleTaskCommand(payload, parsed.args);

      case COLLABUTE_COMMANDS.STANDUP:
        return this.handleStandupCommand(payload);

      case COLLABUTE_COMMANDS.HELP:
      default:
        return this.handleHelpCommand();
    }
  }

  private parseCommand(text: string): ParsedCommand {
    const trimmed = text.trim();
    const parts = trimmed.split(/\s+/);
    const action = parts[0]?.toLowerCase() ?? 'help';
    const args = parts.slice(1);

    return { action, args, raw: trimmed };
  }

  private async handleTasksCommand(payload: SlackCommandPayload): Promise<SlackCommandResponse> {
    // Find workspace by team_id
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, payload.team_id))
      .limit(1);

    if (!workspace) {
      return this.errorResponse('Slack workspace not connected to Collabute.');
    }

    // Find user identity
    const [identity] = await this.drizzle.db
      .select()
      .from(slackIdentities)
      .where(
        and(
          eq(slackIdentities.slackUserId, payload.user_id),
          eq(slackIdentities.workspaceId, workspace.id),
        ),
      )
      .limit(1);

    if (!identity) {
      return this.errorResponse(
        'Your Slack account is not linked to Collabute. Please ask an admin to sync users.',
      );
    }

    // Get tasks assigned to this user (exclude completed/cancelled)
    const userTasks = await this.drizzle.db
      .select({
        id: tasks.id,
        title: tasks.title,
        status: tasks.status,
        priority: tasks.priority,
        dueDate: tasks.dueDate,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.assigneeId, identity.userId),
          ne(tasks.status, 'COMPLETED'),
          ne(tasks.status, 'CANCELLED'),
        ),
      )
      .orderBy(tasks.dueDate)
      .limit(10);

    if (userTasks.length === 0) {
      return {
        response_type: 'ephemeral',
        text: "You don't have any active tasks assigned.",
        blocks: [
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: "✨ *No active tasks!*\nYou don't have any tasks assigned right now.",
            },
          },
        ],
      };
    }

    const blocks: SlackBlock[] = [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `📋 Your Tasks (${userTasks.length})`,
          emoji: true,
        },
      },
      { type: 'divider' },
    ];

    for (const task of userTasks) {
      const statusEmoji = this.getStatusEmoji(task.status);
      const priorityEmoji = this.getPriorityEmoji(task.priority);
      const dueText = task.dueDate
        ? `Due: <!date^${Math.floor(task.dueDate.getTime() / 1000)}^{date_short}|${task.dueDate.toLocaleDateString()}>`
        : 'No due date';

      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${statusEmoji} *${task.title}*\n${priorityEmoji} ${task.priority} • ${dueText}`,
        },
        accessory: {
          type: 'button',
          text: {
            type: 'plain_text',
            text: 'View',
            emoji: true,
          },
          url: `${this.frontendUrl}/tasks/${task.id}`,
          action_id: `view_task_${task.id}`,
        },
      });
    }

    blocks.push(
      { type: 'divider' },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Use \`/collabute task <id>\` to see task details`,
          },
        ],
      },
    );

    return {
      response_type: 'ephemeral',
      blocks,
    };
  }

  private async handleTaskCommand(
    payload: SlackCommandPayload,
    args: string[],
  ): Promise<SlackCommandResponse> {
    const taskId = args[0];

    if (!taskId) {
      return this.errorResponse('Please provide a task ID. Usage: `/collabute task <id>`');
    }

    // Find workspace
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, payload.team_id))
      .limit(1);

    if (!workspace) {
      return this.errorResponse('Slack workspace not connected to Collabute.');
    }

    // Get task details with assignee
    const [task] = await this.drizzle.db
      .select({
        id: tasks.id,
        title: tasks.title,
        description: tasks.description,
        status: tasks.status,
        priority: tasks.priority,
        dueDate: tasks.dueDate,
        createdAt: tasks.createdAt,
        assigneeName: users.name,
        assigneeEmail: users.email,
      })
      .from(tasks)
      .leftJoin(users, eq(tasks.assigneeId, users.id))
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .where(and(eq(tasks.id, taskId), eq(meetings.organizationId, workspace.organizationId)))
      .limit(1);

    if (!task) {
      return this.errorResponse(`Task with ID \`${taskId}\` not found.`);
    }

    const statusEmoji = this.getStatusEmoji(task.status);
    const priorityEmoji = this.getPriorityEmoji(task.priority);

    const blocks: SlackBlock[] = [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `${statusEmoji} ${task.title}`,
          emoji: true,
        },
      },
      { type: 'divider' },
      {
        type: 'section',
        fields: [
          {
            type: 'mrkdwn',
            text: `*Status:*\n${task.status}`,
          },
          {
            type: 'mrkdwn',
            text: `*Priority:*\n${priorityEmoji} ${task.priority}`,
          },
          {
            type: 'mrkdwn',
            text: `*Assignee:*\n${task.assigneeName ?? task.assigneeEmail ?? 'Unassigned'}`,
          },
          {
            type: 'mrkdwn',
            text: `*Due Date:*\n${task.dueDate ? `<!date^${Math.floor(task.dueDate.getTime() / 1000)}^{date_short}|${task.dueDate.toLocaleDateString()}>` : 'Not set'}`,
          },
        ],
      },
    ];

    if (task.description) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Description:*\n${task.description.substring(0, 500)}${task.description.length > 500 ? '...' : ''}`,
        },
      });
    }

    blocks.push(
      { type: 'divider' },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: {
              type: 'plain_text',
              text: '🔗 Open in Collabute',
              emoji: true,
            },
            url: `${this.frontendUrl}/tasks/${task.id}`,
            action_id: `open_task_${task.id}`,
            style: 'primary',
          },
        ],
      },
    );

    return {
      response_type: 'ephemeral',
      blocks,
    };
  }

  private async handleStandupCommand(payload: SlackCommandPayload): Promise<SlackCommandResponse> {
    // Find workspace
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, payload.team_id))
      .limit(1);

    if (!workspace) {
      return this.errorResponse('Slack workspace not connected to Collabute.');
    }

    // Find user identity
    const [identity] = await this.drizzle.db
      .select()
      .from(slackIdentities)
      .where(
        and(
          eq(slackIdentities.slackUserId, payload.user_id),
          eq(slackIdentities.workspaceId, workspace.id),
        ),
      )
      .limit(1);

    if (!identity) {
      return this.errorResponse('Your Slack account is not linked to Collabute.');
    }

    // Get in-progress and pending tasks
    const inProgressTasks = await this.drizzle.db
      .select({ id: tasks.id, title: tasks.title })
      .from(tasks)
      .where(and(eq(tasks.assigneeId, identity.userId), eq(tasks.status, 'IN_PROGRESS')))
      .limit(5);

    const pendingTasks = await this.drizzle.db
      .select({ id: tasks.id, title: tasks.title })
      .from(tasks)
      .where(and(eq(tasks.assigneeId, identity.userId), eq(tasks.status, 'PENDING')))
      .limit(5);

    const blocks: SlackBlock[] = [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: '🌅 Daily Standup',
          emoji: true,
        },
      },
      { type: 'divider' },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*🔄 In Progress (${inProgressTasks.length}):*`,
        },
      },
    ];

    if (inProgressTasks.length > 0) {
      for (const task of inProgressTasks) {
        blocks.push({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `• ${task.title}`,
          },
        });
      }
    } else {
      blocks.push({
        type: 'context',
        elements: [{ type: 'mrkdwn', text: '_No tasks in progress_' }],
      });
    }

    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*📋 Up Next (${pendingTasks.length}):*`,
      },
    });

    if (pendingTasks.length > 0) {
      for (const task of pendingTasks) {
        blocks.push({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `• ${task.title}`,
          },
        });
      }
    } else {
      blocks.push({
        type: 'context',
        elements: [{ type: 'mrkdwn', text: '_No pending tasks_' }],
      });
    }

    blocks.push(
      { type: 'divider' },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: {
              type: 'plain_text',
              text: '📊 View All Tasks',
              emoji: true,
            },
            url: `${this.frontendUrl}/tasks`,
            action_id: 'view_all_tasks',
          },
        ],
      },
    );

    return {
      response_type: 'ephemeral',
      blocks,
    };
  }

  private handleHelpCommand(): SlackCommandResponse {
    return {
      response_type: 'ephemeral',
      blocks: [
        {
          type: 'header',
          text: {
            type: 'plain_text',
            text: '📚 Collabute Commands',
            emoji: true,
          },
        },
        { type: 'divider' },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '*Available Commands:*',
          },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '`/collabute tasks` - View your assigned tasks',
          },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '`/collabute task <id>` - View details for a specific task',
          },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '`/collabute standup` - See your standup summary',
          },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '`/collabute help` - Show this help message',
          },
        },
        { type: 'divider' },
        {
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: `Need more help? Visit <${this.frontendUrl}/help|Collabute Help Center>`,
            },
          ],
        },
      ],
    };
  }

  private errorResponse(message: string): SlackCommandResponse {
    return {
      response_type: 'ephemeral',
      text: message,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `⚠️ ${message}`,
          },
        },
      ],
    };
  }

  private getStatusEmoji(status: TaskStatus): string {
    const emojis: Record<TaskStatus, string> = {
      PENDING: '⏳',
      IN_PROGRESS: '🔄',
      COMPLETED: '✅',
      CANCELLED: '❌',
    };
    return emojis[status] ?? '📋';
  }

  private getPriorityEmoji(priority: TaskPriority): string {
    const emojis: Record<TaskPriority, string> = {
      LOW: '🟢',
      MEDIUM: '🟡',
      HIGH: '🟠',
      URGENT: '🔴',
    };
    return emojis[priority] ?? '⚪';
  }
}
