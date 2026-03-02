import { inngest } from '../inngest.client';
import { INNGEST_EVENTS } from '../inngest.types';
import { getDb, schema } from '../db';
import { eq, sql } from 'drizzle-orm';
import {
  evaluateRulesStandalone,
  validateContextStandalone,
  processRuleStandalone,
  getRuleByIdStandalone,
} from './suggestion-processor';
import type {
  TriggerContext,
  SuggestionTrigger,
  ContextType,
} from '../../slack/suggestions/suggestion.types';

const { slackSuggestions, suggestionFailures } = schema;

/**
 * Store a failure in the dead letter table for later investigation
 */
async function recordFailure(
  eventName: string,
  eventData: Record<string, unknown>,
  error: Error,
  retryCount: number,
): Promise<void> {
  try {
    const db = getDb();
    await db.insert(suggestionFailures).values({
      eventName,
      eventData,
      errorMessage: error.message,
      errorStack: error.stack,
      retryCount,
    });
  } catch (insertError) {
    // Log but don't throw - we don't want failure recording to cause more failures
    console.error('Failed to record suggestion failure:', insertError);
  }
}

async function postInternalSlackEndpoint(
  path: string,
  organizationId: string,
  body: Record<string, unknown>,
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
  });
}

/**
 * Process suggestion generation request
 * Called when a trigger fires (meeting.ended, task.created, etc.)
 *
 * This function performs full async processing using standalone DB access.
 * Rules are evaluated, recipients resolved, and suggestions created - all
 * without requiring NestJS DI context.
 */
export const handleSuggestionGenerate = inngest.createFunction(
  {
    id: 'suggestion-generate',
    retries: 3,
    onFailure: async ({ error, event }) => {
      await recordFailure(
        event.name,
        event.data as Record<string, unknown>,
        error,
        3, // Max retries reached
      );
    },
  },
  { event: INNGEST_EVENTS.SUGGESTION_GENERATE },
  async ({ event, logger, step }) => {
    const {
      trigger,
      organizationId,
      userId,
      contextType,
      contextId,
      metadata,
    } = event.data;

    logger.info('Processing suggestion generation', {
      trigger,
      organizationId,
      contextType,
      contextId,
    });

    // Build trigger context from event data
    const context: TriggerContext = {
      trigger: trigger as SuggestionTrigger,
      organizationId,
      userId,
      contextType: contextType as ContextType,
      contextId,
      metadata: metadata ?? {},
    };

    // Step 1: Validate context
    const validation = await step.run('validate-context', () => {
      return validateContextStandalone(context);
    });

    if (!validation.valid) {
      logger.warn('Invalid context for suggestion generation', {
        errors: validation.errors,
      });
      return {
        processed: false,
        reason: 'invalid-context',
        errors: validation.errors,
      };
    }

    // Step 2: Evaluate rules to find matches (pure function, no step needed)
    // Note: Rules contain functions that cannot be JSON-serialized by Inngest steps
    const matchingRules = evaluateRulesStandalone(context);
    const matchingRuleIds = matchingRules.map((r) => r.id);

    if (matchingRuleIds.length === 0) {
      logger.debug('No matching rules for trigger');
      return { processed: true, suggestions: 0, rules: 0 };
    }

    logger.info(`Found ${matchingRuleIds.length} matching rules`, {
      ruleIds: matchingRuleIds,
    });

    // Step 3: Process each rule (with individual step for durability)
    // We pass rule IDs and look up the full rule inside each step
    const results: Array<{
      ruleId: string;
      success: boolean;
      suggestionId?: string;
      error?: string;
    }> = [];

    for (const ruleId of matchingRuleIds) {
      const result = await step.run(`process-rule-${ruleId}`, async () => {
        const rule = getRuleByIdStandalone(ruleId);
        if (!rule) {
          return { ruleId, success: false, error: `Rule ${ruleId} not found` };
        }
        return processRuleStandalone(rule, context);
      });

      results.push({
        ruleId: result.ruleId,
        success: result.success,
        suggestionId: result.suggestion?.id,
        error: result.error,
      });

      // Step 4: Emit created event for each successful suggestion
      if (result.success && result.suggestion) {
        await step.run(`emit-created-${result.suggestion.id}`, async () => {
          await inngest.send({
            name: INNGEST_EVENTS.SUGGESTION_CREATED,
            data: {
              suggestionId: result.suggestion!.id,
              organizationId: result.suggestion!.organizationId,
              userId: result.suggestion!.userId,
              contextType: result.suggestion!.contextType,
              contextId: result.suggestion!.contextId,
              preview: result.suggestion!.message.slice(0, 100),
            },
          });
        });
      }
    }

    const successCount = results.filter(
      (r) => r.success && r.suggestionId,
    ).length;
    const failureCount = results.filter((r) => !r.success).length;

    logger.info('Suggestion generation complete', {
      totalRules: matchingRuleIds.length,
      suggestions: successCount,
      failures: failureCount,
    });

    return {
      processed: true,
      rules: matchingRuleIds.length,
      suggestions: successCount,
      failures: failureCount,
      details: results,
    };
  },
);

/**
 * Handle suggestion created event
 * Emits cross-service notification for WebSocket push
 */
export const handleSuggestionCreated = inngest.createFunction(
  {
    id: 'suggestion-created',
    retries: 2,
    onFailure: async ({ error, event }) => {
      await recordFailure(
        event.name,
        event.data as Record<string, unknown>,
        error,
        2,
      );
    },
  },
  { event: INNGEST_EVENTS.SUGGESTION_CREATED },
  async ({ event, logger, step }) => {
    const {
      suggestionId,
      organizationId,
      userId,
      contextType,
      contextId,
      preview,
    } = event.data;

    logger.info('Suggestion created', {
      suggestionId,
      organizationId,
      userId,
      contextType,
      contextId,
    });

    // Step 1: Emit cross-service notification event for WebSocket push
    // Meeting service will listen and push to connected clients
    await step.run('emit-notification', async () => {
      await inngest.send({
        name: 'notification/suggestion.ready',
        data: {
          userId,
          organizationId,
          suggestion: {
            id: suggestionId,
            contextType,
            contextId,
            preview,
          },
        },
      });
    });

    return { processed: true, suggestionId };
  },
);

/**
 * Handle suggestion sent event
 * Track analytics and cleanup
 */
export const handleSuggestionSent = inngest.createFunction(
  {
    id: 'suggestion-sent',
    retries: 1,
    onFailure: async ({ error, event }) => {
      await recordFailure(
        event.name,
        event.data as Record<string, unknown>,
        error,
        1,
      );
    },
  },
  { event: INNGEST_EVENTS.SUGGESTION_SENT },
  async ({ event, logger, step }) => {
    const { suggestionId, recipientId, messageTs } = event.data;

    logger.info('Suggestion sent successfully', {
      suggestionId,
      recipientId,
      messageTs,
    });

    // Step 1: Update analytics (future implementation)
    await step.run('track-analytics', async () => {
      // Record successful send for analytics
      // Can be extended to track engagement metrics
      logger.debug('Analytics tracked for suggestion', { suggestionId });
    });

    return { processed: true, suggestionId };
  },
);

/**
 * Handle suggestion skipped event
 * Track for improving future suggestions
 */
export const handleSuggestionSkipped = inngest.createFunction(
  {
    id: 'suggestion-skipped',
    retries: 1,
    onFailure: async ({ error, event }) => {
      await recordFailure(
        event.name,
        event.data as Record<string, unknown>,
        error,
        1,
      );
    },
  },
  { event: INNGEST_EVENTS.SUGGESTION_SKIPPED },
  async ({ event, logger, step }) => {
    const { suggestionId, organizationId, userId } = event.data;

    logger.info('Suggestion skipped', {
      suggestionId,
      organizationId,
      userId,
    });

    // Step 1: Fetch suggestion details for learning
    const suggestionDetails = await step.run('fetch-suggestion', async () => {
      const db = getDb();
      const suggestion = await db.query.slackSuggestions.findFirst({
        where: eq(slackSuggestions.id, suggestionId),
      });
      return suggestion
        ? {
            trigger: suggestion.trigger,
            contextType: suggestion.contextType,
            relevanceScore: suggestion.relevanceScore,
          }
        : null;
    });

    // Step 2: Track skip patterns (future ML improvement)
    if (suggestionDetails) {
      await step.run('track-skip-pattern', async () => {
        logger.debug('Skip pattern recorded', {
          suggestionId,
          trigger: suggestionDetails.trigger,
          contextType: suggestionDetails.contextType,
          relevanceScore: suggestionDetails.relevanceScore,
        });
        // Future: Update user preference model
        // Future: Adjust relevance scoring based on skips
      });
    }

    return { processed: true, suggestionId };
  },
);

/**
 * Handle proactive trigger events and delegate to SlackProactiveService via internal API.
 */
export const handleSlackProactiveTrigger = inngest.createFunction(
  {
    id: 'slack-proactive-trigger',
    retries: 2,
  },
  { event: INNGEST_EVENTS.SLACK_PROACTIVE_TRIGGER },
  async ({ event, logger }) => {
    const response = await postInternalSlackEndpoint(
      '/internal/slack/proactive/trigger',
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
        `Proactive trigger failed (${response.status}): ${text || 'unknown error'}`,
      );
    }

    const result = (await response.json()) as {
      success: boolean;
      createdSuggestionIds?: string[];
      reason?: string;
    };
    logger.info('Processed proactive trigger', {
      proactiveType: event.data.proactiveType,
      organizationId: event.data.organizationId,
      created: result.createdSuggestionIds?.length ?? 0,
      reason: result.reason,
    });

    return result;
  },
);

/**
 * Scheduled scan for owner nudge reminders.
 */
export const runOwnerNudgeScan = inngest.createFunction(
  { id: 'slack-owner-nudge-scan', retries: 1 },
  { cron: '0 * * * *' },
  async ({ logger }) => {
    const response = await postInternalSlackEndpoint(
      '/internal/slack/proactive/scan-owner-nudges',
      'system',
      {},
    );

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Owner nudge scan failed (${response.status}): ${text || 'unknown error'}`,
      );
    }

    const result = (await response.json()) as {
      evaluated: number;
      created: number;
    };
    logger.info('Owner nudge scan complete', result);
    return result;
  },
);

/**
 * Scheduled scan for no-response follow-ups.
 */
export const runNoResponseFollowUpScan = inngest.createFunction(
  { id: 'slack-no-response-followup-scan', retries: 1 },
  { cron: '15 * * * *' },
  async ({ logger }) => {
    const response = await postInternalSlackEndpoint(
      '/internal/slack/proactive/scan-no-response',
      'system',
      {},
    );

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `No-response scan failed (${response.status}): ${text || 'unknown error'}`,
      );
    }

    const result = (await response.json()) as {
      evaluated: number;
      created: number;
      replied: number;
    };
    logger.info('No-response follow-up scan complete', result);
    return result;
  },
);

/**
 * Cleanup expired suggestions (run on schedule)
 */
export const cleanupExpiredSuggestions = inngest.createFunction(
  {
    id: 'suggestion-cleanup',
    retries: 2,
    onFailure: async ({ error }) => {
      await recordFailure(
        'cron/suggestion-cleanup',
        { timestamp: new Date().toISOString() },
        error,
        2,
      );
    },
  },
  { cron: '0 * * * *' }, // Run every hour
  async ({ logger, step }) => {
    logger.info('Running expired suggestions cleanup');

    // Step 1: Mark expired suggestions
    const expiredCount = await step.run('mark-expired', async () => {
      const db = getDb();
      const result = await db
        .update(slackSuggestions)
        .set({ status: 'expired' })
        .where(
          sql`${slackSuggestions.status} = 'pending' AND ${slackSuggestions.expiresAt} < NOW()`,
        )
        .returning({ id: slackSuggestions.id });

      return result.length;
    });

    logger.info('Expired suggestions cleanup complete', { expiredCount });

    return { processed: true, expiredCount };
  },
);

/**
 * Cleanup old failure records (run daily)
 */
export const cleanupOldFailures = inngest.createFunction(
  {
    id: 'failure-cleanup',
    retries: 1,
  },
  { cron: '0 3 * * *' }, // Run at 3 AM daily
  async ({ logger, step }) => {
    logger.info('Running old failures cleanup');

    // Delete resolved failures older than 30 days
    const deletedCount = await step.run('delete-old-failures', async () => {
      const db = getDb();
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      const result = await db
        .delete(suggestionFailures)
        .where(
          sql`${suggestionFailures.resolvedAt} IS NOT NULL AND ${suggestionFailures.resolvedAt} < ${thirtyDaysAgo}`,
        )
        .returning({ id: suggestionFailures.id });

      return result.length;
    });

    logger.info('Old failures cleanup complete', { deletedCount });

    return { processed: true, deletedCount };
  },
);

// Export all functions for registration
export const suggestionFunctions = [
  handleSuggestionGenerate,
  handleSuggestionCreated,
  handleSuggestionSent,
  handleSuggestionSkipped,
  handleSlackProactiveTrigger,
  runOwnerNudgeScan,
  runNoResponseFollowUpScan,
  cleanupExpiredSuggestions,
  cleanupOldFailures,
];
