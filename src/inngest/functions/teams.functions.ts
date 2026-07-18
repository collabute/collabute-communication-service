import { inngest } from '../inngest.client';
import { INNGEST_EVENTS } from '../inngest.types';
import { TeamsMessageBufferService } from '../../teams/teams-message-buffer.service';
import type { TickLogger } from '../../scheduled-jobs/tick-logger';

const bufferService = new TeamsMessageBufferService();

// Internal Teams endpoints include LLM-backed batch evaluation, so allow a
// generous default; the AbortController still prevents an indefinite hang.
const INTERNAL_TEAMS_TIMEOUT_MS = 30000;

async function postInternalTeamsEndpoint(
  path: string,
  organizationId: string,
  body: Record<string, unknown>,
  timeoutMs: number = INTERNAL_TEAMS_TIMEOUT_MS,
): Promise<Response> {
  const appUrl = process.env.APP_URL ?? 'http://localhost:3003';
  const internalKey = process.env.INTERNAL_SERVICE_KEY;
  return fetch(`${appUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-organization-id': organizationId,
      ...(internalKey && { 'x-internal-service-key': internalKey }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function fetchMemoryContext(organizationId: string, channelId: string): Promise<string> {
  const gatewayUrl = process.env.GATEWAY_URL ?? process.env.API_GATEWAY_URL;
  const internalKey = process.env.INTERNAL_SERVICE_KEY;
  if (!gatewayUrl || !internalKey) return '';

  try {
    const response = await fetch(`${gatewayUrl}/internal/context/memory`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-key': internalKey,
      },
      body: JSON.stringify({
        userId: '',
        organizationId,
        intentType: 'message_evaluation',
        channelId,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) return '';
    const data = (await response.json()) as { systemPromptAddendum?: string };
    return data.systemPromptAddendum ?? '';
  } catch {
    return '';
  }
}

/**
 * Batch-evaluate buffered Teams messages every 15 minutes
 * (offset from the Slack processor to spread AI load).
 * Formerly the Inngest `teams-message-buffer-processor` cron; now driven by
 * ScheduledJobsService.
 */
export async function runTeamsMessageBufferTick(logger: TickLogger): Promise<void> {
  const groups = await bufferService.getUnprocessedBatch();

  if (groups.length === 0) {
    logger.info('No Teams messages to process in buffer');
    return;
  }

  const batchId = groups[0].batchId;
  const totalMessages = groups.reduce((sum, group) => sum + group.messages.length, 0);
  logger.info(`Processing ${totalMessages} buffered Teams messages (batch: ${batchId})`);

  for (const group of groups) {
    const { organizationId, channelId, messages } = group;

    const memoryContext = await fetchMemoryContext(organizationId, channelId);

    try {
      const response = await postInternalTeamsEndpoint(
        '/internal/teams/evaluate-batch',
        organizationId,
        {
          channelId,
          memoryContext,
          messages: messages.map((message) => ({
            aadUserId: message.aadUserId,
            text: message.text,
            messageId: message.messageId,
            replyToId: message.replyToId,
          })),
        },
      );

      if (!response.ok) {
        logger.warn(`Teams batch evaluation failed for channel ${channelId}: ${response.status}`);
      } else {
        const result = (await response.json()) as { suggestionsCreated: number };
        logger.info(
          `Teams batch evaluation complete: ${result.suggestionsCreated} suggestions created`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error(`Teams batch evaluation error for channel ${channelId}: ${message}`);
    }
  }

  await bufferService.markBatchProcessed(batchId);
}

/**
 * Handle Teams proactive trigger events (e.g. emitted after meetings end).
 */
export const handleTeamsProactiveTrigger = inngest.createFunction(
  {
    id: 'teams-proactive-trigger',
    retries: 2,
  },
  { event: INNGEST_EVENTS.TEAMS_PROACTIVE_TRIGGER },
  async ({ event, logger }) => {
    const response = await postInternalTeamsEndpoint(
      '/internal/teams/proactive/trigger',
      event.data.organizationId,
      {
        userId: event.data.userId,
        proactiveType: event.data.proactiveType,
        meetingId: event.data.meetingId,
        taskId: event.data.taskId,
        contextId: event.data.contextId,
        recipientId: event.data.recipientId,
        recipientType: event.data.recipientType,
        severity: event.data.severity,
        evidenceSnippet: event.data.evidenceSnippet,
        dryRun: event.data.dryRun,
      },
    );

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Teams proactive trigger failed (${response.status}): ${text || 'unknown error'}`,
      );
    }

    const result = (await response.json()) as {
      success: boolean;
      createdSuggestionIds?: string[];
      reason?: string;
    };
    logger.info('Processed Teams proactive trigger', {
      proactiveType: event.data.proactiveType,
      organizationId: event.data.organizationId,
      created: result.createdSuggestionIds?.length ?? 0,
      reason: result.reason,
    });

    return result;
  },
);

/**
 * Scheduled scan for Teams owner nudge reminders. Formerly the Inngest
 * `teams-owner-nudge-scan` cron; now driven by ScheduledJobsService.
 */
export async function runTeamsOwnerNudgeScanTick(logger: TickLogger): Promise<void> {
  const response = await postInternalTeamsEndpoint(
    '/internal/teams/proactive/scan-owner-nudges',
    'system',
    {},
  );

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `Teams owner nudge scan failed (${response.status}): ${text || 'unknown error'}`,
    );
  }

  const result = (await response.json()) as { evaluated: number; created: number };
  logger.info('Teams owner nudge scan complete', result);
}

/**
 * Scheduled scan for Teams no-response follow-ups. Formerly the Inngest
 * `teams-no-response-followup-scan` cron; now driven by ScheduledJobsService.
 */
export async function runTeamsNoResponseFollowUpScanTick(logger: TickLogger): Promise<void> {
  const response = await postInternalTeamsEndpoint(
    '/internal/teams/proactive/scan-no-response',
    'system',
    {},
  );

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `Teams no-response scan failed (${response.status}): ${text || 'unknown error'}`,
    );
  }

  const result = (await response.json()) as {
    evaluated: number;
    created: number;
    replied: number;
  };
  logger.info('Teams no-response follow-up scan complete', result);
}

/**
 * Expire stale Teams suggestions. Formerly the Inngest
 * `teams-suggestion-cleanup` cron; now driven by ScheduledJobsService hourly.
 */
export async function runTeamsSuggestionCleanupTick(logger: TickLogger): Promise<void> {
  const { getDb, schema } = await import('../db');
  const { sql, eq } = await import('drizzle-orm');
  const db = getDb();

  const expired = await db
    .update(schema.teamsSuggestions)
    .set({ status: 'expired' })
    .where(
      sql`${schema.teamsSuggestions.expiresAt} < NOW() AND ${eq(schema.teamsSuggestions.status, 'pending')}`,
    )
    .returning({ id: schema.teamsSuggestions.id });

  logger.info(`Expired ${expired.length} stale Teams suggestions`);
}

export const teamsFunctions = [handleTeamsProactiveTrigger];
