import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import {
  DrizzleService,
  slackWorkspaces,
  slackIdentities,
  users,
  members,
} from '../database';
import type { SlackBlock } from './types/commands.types';
import {
  type SlackModalView,
  type CreateTaskModalMetadata,
  SLACK_CALLBACK_IDS,
  SLACK_BLOCK_IDS,
  SLACK_ACTION_IDS,
} from './types/interactive.types';

@Injectable()
export class SlackModalsService {
  private readonly logger = new Logger(SlackModalsService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async buildCreateTaskModal(
    teamId: string,
    metadata: CreateTaskModalMetadata,
  ): Promise<SlackModalView> {
    // Get workspace to find organization
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    // Get organization members for assignee dropdown
    const orgMembers = workspace
      ? await this.drizzle.db
          .select({
            userId: users.id,
            name: users.name,
            email: users.email,
          })
          .from(members)
          .innerJoin(users, eq(members.userId, users.id))
          .where(eq(members.organizationId, workspace.organizationId))
          .limit(50)
      : [];

    // Build assignee options
    const assigneeOptions = orgMembers.map((member) => ({
      text: {
        type: 'plain_text' as const,
        text: member.name ?? member.email,
        emoji: true,
      },
      value: member.userId,
    }));

    // Priority options
    const priorityOptions = [
      {
        text: { type: 'plain_text' as const, text: '🟢 Low', emoji: true },
        value: 'LOW',
      },
      {
        text: { type: 'plain_text' as const, text: '🟡 Medium', emoji: true },
        value: 'MEDIUM',
      },
      {
        text: { type: 'plain_text' as const, text: '🟠 High', emoji: true },
        value: 'HIGH',
      },
      {
        text: { type: 'plain_text' as const, text: '🔴 Urgent', emoji: true },
        value: 'URGENT',
      },
    ];

    // Extract title from message (first line or first 50 chars)
    const suggestedTitle = this.extractTitle(metadata.originalText ?? '');

    const blocks: SlackBlock[] = [
      // Title input
      {
        type: 'section',
        block_id: SLACK_BLOCK_IDS.TASK_TITLE,
        text: {
          type: 'mrkdwn',
          text: '*Task Title*',
        },
        accessory: {
          type: 'button',
          text: { type: 'plain_text', text: ' ', emoji: true },
          action_id: 'noop',
        },
      },
      {
        type: 'actions',
        block_id: `${SLACK_BLOCK_IDS.TASK_TITLE}_input`,
        elements: [],
      },
      // Description
      {
        type: 'section',
        block_id: SLACK_BLOCK_IDS.TASK_DESCRIPTION,
        text: {
          type: 'mrkdwn',
          text: '*Description*',
        },
      },
      { type: 'divider' },
      // Assignee and Priority row
      {
        type: 'section',
        block_id: SLACK_BLOCK_IDS.TASK_ASSIGNEE,
        text: {
          type: 'mrkdwn',
          text: '*Assignee*',
        },
      },
      {
        type: 'section',
        block_id: SLACK_BLOCK_IDS.TASK_PRIORITY,
        text: {
          type: 'mrkdwn',
          text: '*Priority*',
        },
      },
      // Due date
      {
        type: 'section',
        block_id: SLACK_BLOCK_IDS.TASK_DUE_DATE,
        text: {
          type: 'mrkdwn',
          text: '*Due Date*',
        },
      },
    ];

    // Build the modal with proper input blocks
    return {
      type: 'modal',
      callback_id: SLACK_CALLBACK_IDS.CREATE_TASK_MODAL,
      private_metadata: JSON.stringify(metadata),
      title: {
        type: 'plain_text',
        text: 'Create Task',
        emoji: true,
      },
      submit: {
        type: 'plain_text',
        text: 'Create',
        emoji: true,
      },
      close: {
        type: 'plain_text',
        text: 'Cancel',
        emoji: true,
      },
      blocks: this.buildCreateTaskFormBlocks(
        suggestedTitle,
        metadata.originalText ?? '',
        assigneeOptions,
        priorityOptions,
      ),
    };
  }

  private buildCreateTaskFormBlocks(
    suggestedTitle: string,
    description: string,
    assigneeOptions: Array<{
      text: { type: 'plain_text'; text: string; emoji: boolean };
      value: string;
    }>,
    priorityOptions: Array<{
      text: { type: 'plain_text'; text: string; emoji: boolean };
      value: string;
    }>,
  ): SlackBlock[] {
    const blocks: SlackBlock[] = [
      // Title input
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: '*📋 Task Details*',
        },
      },
      { type: 'divider' },
    ];

    // We need to use input blocks for modal forms
    // Cast to any to work around strict typing for input blocks
    const inputBlocks = [
      {
        type: 'input',
        block_id: SLACK_BLOCK_IDS.TASK_TITLE,
        label: {
          type: 'plain_text',
          text: 'Title',
          emoji: true,
        },
        element: {
          type: 'plain_text_input',
          action_id: SLACK_ACTION_IDS.TASK_TITLE_INPUT,
          initial_value: suggestedTitle,
          placeholder: {
            type: 'plain_text',
            text: 'Enter task title',
          },
        },
      },
      {
        type: 'input',
        block_id: SLACK_BLOCK_IDS.TASK_DESCRIPTION,
        label: {
          type: 'plain_text',
          text: 'Description',
          emoji: true,
        },
        optional: true,
        element: {
          type: 'plain_text_input',
          action_id: SLACK_ACTION_IDS.TASK_DESCRIPTION_INPUT,
          multiline: true,
          initial_value: description.substring(0, 3000),
          placeholder: {
            type: 'plain_text',
            text: 'Add more details...',
          },
        },
      },
      {
        type: 'input',
        block_id: SLACK_BLOCK_IDS.TASK_ASSIGNEE,
        label: {
          type: 'plain_text',
          text: 'Assignee',
          emoji: true,
        },
        optional: true,
        element:
          assigneeOptions.length > 0
            ? {
                type: 'static_select',
                action_id: SLACK_ACTION_IDS.TASK_ASSIGNEE_SELECT,
                placeholder: {
                  type: 'plain_text',
                  text: 'Select assignee',
                },
                options: assigneeOptions,
              }
            : {
                type: 'plain_text_input',
                action_id: SLACK_ACTION_IDS.TASK_ASSIGNEE_SELECT,
                placeholder: {
                  type: 'plain_text',
                  text: 'No team members available',
                },
              },
      },
      {
        type: 'input',
        block_id: SLACK_BLOCK_IDS.TASK_PRIORITY,
        label: {
          type: 'plain_text',
          text: 'Priority',
          emoji: true,
        },
        element: {
          type: 'static_select',
          action_id: SLACK_ACTION_IDS.TASK_PRIORITY_SELECT,
          initial_option: priorityOptions[1], // Default to Medium
          options: priorityOptions,
        },
      },
      {
        type: 'input',
        block_id: SLACK_BLOCK_IDS.TASK_DUE_DATE,
        label: {
          type: 'plain_text',
          text: 'Due Date',
          emoji: true,
        },
        optional: true,
        element: {
          type: 'datepicker',
          action_id: SLACK_ACTION_IDS.TASK_DUE_DATE_PICKER,
          placeholder: {
            type: 'plain_text',
            text: 'Select a date',
          },
        },
      },
    ];

    return [...blocks, ...(inputBlocks as unknown as SlackBlock[])];
  }

  buildTaskCreatedSuccessModal(
    taskId: string,
    taskTitle: string,
    frontendUrl: string,
  ): SlackModalView {
    return {
      type: 'modal',
      callback_id: SLACK_CALLBACK_IDS.TASK_CREATED_SUCCESS,
      title: {
        type: 'plain_text',
        text: 'Task Created',
        emoji: true,
      },
      close: {
        type: 'plain_text',
        text: 'Done',
        emoji: true,
      },
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `✅ *Task created successfully!*\n\n*${taskTitle}*`,
          },
        },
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
              url: `${frontendUrl}/tasks/${taskId}`,
              action_id: `open_task_${taskId}`,
              style: 'primary',
            },
          ],
        },
      ],
    };
  }

  buildErrorModal(title: string, message: string): SlackModalView {
    return {
      type: 'modal',
      callback_id: 'error_modal',
      title: {
        type: 'plain_text',
        text: title,
        emoji: true,
      },
      close: {
        type: 'plain_text',
        text: 'Close',
        emoji: true,
      },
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

  private extractTitle(text: string): string {
    if (!text) return '';

    // Get first line or first 50 characters
    const firstLine = text.split('\n')[0] ?? '';
    const cleaned = firstLine.replace(/<[^>]+>/g, '').trim(); // Remove Slack formatting

    if (cleaned.length <= 50) {
      return cleaned;
    }

    // Truncate at word boundary
    const truncated = cleaned.substring(0, 50);
    const lastSpace = truncated.lastIndexOf(' ');
    return lastSpace > 20
      ? truncated.substring(0, lastSpace) + '...'
      : truncated + '...';
  }
}
