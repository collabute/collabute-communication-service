import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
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

  async getUnprocessedBatch(): Promise<BufferedMessageGroup[]> {
    const db = getDb();
    const batchId = createId();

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

    this.logger.log(`Claimed ${claimed.length} messages for batch ${batchId}`);

    const groups = new Map<string, typeof claimed>();
    for (const message of claimed) {
      const key = `${message.workspaceId}:${message.channelId}`;
      const group = groups.get(key) ?? [];
      group.push(message);
      groups.set(key, group);
    }

    const workspaceIds = [...new Set(claimed.map((message) => message.workspaceId))];
    const workspaces = await db
      .select({
        id: slackWorkspaces.id,
        organizationId: slackWorkspaces.organizationId,
      })
      .from(slackWorkspaces)
      .where(inArray(slackWorkspaces.id, workspaceIds));

    const organizationByWorkspaceId = new Map(
      workspaces.map((workspace) => [workspace.id, workspace.organizationId]),
    );

    const result: BufferedMessageGroup[] = [];
    for (const [key, messages] of groups) {
      const [workspaceId, channelId] = key.split(':');
      const organizationId = organizationByWorkspaceId.get(workspaceId);
      if (!organizationId) continue;

      result.push({
        workspaceId,
        channelId,
        organizationId,
        batchId,
        messages: messages.map((message) => ({
          id: message.id,
          slackUserId: message.slackUserId,
          text: message.text,
          messageTs: message.messageTs,
          threadTs: message.threadTs,
        })),
      });
    }

    return result;
  }

  async markBatchProcessed(batchId: string): Promise<void> {
    const db = getDb();

    await db
      .update(slackMessageBuffer)
      .set({ processed: true })
      .where(eq(slackMessageBuffer.batchId, batchId));

    this.logger.debug(`Batch ${batchId} marked as processed`);
  }
}
