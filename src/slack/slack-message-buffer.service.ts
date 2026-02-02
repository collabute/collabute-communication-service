import { Injectable, Logger } from '@nestjs/common';
import { eq, and, sql, inArray } from 'drizzle-orm';
import { getDb, schema } from '../inngest/db';
import { createId } from '../database/schema/utils';

const { slackMessageBuffer, slackWorkspaces } = schema;

interface BufferMessageInput {
  workspaceId: string;
  channelId: string;
  threadTs?: string;
  messageTs: string;
  slackUserId: string;
  text: string;
  metadata?: Record<string, unknown>;
}

export interface BufferedMessageGroup {
  workspaceId: string;
  channelId: string;
  organizationId: string;
  batchId: string;
  messages: Array<{
    id: string;
    slackUserId: string;
    text: string;
    messageTs: string;
    threadTs: string | null;
  }>;
}

@Injectable()
export class SlackMessageBufferService {
  private readonly logger = new Logger(SlackMessageBufferService.name);

  /** Insert a message into the buffer for batch processing */
  async bufferMessage(input: BufferMessageInput): Promise<void> {
    const db = getDb();

    await db.insert(slackMessageBuffer).values({
      workspaceId: input.workspaceId,
      channelId: input.channelId,
      threadTs: input.threadTs,
      messageTs: input.messageTs,
      slackUserId: input.slackUserId,
      text: input.text,
      metadata: input.metadata,
    });

    this.logger.debug(
      `Buffered message: workspace=${input.workspaceId}, channel=${input.channelId}`,
    );
  }

  /**
   * Get unprocessed messages grouped by (workspaceId, channelId).
   * Marks them with a batchId so they won't be picked up by concurrent runs.
   */
  async getUnprocessedBatch(): Promise<BufferedMessageGroup[]> {
    const db = getDb();
    const batchId = createId();

    // Claim unprocessed messages by setting batchId
    const claimed = await db
      .update(slackMessageBuffer)
      .set({ batchId })
      .where(
        and(
          eq(slackMessageBuffer.processed, false),
          sql`${slackMessageBuffer.batchId} IS NULL`,
        ),
      )
      .returning();

    if (claimed.length === 0) {
      return [];
    }

    this.logger.log(
      `Claimed ${claimed.length} messages for batch ${batchId}`,
    );

    // Group by workspace + channel
    const groups = new Map<string, typeof claimed>();
    for (const msg of claimed) {
      const key = `${msg.workspaceId}:${msg.channelId}`;
      const group = groups.get(key) ?? [];
      group.push(msg);
      groups.set(key, group);
    }

    // Resolve organizationId for each workspace
    const workspaceIds = [...new Set(claimed.map((m) => m.workspaceId))];
    const workspaces = await db
      .select({
        id: slackWorkspaces.id,
        organizationId: slackWorkspaces.organizationId,
      })
      .from(slackWorkspaces)
      .where(inArray(slackWorkspaces.id, workspaceIds));

    const orgMap = new Map(workspaces.map((w) => [w.id, w.organizationId]));

    const result: BufferedMessageGroup[] = [];
    for (const [key, msgs] of groups) {
      const [workspaceId, channelId] = key.split(':');
      const organizationId = orgMap.get(workspaceId);
      if (!organizationId) continue;

      result.push({
        workspaceId,
        channelId,
        organizationId,
        batchId,
        messages: msgs.map((m) => ({
          id: m.id,
          slackUserId: m.slackUserId,
          text: m.text,
          messageTs: m.messageTs,
          threadTs: m.threadTs,
        })),
      });
    }

    return result;
  }

  /** Mark messages as processed after batch AI evaluation */
  async markBatchProcessed(batchId: string): Promise<void> {
    const db = getDb();

    await db
      .update(slackMessageBuffer)
      .set({ processed: true })
      .where(eq(slackMessageBuffer.batchId, batchId));

    this.logger.debug(`Batch ${batchId} marked as processed`);
  }
}
