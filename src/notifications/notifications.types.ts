import { z } from 'zod';
import {
  notificationChannelEnum,
  type NotificationChannel,
  type NotificationStatus,
} from '../database';

export const SendNotificationSchema = z.object({
  taskId: z.string(),
  channel: z.enum(notificationChannelEnum.enumValues),
});

export type SendNotificationInput = z.infer<typeof SendNotificationSchema>;

export const SendBatchNotificationsSchema = z.object({
  taskIds: z.array(z.string()).min(1),
});

export type SendBatchNotificationsInput = z.infer<
  typeof SendBatchNotificationsSchema
>;

export const RetryNotificationSchema = z.object({
  notificationId: z.string(),
});

export type RetryNotificationInput = z.infer<typeof RetryNotificationSchema>;

// Internal API schema for cross-service calls
export const InternalSendNotificationSchema = z.object({
  taskId: z.string(),
  organizationId: z.string(),
});

export type InternalSendNotificationInput = z.infer<
  typeof InternalSendNotificationSchema
>;

export const InternalSendBatchNotificationsSchema = z.object({
  taskIds: z.array(z.string()).min(1),
  organizationId: z.string(),
});

export type InternalSendBatchNotificationsInput = z.infer<
  typeof InternalSendBatchNotificationsSchema
>;

export interface NotificationResponse {
  id: string;
  taskId: string;
  channel: NotificationChannel;
  status: NotificationStatus;
  sentAt: Date | null;
  deliveredAt: Date | null;
  errorMessage: string | null;
  createdAt: Date;
}

export interface NotificationSentEvent {
  taskId: string;
  channel: NotificationChannel;
  status: NotificationStatus;
}
