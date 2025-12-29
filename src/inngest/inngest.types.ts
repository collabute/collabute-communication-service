import type { NotificationChannel, NotificationStatus } from '../database';

// Events emitted by Communication Service
export interface NotificationSentEventData {
  userId: string;
  taskId: string;
  channel: NotificationChannel;
  status: NotificationStatus;
}

// Event names
export const INNGEST_EVENTS = {
  NOTIFICATION_SENT: 'communication/notification.sent',
} as const;

export type InngestEventName =
  (typeof INNGEST_EVENTS)[keyof typeof INNGEST_EVENTS];
