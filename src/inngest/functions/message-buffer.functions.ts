import { inngest } from '../inngest.client';
import { SlackMessageBufferService } from '../../slack/slack-message-buffer.service';

// Singleton buffer service for use outside NestJS DI
const bufferService = new SlackMessageBufferService();

/**
 * Batch process buffered Slack messages every 15 minutes.
 * Groups messages by (org, channel), sends a single LLM call per group
 * to evaluate importance, and creates suggestions only for high-scoring messages.
 */
export const processMessageBuffer = inngest.createFunction(
  {
    id: 'slack-message-buffer-processor',
    retries: 2,
  },
  { cron: '*/15 * * * *' },
  async ({ logger }) => {
    // Use the shared buffer service for claiming (single code path)
    const groups = await bufferService.getUnprocessedBatch();

    if (groups.length === 0) {
      logger.info('No messages to process in buffer');
      return { processed: 0, batches: 0 };
    }

    const batchId = groups[0].batchId;
    const totalMessages = groups.reduce((sum, g) => sum + g.messages.length, 0);
    logger.info(`Processing ${totalMessages} buffered messages (batch: ${batchId})`);

    let totalProcessed = 0;

    for (const group of groups) {
      const { organizationId, channelId, messages } = group;

      logger.info(
        `Batch evaluating ${messages.length} messages for org=${organizationId}, channel=${channelId}`,
      );

      // Call the AI evaluation endpoint on this service
      const appUrl = process.env.APP_URL ?? 'http://localhost:3003';
      const internalKey = process.env.INTERNAL_SERVICE_KEY;

      try {
        const response = await fetch(
          `${appUrl}/internal/slack/evaluate-batch`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-organization-id': organizationId,
              ...(internalKey && { 'x-internal-service-key': internalKey }),
            },
            body: JSON.stringify({
              channelId,
              messages: messages.map((m) => ({
                slackUserId: m.slackUserId,
                text: m.text,
                messageTs: m.messageTs,
                threadTs: m.threadTs,
              })),
            }),
          },
        );

        if (!response.ok) {
          logger.warn(
            `Batch evaluation failed for channel ${channelId}: ${response.status}`,
          );
        } else {
          const result = (await response.json()) as {
            suggestionsCreated: number;
          };
          logger.info(
            `Batch evaluation complete: ${result.suggestionsCreated} suggestions created`,
          );
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unknown error';
        logger.error(`Batch evaluation error for channel ${channelId}: ${msg}`);
      }

      totalProcessed += messages.length;
    }

    // Mark batch as processed
    await bufferService.markBatchProcessed(batchId);

    logger.info(
      `Batch processing complete: ${totalProcessed} messages in ${groups.length} groups`,
    );

    return {
      processed: totalProcessed,
      batches: groups.length,
      batchId,
    };
  },
);

export const messageBufferFunctions = [processMessageBuffer];
