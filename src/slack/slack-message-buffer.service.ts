import { eq, and, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { slackMessageBuffer, slackWorkspaces } from '../database/schema';

export interface BufferedMessage {
  slackUserId: string;
  text: string;
  messageTs: string;
  threadTs: string | null;
}

export interface MessageGroup {
  batchId: string;
  organizationId: string;
  channelId: string;
  messages: BufferedMessage[];
}

/**
 * Service for managing Slack message buffer batches.
 * Can be used outside NestJS DI (e.g., in Inngest functions).
 */
export class SlackMessageBufferService {
  private db: ReturnType<typeof drizzle>;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL environment variable is required');
    }

    const pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000,
    });

    this.db = drizzle(pool);
  }

  /**
   * Get unprocessed message batches grouped by (organizationId, channelId, batchId).
   * Claims messages by setting batchId if not already set.
   */
  async getUnprocessedBatch(): Promise<MessageGroup[]> {
    // First, claim unprocessed messages by assigning a batchId
    const batchId = `batch_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    // Update unprocessed messages without a batchId to assign them to this batch
    await this.db
      .update(slackMessageBuffer)
      .set({ batchId })
      .where(
        and(
          eq(slackMessageBuffer.processed, false),
          sql`${slackMessageBuffer.batchId} IS NULL`,
        ),
      );

    // Now fetch the claimed messages with organizationId from workspace
    const messages = await this.db
      .select({
        batchId: slackMessageBuffer.batchId,
        organizationId: slackWorkspaces.organizationId,
        channelId: slackMessageBuffer.channelId,
        slackUserId: slackMessageBuffer.slackUserId,
        text: slackMessageBuffer.text,
        messageTs: slackMessageBuffer.messageTs,
        threadTs: slackMessageBuffer.threadTs,
      })
      .from(slackMessageBuffer)
      .innerJoin(
        slackWorkspaces,
        eq(slackMessageBuffer.workspaceId, slackWorkspaces.id),
      )
      .where(
        and(
          eq(slackMessageBuffer.processed, false),
          eq(slackMessageBuffer.batchId, batchId),
        ),
      );

    // Group by (organizationId, channelId, batchId)
    const groupsMap = new Map<string, MessageGroup>();

    for (const msg of messages) {
      if (!msg.batchId || !msg.organizationId) continue;

      const key = `${msg.batchId}:${msg.organizationId}:${msg.channelId}`;
      if (!groupsMap.has(key)) {
        groupsMap.set(key, {
          batchId: msg.batchId,
          organizationId: msg.organizationId,
          channelId: msg.channelId,
          messages: [],
        });
      }

      groupsMap.get(key)!.messages.push({
        slackUserId: msg.slackUserId,
        text: msg.text,
        messageTs: msg.messageTs,
        threadTs: msg.threadTs ?? null,
      });
    }

    return Array.from(groupsMap.values());
  }

  /**
   * Mark all messages in a batch as processed.
   */
  async markBatchProcessed(batchId: string): Promise<void> {
    await this.db
      .update(slackMessageBuffer)
      .set({ processed: true })
      .where(eq(slackMessageBuffer.batchId, batchId));
  }
}
