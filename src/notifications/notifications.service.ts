import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { desc, eq, inArray } from 'drizzle-orm';
import { PosthogAnalyticsService } from '../ai';
import {
  COMMUNICATION_ANALYTICS_EVENTS,
  trackCommunicationEvent,
} from '../analytics/collabute-analytics';
import {
  DrizzleService,
  meetings,
  slackIdentities,
  slackMessageThreads,
  taskNotifications,
  tasks,
  users,
  type NotificationChannel,
  type NotificationStatus,
} from '../database';
import { SlackApiService, SuggestionService } from '../slack';
import { InngestService } from '../inngest';
import type { NotificationResponse } from './notifications.types';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly slackApi: SlackApiService,
    private readonly inngestService: InngestService,
    private readonly analytics: PosthogAnalyticsService,
    @Optional() private readonly suggestionService?: SuggestionService,
  ) {}

  async sendTaskNotification(
    taskId: string,
    organizationId: string,
  ): Promise<NotificationResponse | null> {
    const [result] = await this.drizzle.db
      .select({
        task: tasks,
        meetingOrgId: meetings.organizationId,
        assigneeId: users.id,
        slackUserId: slackIdentities.slackUserId,
        workspaceId: slackIdentities.workspaceId,
      })
      .from(tasks)
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .leftJoin(users, eq(tasks.assigneeId, users.id))
      .leftJoin(slackIdentities, eq(users.id, slackIdentities.userId))
      .where(eq(tasks.id, taskId))
      .limit(1);

    if (!result) {
      throw new NotFoundException('Task not found');
    }

    if (result.meetingOrgId !== organizationId) {
      throw new ForbiddenException('Cannot send notification for this task');
    }

    if (!result.slackUserId || !result.assigneeId || !result.workspaceId) {
      this.logger.warn(`No Slack identity for task ${taskId} assignee`);
      return null;
    }

    const [notification] = await this.drizzle.db
      .insert(taskNotifications)
      .values({
        taskId,
        channel: 'SLACK_DM',
        status: 'PENDING',
      })
      .returning();

    try {
      const message = this.formatTaskMessage(result.task);
      const dmResult = await this.slackApi.sendDirectMessage(
        organizationId,
        result.slackUserId,
        message.text,
        { blocks: message.blocks },
      );

      if (!dmResult) {
        throw new Error('Failed to send DM - no response from Slack');
      }

      const [updated] = await this.drizzle.db
        .update(taskNotifications)
        .set({
          status: 'SENT',
          sentAt: new Date(),
          slackChannelId: dmResult.channelId,
          slackMessageTs: dmResult.messageTs,
        })
        .where(eq(taskNotifications.id, notification.id))
        .returning();

      // Track thread for bidirectional sync
      await this.drizzle.db
        .insert(slackMessageThreads)
        .values({
          channelId: dmResult.channelId,
          messageTs: dmResult.messageTs,
          workspaceId: result.workspaceId,
          taskId,
        })
        .onConflictDoNothing();

      // Emit event for real-time updates via Inngest → Meeting Service WebSocket
      await this.inngestService.emitNotificationSent({
        userId: result.assigneeId,
        taskId,
        channel: 'SLACK_DM',
        status: 'SENT',
      });

      // Trigger AI suggestion for additional sharing (e.g., post to team channel)
      await this.triggerTaskAssignedSuggestion(
        taskId,
        organizationId,
        result.assigneeId,
        result.task,
      );

      trackCommunicationEvent(this.analytics, {
        event: COMMUNICATION_ANALYTICS_EVENTS.NOTIFICATION_ASSIGNMENT_RECEIVED,
        distinctId: result.assigneeId,
        organizationId,
        traceId: `task_assignment_${taskId}_${notification.id}`,
        properties: {
          taskId,
          notificationId: notification.id,
          slackChannelId: dmResult.channelId,
        },
      });

      this.logger.log(`Notification sent for task ${taskId}`);
      return this.mapToNotificationResponse(updated);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      await this.drizzle.db
        .update(taskNotifications)
        .set({
          status: 'FAILED',
          errorMessage,
        })
        .where(eq(taskNotifications.id, notification.id));

      this.logger.error(`Failed to send notification for task ${taskId}`, error);
      return null;
    }
  }

  async retryNotification(
    notificationId: string,
    organizationId: string,
  ): Promise<NotificationResponse | null> {
    const [result] = await this.drizzle.db
      .select({
        notification: taskNotifications,
        meetingOrgId: meetings.organizationId,
      })
      .from(taskNotifications)
      .innerJoin(tasks, eq(taskNotifications.taskId, tasks.id))
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .where(eq(taskNotifications.id, notificationId))
      .limit(1);

    if (!result) {
      throw new NotFoundException('Notification not found');
    }

    if (result.meetingOrgId !== organizationId) {
      throw new ForbiddenException('Cannot retry this notification');
    }

    if (result.notification.status !== 'FAILED') {
      return this.mapToNotificationResponse(result.notification);
    }

    return this.sendTaskNotification(result.notification.taskId, result.meetingOrgId);
  }

  async sendBatchTaskNotifications(taskIds: string[], organizationId: string): Promise<number> {
    if (taskIds.length === 0) {
      return 0;
    }

    const taskResults = await this.drizzle.db
      .select({
        task: tasks,
        assigneeId: users.id,
        slackUserId: slackIdentities.slackUserId,
        workspaceId: slackIdentities.workspaceId,
      })
      .from(tasks)
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .leftJoin(users, eq(tasks.assigneeId, users.id))
      .leftJoin(slackIdentities, eq(users.id, slackIdentities.userId))
      .where(inArray(tasks.id, taskIds));

    let notificationsSent = 0;

    for (const result of taskResults) {
      if (!result.slackUserId || !result.assigneeId || !result.workspaceId) {
        continue;
      }

      try {
        const message = this.formatTaskMessage(result.task);
        const dmResult = await this.slackApi.sendDirectMessage(
          organizationId,
          result.slackUserId,
          message.text,
          { blocks: message.blocks },
        );

        if (!dmResult) {
          throw new Error('No response from Slack');
        }

        await this.drizzle.db.insert(taskNotifications).values({
          taskId: result.task.id,
          channel: 'SLACK_DM',
          status: 'SENT',
          sentAt: new Date(),
          slackChannelId: dmResult.channelId,
          slackMessageTs: dmResult.messageTs,
        });

        // Track thread for bidirectional sync
        await this.drizzle.db
          .insert(slackMessageThreads)
          .values({
            channelId: dmResult.channelId,
            messageTs: dmResult.messageTs,
            workspaceId: result.workspaceId,
            taskId: result.task.id,
          })
          .onConflictDoNothing();

        // Emit event for real-time updates
        await this.inngestService.emitNotificationSent({
          userId: result.assigneeId,
          taskId: result.task.id,
          channel: 'SLACK_DM',
          status: 'SENT',
        });

        trackCommunicationEvent(this.analytics, {
          event: COMMUNICATION_ANALYTICS_EVENTS.NOTIFICATION_ASSIGNMENT_RECEIVED,
          distinctId: result.assigneeId,
          organizationId,
          traceId: `task_assignment_${result.task.id}_${dmResult.messageTs}`,
          properties: {
            taskId: result.task.id,
            slackChannelId: dmResult.channelId,
          },
        });

        notificationsSent++;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Failed to send Slack DM';
        await this.drizzle.db.insert(taskNotifications).values({
          taskId: result.task.id,
          channel: 'SLACK_DM',
          status: 'FAILED',
          errorMessage,
        });
      }
    }

    return notificationsSent;
  }

  async getNotifications(taskId: string, organizationId: string): Promise<NotificationResponse[]> {
    const [task] = await this.drizzle.db
      .select({ meetingOrgId: meetings.organizationId })
      .from(tasks)
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .where(eq(tasks.id, taskId))
      .limit(1);

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.meetingOrgId !== organizationId) {
      throw new ForbiddenException('Cannot access notifications for this task');
    }

    const notifications = await this.drizzle.db
      .select()
      .from(taskNotifications)
      .where(eq(taskNotifications.taskId, taskId))
      .orderBy(desc(taskNotifications.createdAt));

    return notifications.map((n) => this.mapToNotificationResponse(n));
  }

  private formatTaskMessage(task: {
    title: string;
    description: string | null;
    priority: string;
    dueDate: Date | null;
  }): { text: string; blocks: Record<string, unknown>[] } {
    const dueDateStr = task.dueDate ? task.dueDate.toLocaleDateString() : null;

    const text = `New task: ${task.title}`;

    const blocks: Record<string, unknown>[] = [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: 'New Task Assigned',
        },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${task.title}*${task.description ? `\n${task.description}` : ''}`,
        },
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Priority: *${task.priority}*${dueDateStr ? ` | Due: *${dueDateStr}*` : ''}`,
          },
        ],
      },
    ];

    return { text, blocks };
  }

  private mapToNotificationResponse(notification: {
    id: string;
    taskId: string;
    channel: NotificationChannel;
    status: NotificationStatus;
    sentAt: Date | null;
    deliveredAt: Date | null;
    errorMessage: string | null;
    createdAt: Date;
  }): NotificationResponse {
    return {
      id: notification.id,
      taskId: notification.taskId,
      channel: notification.channel,
      status: notification.status,
      sentAt: notification.sentAt,
      deliveredAt: notification.deliveredAt,
      errorMessage: notification.errorMessage,
      createdAt: notification.createdAt,
    };
  }

  /**
   * Trigger AI-powered suggestion for task assignment
   * Queues async processing to suggest sharing to team channels
   */
  private async triggerTaskAssignedSuggestion(
    taskId: string,
    organizationId: string,
    assigneeId: string,
    task: {
      id: string;
      title: string;
      description: string | null;
      priority: string;
      dueDate: Date | null;
      assigneeId: string | null;
    },
  ): Promise<void> {
    if (!this.suggestionService) {
      return;
    }

    try {
      // Get assignee name for better suggestion context
      const [assignee] = await this.drizzle.db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, assigneeId))
        .limit(1);

      await this.suggestionService.triggerSuggestion({
        trigger: 'task.assigned',
        organizationId,
        userId: assigneeId,
        contextType: 'task',
        contextId: taskId,
        metadata: {
          taskId: task.id,
          taskTitle: task.title,
          taskDescription: task.description ?? undefined,
          assigneeId,
          assigneeName: assignee?.name ?? undefined,
          priority: task.priority,
          dueDate: task.dueDate?.toISOString(),
        },
      });

      this.logger.debug(`Queued suggestion generation for task ${taskId}`);
    } catch (error) {
      // Don't fail the notification if suggestion fails
      this.logger.warn(`Failed to trigger suggestion for task ${taskId}`, error);
    }
  }
}
