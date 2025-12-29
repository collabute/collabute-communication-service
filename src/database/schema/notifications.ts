import { pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { notificationChannelEnum, notificationStatusEnum } from './enums';

// Task notification delivery tracking
export const taskNotifications = pgTable(
  'task_notifications',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    channel: notificationChannelEnum('channel').notNull(),
    status: notificationStatusEnum('status').notNull().default('PENDING'),

    slackChannelId: text('slack_channel_id'),
    slackMessageTs: text('slack_message_ts'),

    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    errorMessage: text('error_message'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),

    taskId: text('task_id').notNull(),
  },
  (table) => [
    index('task_notifications_task_id_idx').on(table.taskId),
    index('task_notifications_status_idx').on(table.status),
  ],
);
