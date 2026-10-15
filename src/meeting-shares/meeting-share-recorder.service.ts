import { Injectable, Logger } from '@nestjs/common';
import { DrizzleService, meetingShareEvents, type MeetingShareChannel } from '../database';

export interface RecordMeetingShareInput {
  organizationId: string;
  meetingId: string;
  sharedByUserId: string;
  channel: MeetingShareChannel;
  targetLabel: string | null;
  externalRef: string | null;
  url: string | null;
}

/**
 * Notes that a meeting was shared, for the meeting trail. Best effort: the
 * message has already gone out, so a failed write is logged, never thrown.
 */
@Injectable()
export class MeetingShareRecorder {
  private readonly logger = new Logger(MeetingShareRecorder.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async record(input: RecordMeetingShareInput): Promise<void> {
    try {
      await this.drizzle.db.insert(meetingShareEvents).values({
        organizationId: input.organizationId,
        meetingId: input.meetingId,
        sharedByUserId: input.sharedByUserId,
        channel: input.channel,
        targetLabel: input.targetLabel?.trim() || null,
        externalRef: input.externalRef,
        url: input.url,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'insert failed';
      this.logger.warn(
        `Could not record ${input.channel} share of meeting ${input.meetingId}: ${message}`,
      );
    }
  }
}
