import { pgEnum } from 'drizzle-orm/pg-core';

// Notification enums (owned by this service)
export const notificationChannelEnum = pgEnum('NotificationChannel', [
  'SLACK_DM',
  'SLACK_CHANNEL',
  'EMAIL',
]);

export const notificationStatusEnum = pgEnum('NotificationStatus', [
  'PENDING',
  'SENT',
  'DELIVERED',
  'FAILED',
]);

// Task enums (for reference tables)
export const taskStatusEnum = pgEnum('TaskStatus', [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);

export const taskPriorityEnum = pgEnum('TaskPriority', [
  'LOW',
  'MEDIUM',
  'HIGH',
  'URGENT',
]);

// TypeScript types from enums
export type NotificationChannel =
  (typeof notificationChannelEnum.enumValues)[number];
export type NotificationStatus =
  (typeof notificationStatusEnum.enumValues)[number];
export type TaskStatus = (typeof taskStatusEnum.enumValues)[number];
export type TaskPriority = (typeof taskPriorityEnum.enumValues)[number];
