import { Injectable, Logger } from '@nestjs/common';
import { inngest } from './inngest.client';
import {
  INNGEST_EVENTS,
  type NotificationSentEventData,
} from './inngest.types';

@Injectable()
export class InngestService {
  private readonly logger = new Logger(InngestService.name);

  async emitNotificationSent(data: NotificationSentEventData): Promise<void> {
    try {
      await inngest.send({
        name: INNGEST_EVENTS.NOTIFICATION_SENT,
        data,
      });
      this.logger.debug(
        `Emitted ${INNGEST_EVENTS.NOTIFICATION_SENT} for task ${data.taskId}`,
      );
    } catch (error) {
      this.logger.error('Failed to emit notification sent event', error);
      // Don't throw - notification delivery succeeded, just event emission failed
    }
  }
}
