import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { createId } from './utils';

/** Mirrors the gateway's meeting_share_events (the gateway owns the migration). */
export const MEETING_SHARE_CHANNELS = ['slack', 'teams', 'email', 'link'] as const;
export type MeetingShareChannel = (typeof MEETING_SHARE_CHANNELS)[number];

/**
 * A meeting summary a person sent outside Collabute. Written by the Share to
 * Slack / Share to Teams flows; read by the gateway's meeting trail.
 * Not meeting-service's meeting_shares (share links), a different table.
 */
export const meetingShareEvents = pgTable(
  'meeting_share_events',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    meetingId: text('meeting_id').notNull(),
    organizationId: text('organization_id').notNull(),
    sharedByUserId: text('shared_by_user_id'),
    channel: text('channel').notNull().$type<MeetingShareChannel>(),
    // Human label for the destination: "#launch", "Sara Chen".
    targetLabel: text('target_label'),
    // Provider reference: Slack "channelId:ts", Teams "conversationId:messageId".
    externalRef: text('external_ref'),
    url: text('url'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgMeetingIdx: index('meeting_share_events_org_meeting_idx').on(
      table.organizationId,
      table.meetingId,
    ),
  }),
);

export type MeetingShareEvent = typeof meetingShareEvents.$inferSelect;
export type NewMeetingShareEvent = typeof meetingShareEvents.$inferInsert;
