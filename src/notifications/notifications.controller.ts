import { Body, Controller, Get, Logger, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, InternalAuthGuard, type RequestUser } from '../common';
import { InternalServiceGuard } from '../common/guards/internal-service.guard';
import { NotificationsService } from './notifications.service';
import {
  InternalSendBatchNotificationsSchema,
  InternalSendNotificationSchema,
  RetryNotificationSchema,
  type InternalSendBatchNotificationsInput,
  type InternalSendNotificationInput,
  type NotificationResponse,
  type RetryNotificationInput,
} from './notifications.types';

@Controller('notifications')
@UseGuards(InternalAuthGuard)
export class NotificationsController {
  private readonly logger = new Logger(NotificationsController.name);

  constructor(private readonly notificationsService: NotificationsService) {}

  @Post('send/:taskId')
  async sendNotification(
    @CurrentUser() user: RequestUser,
    @Param('taskId') taskId: string,
  ): Promise<{ notification: NotificationResponse | null }> {
    this.logger.log(`Sending notification for task ${taskId}`);
    const notification = await this.notificationsService.sendTaskNotification(
      taskId,
      user.organizationId,
    );
    return { notification };
  }

  @Post('retry')
  async retryNotification(
    @CurrentUser() user: RequestUser,
    @Body() input: RetryNotificationInput,
  ): Promise<{ notification: NotificationResponse | null }> {
    const validated = RetryNotificationSchema.parse(input);
    this.logger.log(`Retrying notification ${validated.notificationId}`);
    const notification = await this.notificationsService.retryNotification(
      validated.notificationId,
      user.organizationId,
    );
    return { notification };
  }

  @Get('task/:taskId')
  async getNotifications(
    @CurrentUser() user: RequestUser,
    @Param('taskId') taskId: string,
  ): Promise<{ notifications: NotificationResponse[] }> {
    const notifications = await this.notificationsService.getNotifications(
      taskId,
      user.organizationId,
    );
    return { notifications };
  }

  // Internal endpoints for cross-service communication (used by Inngest/Meeting Service)
  @UseGuards(InternalServiceGuard)
  @Post('internal/send')
  async internalSendNotification(
    @Body() input: InternalSendNotificationInput,
  ): Promise<{ notification: NotificationResponse | null }> {
    const validated = InternalSendNotificationSchema.parse(input);
    this.logger.log(`[Internal] Sending notification for task ${validated.taskId}`);
    const notification = await this.notificationsService.sendTaskNotification(
      validated.taskId,
      validated.organizationId,
    );
    return { notification };
  }

  @UseGuards(InternalServiceGuard)
  @Post('internal/send-batch')
  async internalSendBatchNotifications(
    @Body() input: InternalSendBatchNotificationsInput,
  ): Promise<{ sentCount: number }> {
    const validated = InternalSendBatchNotificationsSchema.parse(input);
    this.logger.log(`[Internal] Sending batch notifications for ${validated.taskIds.length} tasks`);
    const sentCount = await this.notificationsService.sendBatchTaskNotifications(
      validated.taskIds,
      validated.organizationId,
    );
    return { sentCount };
  }
}
