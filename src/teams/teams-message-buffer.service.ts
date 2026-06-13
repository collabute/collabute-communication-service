import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb, schema } from '../inngest/db';
import { createId } from '../database/schema/utils';

const { teamsMessageBuffer, teamsTenants } = schema;

interface BufferMessageInput {
  tenantRecordId: string;
  teamId?: string;
  channelId: string;
  replyToId?: string;
  messageId: string;
  aadUserId: string;
  text: string;
  metadata?: Record<string, unknown>;
}

export interface BufferedMessageGroup {
  tenantRecordId: string;
  teamId: string | null;
  channelId: string;
  organizationId: string;
  batchId: string;
  messages: Array<{
    id: string;
    aadUserId: string;
    text: string;
    messageId: string;
    replyToId: string | null;
  }>;
}

@Injectable()
export class TeamsMessageBufferService {
  private readonly logger = new Logger(TeamsMessageBufferService.name);

  async bufferMessage(input: BufferMessageInput): Promise<void> {
    const db = getDb();

    await db.insert(teamsMessageBuffer).values({
      tenantRecordId: input.tenantRecordId,
      teamId: input.teamId,
      channelId: input.channelId,
      replyToId: input.replyToId,
      messageId: input.messageId,
      aadUserId: input.aadUserId,
      text: input.text,
      metadata: input.metadata,
    });

    this.logger.debug(
      `Buffered message: tenant=${input.tenantRecordId}, channel=${input.channelId}`,
    );
  }

  async getUnprocessedBatch(): Promise<BufferedMessageGroup[]> {
    const db = getDb();
    const batchId = createId();

    const claimed = await db
      .update(teamsMessageBuffer)
      .set({ batchId })
      .where(
        and(eq(teamsMessageBuffer.processed, false), sql`${teamsMessageBuffer.batchId} IS NULL`),
      )
      .returning();

    if (claimed.length === 0) {
      return [];
    }

    this.logger.log(`Claimed ${claimed.length} Teams messages for batch ${batchId}`);

    const groups = new Map<string, typeof claimed>();
    for (const message of claimed) {
      const key = `${message.tenantRecordId}\u0000${message.channelId}`;
      const group = groups.get(key) ?? [];
      group.push(message);
      groups.set(key, group);
    }

    const tenantRecordIds = [...new Set(claimed.map((message) => message.tenantRecordId))];
    const tenants = await db
      .select({
        id: teamsTenants.id,
        organizationId: teamsTenants.organizationId,
      })
      .from(teamsTenants)
      .where(inArray(teamsTenants.id, tenantRecordIds));

    const organizationByTenantId = new Map(
      tenants.map((tenant) => [tenant.id, tenant.organizationId]),
    );

    const result: BufferedMessageGroup[] = [];
    for (const [key, messages] of groups) {
      const [tenantRecordId, channelId] = key.split('\u0000');
      const organizationId = organizationByTenantId.get(tenantRecordId);
      if (!organizationId) continue;

      result.push({
        tenantRecordId,
        teamId: messages[0]?.teamId ?? null,
        channelId,
        organizationId,
        batchId,
        messages: messages.map((message) => ({
          id: message.id,
          aadUserId: message.aadUserId,
          text: message.text,
          messageId: message.messageId,
          replyToId: message.replyToId,
        })),
      });
    }

    return result;
  }

  async markBatchProcessed(batchId: string): Promise<void> {
    const db = getDb();

    await db
      .update(teamsMessageBuffer)
      .set({ processed: true })
      .where(eq(teamsMessageBuffer.batchId, batchId));

    this.logger.debug(`Teams batch ${batchId} marked as processed`);
  }
}
