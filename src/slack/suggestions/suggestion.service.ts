import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { eq, and, desc, sql, inArray, or } from 'drizzle-orm';
import { getDb, schema } from '../../inngest/db';
import { inngest } from '../../inngest/inngest.client';
import { INNGEST_EVENTS } from '../../inngest/inngest.types';
import { SlackApiService } from '../slack-api.service';
import { SuggestionRulesService } from './suggestion-rules.service';
import { SuggestionAIService } from './suggestion-ai.service';
import { RecipientResolverService } from './recipient-resolver.service';
import type {
  TriggerContext,
  SlackSuggestion,
  SuggestionStatus,
  UpdateSuggestionInput,
  SuggestionQueryInput,
  SnoozeSuggestionInput,
  ContextType,
  SlackBlock,
  SuggestionRule,
} from './suggestion.types';

const { slackSuggestions } = schema;
const {
  slackMessageThreads,
  slackWorkspaces,
  slackProactiveFollowups,
} = schema;
const SUGGESTION_EXPIRY_HOURS = 24;

// Result type for partial failure handling
interface ProcessTriggerResult {
  suggestions: SlackSuggestion[];
  processed: number;
  failed: number;
  details: Array<{ ruleId: string; success: boolean; error?: string }>;
}

@Injectable()
export class SuggestionService {
  private readonly logger = new Logger(SuggestionService.name);

  constructor(
    private readonly rulesService: SuggestionRulesService,
    private readonly aiService: SuggestionAIService,
    private readonly recipientResolver: RecipientResolverService,
    private readonly slackApi: SlackApiService,
  ) {}

  /**
   * Process a trigger and generate suggestions
   * Called from Inngest function for async processing
   * Returns detailed results for partial failure handling
   */
  async processTrigger(context: TriggerContext): Promise<ProcessTriggerResult> {
    this.logger.log(
      `Processing trigger: ${context.trigger} for ${context.contextType}:${context.contextId}`,
    );

    const result: ProcessTriggerResult = {
      suggestions: [],
      processed: 0,
      failed: 0,
      details: [],
    };

    // Validate context
    const validation = this.rulesService.validateContext(context);
    if (!validation.valid) {
      this.logger.warn(`Invalid context: ${validation.errors.join(', ')}`);
      return result;
    }

    // Find matching rules (enriched with org context from memory)
    const matchingRules =
      await this.rulesService.evaluateRulesWithMemory(context);
    if (matchingRules.length === 0) {
      this.logger.debug('No matching rules for trigger');
      return result;
    }

    // Process each matching rule with partial failure handling
    for (const rule of matchingRules) {
      const ruleResult = await this.processRule(rule, context);
      result.details.push(ruleResult);

      if (ruleResult.success && ruleResult.suggestion) {
        result.suggestions.push(ruleResult.suggestion);
        result.processed++;
      } else if (!ruleResult.success) {
        result.failed++;
      }
    }

    this.logger.log(
      `Generated ${result.processed} suggestions, ${result.failed} failures`,
    );
    return result;
  }

  /**
   * Process a single rule with error handling
   * Returns success/failure info for partial failure tracking
   */
  private async processRule(
    rule: SuggestionRule,
    context: TriggerContext,
  ): Promise<{
    ruleId: string;
    success: boolean;
    error?: string;
    suggestion?: SlackSuggestion;
  }> {
    try {
      // Resolve recipients based on rule hint
      const recipients = await this.recipientResolver.resolveRecipients(
        rule.recipientHint,
        context,
      );

      if (recipients.length === 0) {
        this.logger.debug(`No recipients found for rule: ${rule.id}`);
        return { ruleId: rule.id, success: true }; // Not an error, just no match
      }

      // Refine suggestion with AI
      const refinement = await this.aiService.refineSuggestion({
        rule,
        context,
        recipients,
      });

      if (!refinement.shouldSuggest) {
        this.logger.debug(
          `AI decided not to suggest for rule: ${rule.id} (score: ${refinement.relevanceScore})`,
        );
        return { ruleId: rule.id, success: true }; // Not an error, AI declined
      }

      // Create suggestion for each recipient (or single for channel)
      const primaryRecipient = refinement.refinedRecipients[0];
      if (!primaryRecipient) {
        return { ruleId: rule.id, success: true }; // No recipient after refinement
      }

      const suggestion = await this.createSuggestion({
        organizationId: context.organizationId,
        userId: context.userId,
        trigger: context.trigger,
        contextType: context.contextType,
        contextId: context.contextId,
        suggestionType: rule.suggestionType === 'dm' ? 'dm' : 'channel',
        recipientId: primaryRecipient.slackId ?? primaryRecipient.id,
        recipientName: primaryRecipient.name,
        recipientType: primaryRecipient.type,
        message: refinement.message,
        messageBlocks: refinement.messageBlocks ?? null,
        relevanceScore: refinement.relevanceScore,
        aiReasoning: refinement.reasoning,
        metadata: context.metadata as Record<string, unknown>,
      });

      // Emit event for real-time notification (don't fail the rule if this fails)
      try {
        await inngest.send({
          name: INNGEST_EVENTS.SUGGESTION_CREATED,
          data: {
            suggestionId: suggestion.id,
            organizationId: suggestion.organizationId,
            userId: suggestion.userId,
            contextType: suggestion.contextType,
            contextId: suggestion.contextId,
            preview: suggestion.message.slice(0, 100),
          },
        });
      } catch (eventError) {
        this.logger.warn(
          `Failed to emit created event for suggestion ${suggestion.id}:`,
          eventError,
        );
        // Don't fail the rule - suggestion was created successfully
      }

      return { ruleId: rule.id, success: true, suggestion };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Error processing rule ${rule.id}: ${errorMessage}`,
        error,
      );
      return { ruleId: rule.id, success: false, error: errorMessage };
    }
  }

  /**
   * Create a new suggestion in the database
   */
  private async createSuggestion(data: {
    organizationId: string;
    userId: string;
    trigger: string;
    contextType: ContextType;
    contextId: string;
    suggestionType: 'dm' | 'channel';
    recipientId: string;
    recipientName: string;
    recipientType: 'user' | 'channel';
    message: string;
    messageBlocks: SlackBlock[] | null;
    relevanceScore: number;
    aiReasoning?: string;
    metadata: Record<string, unknown>;
  }): Promise<SlackSuggestion> {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + SUGGESTION_EXPIRY_HOURS);

    const db = getDb();
    const [suggestion] = await db
      .insert(slackSuggestions)
      .values({
        organizationId: data.organizationId,
        userId: data.userId,
        trigger: data.trigger,
        contextType: data.contextType,
        contextId: data.contextId,
        suggestionType: data.suggestionType,
        recipientId: data.recipientId,
        recipientName: data.recipientName,
        recipientType: data.recipientType,
        message: data.message,
        messageBlocks: data.messageBlocks,
        status: 'pending',
        relevanceScore: data.relevanceScore,
        aiReasoning: data.aiReasoning,
        metadata: data.metadata,
        expiresAt,
      })
      .returning();

    return this.mapToSuggestion(suggestion);
  }

  private async wakeDueSnoozedSuggestions(
    organizationId: string,
    userId: string,
  ): Promise<void> {
    const db = getDb();
    await db
      .update(slackSuggestions)
      .set({
        status: 'pending',
        actedAt: null,
      })
      .where(
        and(
          eq(slackSuggestions.organizationId, organizationId),
          eq(slackSuggestions.userId, userId),
          eq(slackSuggestions.status, 'snoozed'),
          sql`${slackSuggestions.actedAt} IS NOT NULL AND ${slackSuggestions.actedAt} <= NOW()`,
        ),
      );
  }

  /**
   * Get pending suggestions for a user
   */
  async getSuggestions(
    organizationId: string,
    userId: string,
    query: SuggestionQueryInput,
  ): Promise<{ suggestions: SlackSuggestion[]; total: number }> {
    await this.wakeDueSnoozedSuggestions(organizationId, userId);

    const db = getDb();
    const conditions = [
      eq(slackSuggestions.organizationId, organizationId),
      eq(slackSuggestions.userId, userId),
    ];

    if (query.status) {
      conditions.push(eq(slackSuggestions.status, query.status));
    } else {
      conditions.push(
        inArray(slackSuggestions.status, ['pending', 'edited'] as const),
      );
    }

    if (query.contextType) {
      conditions.push(eq(slackSuggestions.contextType, query.contextType));
    }

    if (query.contextId) {
      conditions.push(eq(slackSuggestions.contextId, query.contextId));
    }

    // Exclude expired
    conditions.push(sql`${slackSuggestions.expiresAt} > NOW()`);

    const [suggestions, countResult] = await Promise.all([
      db.query.slackSuggestions.findMany({
        where: and(...conditions),
        orderBy: [desc(slackSuggestions.createdAt)],
        limit: query.limit,
        offset: query.offset,
      }),
      db
        .select({ count: sql<number>`count(*)` })
        .from(slackSuggestions)
        .where(and(...conditions)),
    ]);

    return {
      suggestions: suggestions.map(this.mapToSuggestion),
      total: Number(countResult[0]?.count ?? 0),
    };
  }

  /**
   * Get suggestions for a specific context (e.g., meeting, task)
   */
  async getSuggestionsForContext(
    organizationId: string,
    userId: string,
    contextType: ContextType,
    contextId: string,
  ): Promise<SlackSuggestion[]> {
    await this.wakeDueSnoozedSuggestions(organizationId, userId);

    const db = getDb();
    const suggestions = await db.query.slackSuggestions.findMany({
      where: and(
        eq(slackSuggestions.organizationId, organizationId),
        eq(slackSuggestions.userId, userId),
        eq(slackSuggestions.contextType, contextType),
        eq(slackSuggestions.contextId, contextId),
        or(
          eq(slackSuggestions.status, 'pending'),
          eq(slackSuggestions.status, 'edited'),
        ),
        sql`${slackSuggestions.expiresAt} > NOW()`,
      ),
      orderBy: [desc(slackSuggestions.relevanceScore)],
    });

    return suggestions.map(this.mapToSuggestion);
  }

  /**
   * Get a single suggestion by ID
   */
  async getSuggestion(
    suggestionId: string,
    organizationId: string,
  ): Promise<SlackSuggestion> {
    const db = getDb();
    const suggestion = await db.query.slackSuggestions.findFirst({
      where: and(
        eq(slackSuggestions.id, suggestionId),
        eq(slackSuggestions.organizationId, organizationId),
      ),
    });

    if (!suggestion) {
      throw new NotFoundException(`Suggestion ${suggestionId} not found`);
    }

    return this.mapToSuggestion(suggestion);
  }

  /**
   * Send a suggestion (approve and deliver to Slack)
   */
  async sendSuggestion(
    suggestionId: string,
    organizationId: string,
  ): Promise<SlackSuggestion> {
    const suggestion = await this.getSuggestion(suggestionId, organizationId);

    if (suggestion.status !== 'pending' && suggestion.status !== 'edited') {
      throw new Error(
        `Suggestion is not pending or edited (status: ${suggestion.status})`,
      );
    }

    try {
      let messageTs: string;
      let originChannelId: string;

      // Convert SlackBlock[] to Record<string, unknown>[] for API compatibility
      const blocks = suggestion.messageBlocks?.map(
        (block) => block as Record<string, unknown>,
      );

      if (suggestion.recipientType === 'channel') {
        // Send to channel
        const result = await this.slackApi.sendMessage(
          organizationId,
          suggestion.recipientId,
          suggestion.message,
          blocks ? { blocks } : undefined,
        );
        messageTs = result ?? '';
        originChannelId = suggestion.recipientId;
      } else {
        // Send DM
        const result = await this.slackApi.sendDirectMessage(
          organizationId,
          suggestion.recipientId,
          suggestion.message,
          blocks ? { blocks } : undefined,
        );
        messageTs = result?.messageTs ?? '';
        originChannelId = result?.channelId ?? '';
      }

      if (!messageTs || !originChannelId) {
        throw new Error('Slack send completed without message metadata');
      }

      const now = new Date();
      const originMessageId = `${originChannelId}:${messageTs}`;
      const isNoResponseFollowUp =
        suggestion.proactiveType === 'no_response_follow_up';
      const metadata = {
        ...(suggestion.metadata ?? {}),
        originMessageId,
        originChannelId,
        originMessageTs: messageTs,
        hasReply: false,
        lastCheckedAt: now.toISOString(),
        followUpSentAt: isNoResponseFollowUp ? now.toISOString() : null,
      };
      const db = getDb();

      await db
        .update(slackSuggestions)
        .set({
          status: 'sent',
          actedAt: now,
          metadata,
        })
        .where(eq(slackSuggestions.id, suggestionId));

      const [workspace] = await db
        .select({ id: slackWorkspaces.id })
        .from(slackWorkspaces)
        .where(eq(slackWorkspaces.organizationId, suggestion.organizationId))
        .limit(1);

      if (workspace) {
        await db
          .insert(slackMessageThreads)
          .values({
            channelId: originChannelId,
            messageTs,
            threadTs: messageTs,
            workspaceId: workspace.id,
            meetingId:
              suggestion.contextType === 'meeting' ? suggestion.contextId : null,
          })
          .onConflictDoNothing();
      }

      if (suggestion.contextType === 'meeting') {
        await db
          .insert(slackProactiveFollowups)
          .values({
            organizationId: suggestion.organizationId,
            originSuggestionId: suggestion.id,
            originMessageId,
            originChannelId,
            originMessageTs: messageTs,
            recipientId: suggestion.recipientId,
            recipientType: suggestion.recipientType,
            hasReply: false,
            lastCheckedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              slackProactiveFollowups.organizationId,
              slackProactiveFollowups.originMessageId,
            ],
            set: {
              originSuggestionId: suggestion.id,
              originChannelId,
              originMessageTs: messageTs,
              recipientId: suggestion.recipientId,
              recipientType: suggestion.recipientType,
              hasReply: false,
              lastCheckedAt: now,
            },
          });
      }

      // Emit sent event
      await inngest.send({
        name: INNGEST_EVENTS.SUGGESTION_SENT,
        data: {
          suggestionId,
          recipientId: suggestion.recipientId,
          messageTs,
        },
      });

      return {
        ...suggestion,
        status: 'sent',
        actedAt: now,
        metadata,
        originMessageId,
        originChannelId,
        originMessageTs: messageTs,
        hasReply: false,
        lastCheckedAt: now.toISOString(),
      };
    } catch (error) {
      this.logger.error(`Failed to send suggestion ${suggestionId}:`, error);
      throw error;
    }
  }

  /**
   * Skip/dismiss a suggestion
   */
  async skipSuggestion(
    suggestionId: string,
    organizationId: string,
  ): Promise<SlackSuggestion> {
    const suggestion = await this.getSuggestion(suggestionId, organizationId);

    if (suggestion.status !== 'pending' && suggestion.status !== 'edited') {
      throw new Error(
        `Suggestion cannot be skipped (status: ${suggestion.status})`,
      );
    }

    await this.updateSuggestionStatus(suggestionId, 'skipped');

    // Emit skipped event
    await inngest.send({
      name: INNGEST_EVENTS.SUGGESTION_SKIPPED,
      data: {
        suggestionId,
        organizationId,
        userId: suggestion.userId,
      },
    });

    return {
      ...suggestion,
      status: 'skipped',
      actedAt: new Date(),
    };
  }

  /**
   * Snooze a suggestion until a future date/time.
   * Uses actedAt as wake-up timestamp for the snoozed state.
   */
  async snoozeSuggestion(
    suggestionId: string,
    organizationId: string,
    input: SnoozeSuggestionInput,
  ): Promise<SlackSuggestion> {
    const suggestion = await this.getSuggestion(suggestionId, organizationId);

    if (suggestion.status !== 'pending' && suggestion.status !== 'edited') {
      throw new Error(
        `Suggestion cannot be snoozed (status: ${suggestion.status})`,
      );
    }

    if (input.until.getTime() <= Date.now()) {
      throw new Error('Snooze time must be in the future');
    }

    // Keep suggestion visible once wake-up time is reached. Without extending
    // expiry, a long snooze can permanently hide the suggestion.
    const minExpiryAtWake = new Date(input.until.getTime() + 60 * 1000);
    const nextExpiresAt =
      suggestion.expiresAt.getTime() > minExpiryAtWake.getTime()
        ? suggestion.expiresAt
        : minExpiryAtWake;

    const db = getDb();
    const metadata = {
      ...(suggestion.metadata ?? {}),
      scheduledFor: input.until.toISOString(),
    };

    const [updated] = await db
      .update(slackSuggestions)
      .set({
        status: 'snoozed',
        actedAt: input.until,
        expiresAt: nextExpiresAt,
        metadata,
      })
      .where(eq(slackSuggestions.id, suggestionId))
      .returning();

    return this.mapToSuggestion(updated);
  }

  /**
   * Edit a suggestion before sending
   */
  async editSuggestion(
    suggestionId: string,
    organizationId: string,
    updates: UpdateSuggestionInput,
  ): Promise<SlackSuggestion> {
    const suggestion = await this.getSuggestion(suggestionId, organizationId);

    if (suggestion.status !== 'pending' && suggestion.status !== 'edited') {
      throw new Error(
        `Suggestion cannot be edited (status: ${suggestion.status})`,
      );
    }

    const db = getDb();
    const updateData: Record<string, unknown> = {
      status: 'edited',
    };

    if (updates.message !== undefined) {
      updateData.message = updates.message;
      // Clear blocks when message is manually edited
      updateData.messageBlocks = null;
    }

    if (updates.recipientId !== undefined) {
      updateData.recipientId = updates.recipientId;
    }

    if (updates.recipientName !== undefined) {
      updateData.recipientName = updates.recipientName;
    }

    if (updates.recipientType !== undefined) {
      updateData.recipientType = updates.recipientType;
    }

    const [updated] = await db
      .update(slackSuggestions)
      .set(updateData)
      .where(eq(slackSuggestions.id, suggestionId))
      .returning();

    return this.mapToSuggestion(updated);
  }

  /**
   * Update suggestion status
   */
  private async updateSuggestionStatus(
    suggestionId: string,
    status: SuggestionStatus,
  ): Promise<void> {
    const db = getDb();
    await db
      .update(slackSuggestions)
      .set({
        status,
        actedAt: new Date(),
      })
      .where(eq(slackSuggestions.id, suggestionId));
  }

  /**
   * Map database row to typed suggestion
   */
  private mapToSuggestion(
    row: typeof slackSuggestions.$inferSelect,
  ): SlackSuggestion {
    const metadata = (row.metadata ?? {}) as Record<string, unknown>;

    return {
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      trigger: row.trigger as SlackSuggestion['trigger'],
      contextType: row.contextType as SlackSuggestion['contextType'],
      contextId: row.contextId,
      suggestionType: row.suggestionType as SlackSuggestion['suggestionType'],
      recipientId: row.recipientId,
      recipientName: row.recipientName,
      recipientType: row.recipientType as 'user' | 'channel',
      message: row.message,
      messageBlocks: row.messageBlocks as SlackSuggestion['messageBlocks'],
      status: row.status as SlackSuggestion['status'],
      relevanceScore: row.relevanceScore,
      aiReasoning: row.aiReasoning ?? undefined,
      metadata,
      proactiveType:
        typeof metadata.proactiveType === 'string'
          ? (metadata.proactiveType as SlackSuggestion['proactiveType'])
          : undefined,
      priority:
        metadata.priority === 'low' ||
        metadata.priority === 'medium' ||
        metadata.priority === 'high'
          ? (metadata.priority as SlackSuggestion['priority'])
          : undefined,
      dedupeKey:
        typeof metadata.dedupeKey === 'string'
          ? metadata.dedupeKey
          : undefined,
      scheduledFor:
        typeof metadata.scheduledFor === 'string'
          ? metadata.scheduledFor
          : null,
      originMessageId:
        typeof metadata.originMessageId === 'string'
          ? metadata.originMessageId
          : null,
      originChannelId:
        typeof metadata.originChannelId === 'string'
          ? metadata.originChannelId
          : null,
      originMessageTs:
        typeof metadata.originMessageTs === 'string'
          ? metadata.originMessageTs
          : null,
      hasReply: typeof metadata.hasReply === 'boolean' ? metadata.hasReply : false,
      lastCheckedAt:
        typeof metadata.lastCheckedAt === 'string'
          ? metadata.lastCheckedAt
          : null,
      followUpSentAt:
        typeof metadata.followUpSentAt === 'string'
          ? metadata.followUpSentAt
          : null,
      createdAt: row.createdAt,
      actedAt: row.actedAt,
      expiresAt: row.expiresAt,
    };
  }

  /**
   * Trigger suggestion generation (entry point for external callers)
   */
  async triggerSuggestion(context: TriggerContext): Promise<void> {
    // Send to Inngest for async processing
    await inngest.send({
      name: INNGEST_EVENTS.SUGGESTION_GENERATE,
      data: {
        trigger: context.trigger,
        organizationId: context.organizationId,
        userId: context.userId,
        contextType: context.contextType,
        contextId: context.contextId,
        metadata: context.metadata as Record<string, unknown>,
      },
    });

    this.logger.debug(
      `Queued suggestion generation for ${context.trigger}:${context.contextId}`,
    );
  }
}
