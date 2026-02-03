import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, and } from 'drizzle-orm';
import {
  DrizzleService,
  slackWorkspaces,
  slackIdentities,
  tasks,
  slackMessageThreads,
} from '../database';
import { SlackApiService } from './slack-api.service';
import { SlackModalsService } from './slack-modals.service';
import {
  type SlackInteractivePayload,
  type SlackMessageShortcut,
  type SlackViewSubmission,
  type SlackBlockAction,
  type CreateTaskModalMetadata,
  type ViewSubmissionResponse,
  SLACK_CALLBACK_IDS,
  SLACK_BLOCK_IDS,
  SLACK_ACTION_IDS,
} from './types/interactive.types';

@Injectable()
export class SlackInteractiveService {
  private readonly logger = new Logger(SlackInteractiveService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly slackApi: SlackApiService,
    private readonly modals: SlackModalsService,
  ) {
    this.frontendUrl =
      this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000';
  }

  async handleInteraction(
    payload: SlackInteractivePayload,
  ): Promise<ViewSubmissionResponse | void> {
    this.logger.log(`Handling interaction type: ${payload.type}`);

    switch (payload.type) {
      case 'message_action':
        return this.handleMessageShortcut(payload);

      case 'view_submission':
        return this.handleViewSubmission(payload);

      case 'block_actions':
        return this.handleBlockAction(payload);

      case 'shortcut':
        this.logger.debug('Global shortcut received (not implemented)');
        return;

      case 'view_closed':
        this.logger.debug('View closed');
        return;

      default:
        this.logger.warn(
          `Unknown interaction type: ${(payload as { type: string }).type}`,
        );
    }
  }

  private async handleMessageShortcut(
    payload: SlackMessageShortcut,
  ): Promise<void> {
    const { callback_id, trigger_id, team, message, channel } = payload;

    this.logger.log(`Message shortcut: ${callback_id}`);

    // Get workspace
    const workspace = await this.slackApi.getWorkspaceByTeamId(team.id);
    if (!workspace) {
      // Cannot open error modal without workspace - just log
      this.logger.warn(`Workspace not found for team ${team.id}`);
      return;
    }

    switch (callback_id) {
      case SLACK_CALLBACK_IDS.CREATE_TASK_SHORTCUT:
        await this.openCreateTaskModal(
          workspace.organizationId,
          trigger_id,
          team.id,
          channel.id,
          message.ts,
          message.thread_ts,
          message.text,
        );
        break;

      case SLACK_CALLBACK_IDS.ADD_TO_MEETING_SHORTCUT:
        // TODO: Implement add to meeting
        this.logger.log('Add to meeting shortcut not yet implemented');
        break;

      default:
        this.logger.warn(`Unknown message shortcut: ${callback_id}`);
    }
  }

  private async handleViewSubmission(
    payload: SlackViewSubmission,
  ): Promise<ViewSubmissionResponse | void> {
    const { callback_id } = payload.view;

    this.logger.log(`View submission: ${callback_id}`);

    switch (callback_id) {
      case SLACK_CALLBACK_IDS.CREATE_TASK_MODAL:
        return this.handleCreateTaskSubmission(payload);

      default:
        this.logger.debug(`Unhandled view submission: ${callback_id}`);
    }
  }

  private async handleBlockAction(payload: SlackBlockAction): Promise<void> {
    // Block actions are typically fire-and-forget
    // Used for things like button clicks that don't need a response
    for (const action of payload.actions) {
      this.logger.debug(`Block action: ${action.action_id}`);
    }
  }

  private async openCreateTaskModal(
    organizationId: string,
    triggerId: string,
    teamId: string,
    channelId: string,
    messageTs: string,
    threadTs?: string,
    originalText?: string,
  ): Promise<void> {
    const metadata: CreateTaskModalMetadata = {
      channelId,
      messageTs,
      threadTs,
      originalText,
      teamId,
    };

    const modal = await this.modals.buildCreateTaskModal(teamId, metadata);

    await this.slackApi.openModal(
      organizationId,
      triggerId,
      modal as unknown as Record<string, unknown>,
    );

    this.logger.log('Opened create task modal');
  }

  private async handleCreateTaskSubmission(
    payload: SlackViewSubmission,
  ): Promise<ViewSubmissionResponse> {
    const { view, team, user } = payload;
    const values = view.state.values;

    // Extract form values
    const title = this.extractInputValue(
      values,
      SLACK_BLOCK_IDS.TASK_TITLE,
      SLACK_ACTION_IDS.TASK_TITLE_INPUT,
    );
    const description = this.extractInputValue(
      values,
      SLACK_BLOCK_IDS.TASK_DESCRIPTION,
      SLACK_ACTION_IDS.TASK_DESCRIPTION_INPUT,
    );
    const assigneeId = this.extractSelectValue(
      values,
      SLACK_BLOCK_IDS.TASK_ASSIGNEE,
      SLACK_ACTION_IDS.TASK_ASSIGNEE_SELECT,
    );
    const priority =
      this.extractSelectValue(
        values,
        SLACK_BLOCK_IDS.TASK_PRIORITY,
        SLACK_ACTION_IDS.TASK_PRIORITY_SELECT,
      ) ?? 'MEDIUM';
    const dueDate = this.extractDateValue(
      values,
      SLACK_BLOCK_IDS.TASK_DUE_DATE,
      SLACK_ACTION_IDS.TASK_DUE_DATE_PICKER,
    );

    // Validate required fields
    if (!title || title.trim().length === 0) {
      return {
        response_action: 'errors',
        errors: {
          [SLACK_BLOCK_IDS.TASK_TITLE]: 'Title is required',
        },
      };
    }

    // Parse metadata
    let metadata: CreateTaskModalMetadata | null = null;
    try {
      metadata = view.private_metadata
        ? JSON.parse(view.private_metadata)
        : null;
    } catch {
      this.logger.warn('Failed to parse modal metadata');
    }

    // Get workspace and user identity
    const workspace = await this.slackApi.getWorkspaceByTeamId(team.id);
    if (!workspace) {
      return {
        response_action: 'errors',
        errors: {
          [SLACK_BLOCK_IDS.TASK_TITLE]: 'Workspace not connected',
        },
      };
    }

    // Find the Slack user's platform identity
    const [identity] = await this.drizzle.db
      .select()
      .from(slackIdentities)
      .where(
        and(
          eq(slackIdentities.slackUserId, user.id),
          eq(slackIdentities.workspaceId, workspace.id),
        ),
      )
      .limit(1);

    // Create the task
    // Note: In a real implementation, you'd call the Tasks Service API
    // For now, we'll insert directly (since we have read-write access in dev)
    // TODO: Replace with Tasks Service API call
    const [newTask] = await this.drizzle.db
      .insert(tasks)
      .values({
        id: this.generateId(),
        title: title.trim(),
        description: description?.trim() ?? null,
        status: 'PENDING',
        priority: priority as 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT',
        dueDate: dueDate ? new Date(dueDate) : null,
        assigneeId: assigneeId ?? null,
        createdById: identity?.userId ?? null,
        meetingId: '', // TODO: Link to meeting if from meeting context
      })
      .returning({ id: tasks.id, title: tasks.title });

    this.logger.log(`Created task: ${newTask.id}`);

    // Track the message thread association
    if (metadata?.channelId && metadata?.messageTs) {
      await this.drizzle.db
        .insert(slackMessageThreads)
        .values({
          channelId: metadata.channelId,
          messageTs: metadata.messageTs,
          threadTs: metadata.threadTs ?? null,
          workspaceId: workspace.id,
          taskId: newTask.id,
        })
        .onConflictDoUpdate({
          target: [
            slackMessageThreads.channelId,
            slackMessageThreads.messageTs,
            slackMessageThreads.workspaceId,
          ],
          set: {
            taskId: newTask.id,
          },
        });
    }

    // Return success modal
    const successModal = this.modals.buildTaskCreatedSuccessModal(
      newTask.id,
      newTask.title,
      this.frontendUrl,
    );

    return {
      response_action: 'update',
      view: successModal,
    };
  }

  private async openErrorModal(
    organizationId: string,
    triggerId: string,
    title: string,
    message: string,
  ): Promise<void> {
    if (!organizationId) {
      this.logger.error('Cannot open error modal: no organization ID');
      return;
    }

    const modal = this.modals.buildErrorModal(title, message);

    await this.slackApi.openModal(
      organizationId,
      triggerId,
      modal as unknown as Record<string, unknown>,
    );
  }

  private extractInputValue(
    values: Record<string, Record<string, unknown>>,
    blockId: string,
    actionId: string,
  ): string | null {
    const block = values[blockId];
    if (!block) return null;

    const action = block[actionId] as { value?: string } | undefined;
    return action?.value ?? null;
  }

  private extractSelectValue(
    values: Record<string, Record<string, unknown>>,
    blockId: string,
    actionId: string,
  ): string | null {
    const block = values[blockId];
    if (!block) return null;

    const action = block[actionId] as
      | { selected_option?: { value: string } }
      | undefined;
    return action?.selected_option?.value ?? null;
  }

  private extractDateValue(
    values: Record<string, Record<string, unknown>>,
    blockId: string,
    actionId: string,
  ): string | null {
    const block = values[blockId];
    if (!block) return null;

    const action = block[actionId] as { selected_date?: string } | undefined;
    return action?.selected_date ?? null;
  }

  private generateId(): string {
    return `task_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  }
}
