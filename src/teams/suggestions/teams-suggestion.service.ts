import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import { AiService, AI_GATEWAY_CHAT_MODEL } from '../../ai';
import { DrizzleService, teamsProactiveFollowups, teamsSuggestions } from '../../database';
import { TeamsApiService } from '../teams-api.service';
import { escapeTeamsText } from '../teams-markdown.util';
import type {
  ListSuggestionsQueryInput,
  SuggestionStatus,
  TeamsSuggestionDto,
} from '../teams.types';

const SUGGESTION_TTL_HOURS = 48;
const EVALUATION_MODEL = AI_GATEWAY_CHAT_MODEL;

interface BatchMessage {
  aadUserId: string;
  text: string;
  messageId: string;
  replyToId?: string | null;
}

interface CreateSuggestionInput {
  organizationId: string;
  userId: string;
  trigger: string;
  contextType: string;
  contextId: string;
  suggestionType: string;
  recipientId: string;
  recipientName: string;
  recipientType: 'user' | 'channel';
  message: string;
  relevanceScore?: number;
  aiReasoning?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class TeamsSuggestionService {
  private readonly logger = new Logger(TeamsSuggestionService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly aiService: AiService,
    private readonly teamsApi: TeamsApiService,
  ) {}

  async list(
    organizationId: string,
    userId: string,
    query: ListSuggestionsQueryInput,
  ): Promise<TeamsSuggestionDto[]> {
    const conditions = [
      eq(teamsSuggestions.organizationId, organizationId),
      eq(teamsSuggestions.userId, userId),
    ];
    if (query.status) {
      conditions.push(eq(teamsSuggestions.status, query.status));
    }

    const rows = await this.drizzle.db
      .select()
      .from(teamsSuggestions)
      .where(and(...conditions))
      .orderBy(desc(teamsSuggestions.createdAt))
      .limit(query.limit);

    return rows.map((row) => this.toDto(row));
  }

  async create(input: CreateSuggestionInput): Promise<TeamsSuggestionDto> {
    const expiresAt = new Date(Date.now() + SUGGESTION_TTL_HOURS * 60 * 60 * 1000);
    const [created] = await this.drizzle.db
      .insert(teamsSuggestions)
      .values({
        organizationId: input.organizationId,
        userId: input.userId,
        trigger: input.trigger,
        contextType: input.contextType,
        contextId: input.contextId,
        suggestionType: input.suggestionType,
        recipientId: input.recipientId,
        recipientName: input.recipientName,
        recipientType: input.recipientType,
        message: input.message,
        relevanceScore: input.relevanceScore ?? 0.5,
        aiReasoning: input.aiReasoning,
        metadata: input.metadata ?? {},
        expiresAt,
      })
      .returning();

    return this.toDto(created);
  }

  /**
   * Send a pending suggestion to its recipient as an Adaptive Card.
   * Records a follow-up row for no-response detection.
   */
  async send(
    organizationId: string,
    userId: string,
    suggestionId: string,
    messageOverride?: string,
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    const [suggestion] = await this.drizzle.db
      .select()
      .from(teamsSuggestions)
      .where(
        and(
          eq(teamsSuggestions.id, suggestionId),
          eq(teamsSuggestions.organizationId, organizationId),
        ),
      )
      .limit(1);

    if (!suggestion) {
      return { success: false, error: 'Suggestion not found' };
    }
    if (suggestion.status !== 'pending') {
      return { success: false, error: `Suggestion is ${suggestion.status}` };
    }

    const message = messageOverride?.trim() || suggestion.message;
    const card = this.buildSuggestionCard(message, suggestion.trigger);

    try {
      let messageId: string | null = null;
      if (suggestion.recipientType === 'channel') {
        messageId = await this.teamsApi.sendChannelMessage(
          organizationId,
          suggestion.recipientId,
          message,
          { card },
        );
      } else {
        const result = await this.teamsApi.sendDirectMessage(
          organizationId,
          suggestion.recipientId,
          message,
          { card },
        );
        messageId = result?.messageId ?? null;
      }

      if (!messageId) {
        return { success: false, error: 'Teams send failed' };
      }

      await this.drizzle.db
        .update(teamsSuggestions)
        .set({ status: 'sent', actedAt: new Date() })
        .where(eq(teamsSuggestions.id, suggestionId));

      await this.drizzle.db
        .insert(teamsProactiveFollowups)
        .values({
          organizationId,
          originSuggestionId: suggestionId,
          originMessageId: messageId,
          originChannelId: suggestion.recipientId,
          recipientId: suggestion.recipientId,
          recipientType: suggestion.recipientType,
        })
        .onConflictDoNothing();

      this.logger.log(`Suggestion ${suggestionId} sent by ${userId} (message ${messageId})`);
      return { success: true, messageId };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Teams send failed';
      this.logger.error(`Failed sending suggestion ${suggestionId}: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }

  async updateStatus(
    organizationId: string,
    suggestionId: string,
    status: SuggestionStatus,
  ): Promise<boolean> {
    const updated = await this.drizzle.db
      .update(teamsSuggestions)
      .set({ status, actedAt: new Date() })
      .where(
        and(
          eq(teamsSuggestions.id, suggestionId),
          eq(teamsSuggestions.organizationId, organizationId),
        ),
      )
      .returning({ id: teamsSuggestions.id });

    return updated.length > 0;
  }

  async expireStale(): Promise<number> {
    const expired = await this.drizzle.db
      .update(teamsSuggestions)
      .set({ status: 'expired' })
      .where(
        and(eq(teamsSuggestions.status, 'pending'), lt(teamsSuggestions.expiresAt, new Date())),
      )
      .returning({ id: teamsSuggestions.id });

    return expired.length;
  }

  /**
   * Batch AI evaluation of buffered channel messages (15-minute Inngest cron).
   * Detects action items, blockers, and decisions worth surfacing.
   */
  async evaluateBatch(input: {
    organizationId: string;
    channelId: string;
    memoryContext?: string;
    messages: BatchMessage[];
  }): Promise<{ suggestionsCreated: number }> {
    if (!this.aiService.isAvailable() || input.messages.length === 0) {
      return { suggestionsCreated: 0 };
    }

    const transcript = input.messages
      .map((message) => `[${message.aadUserId}] ${message.text}`)
      .join('\n');

    const prompt = [
      'You analyze Microsoft Teams channel messages for a work assistant.',
      'Identify messages that contain action items, blockers, or decisions worth tracking.',
      'Respond with a JSON array (no markdown). Each item:',
      '{"kind":"action_item"|"blocker"|"decision","summary":"...","sourceUserId":"...","relevance":0..1}',
      'Return [] if nothing qualifies. Be conservative: only clear, actionable content.',
      input.memoryContext ? `\nOrganization context:\n${input.memoryContext}` : '',
      `\nMessages:\n${transcript}`,
    ].join('\n');

    let detections: Array<{
      kind: string;
      summary: string;
      sourceUserId?: string;
      relevance?: number;
    }> = [];

    try {
      const response = await this.aiService.generateText({
        model: EVALUATION_MODEL,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
        analytics: {
          properties: { feature: 'teams_batch_evaluation', channelId: input.channelId },
        },
      });
      const jsonStart = response.indexOf('[');
      const jsonEnd = response.lastIndexOf(']');
      if (jsonStart >= 0 && jsonEnd > jsonStart) {
        detections = JSON.parse(response.slice(jsonStart, jsonEnd + 1)) as typeof detections;
      }
    } catch (error) {
      this.logger.warn(
        `Batch evaluation AI call failed: ${error instanceof Error ? error.message : error}`,
      );
      return { suggestionsCreated: 0 };
    }

    let created = 0;
    for (const detection of detections) {
      if (!detection.summary || (detection.relevance ?? 0) < 0.5) continue;

      await this.create({
        organizationId: input.organizationId,
        userId: 'system',
        trigger:
          detection.kind === 'blocker'
            ? 'blocker.identified'
            : detection.kind === 'decision'
              ? 'decision.detected'
              : 'action_items.extracted',
        contextType: 'chat',
        contextId: input.channelId,
        suggestionType: 'channel',
        recipientId: input.channelId,
        recipientName: 'channel',
        recipientType: 'channel',
        message: escapeTeamsText(detection.summary),
        relevanceScore: detection.relevance ?? 0.5,
        aiReasoning: `Detected ${detection.kind} from monitored channel messages`,
        metadata: { sourceUserId: detection.sourceUserId, kind: detection.kind },
      });
      created += 1;
    }

    this.logger.log(
      `Batch evaluation for channel ${input.channelId}: ${created} suggestions created`,
    );
    return { suggestionsCreated: created };
  }

  buildSuggestionCard(message: string, trigger: string): Record<string, unknown> {
    return {
      type: 'AdaptiveCard',
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
      version: '1.5',
      body: [
        {
          type: 'TextBlock',
          text: message,
          wrap: true,
        },
        {
          type: 'TextBlock',
          text: `Shared via Collabute · ${trigger.replace(/[._]/g, ' ')}`,
          size: 'Small',
          isSubtle: true,
          wrap: true,
        },
      ],
    };
  }

  private toDto(row: typeof teamsSuggestions.$inferSelect): TeamsSuggestionDto {
    return {
      id: row.id,
      trigger: row.trigger,
      contextType: row.contextType,
      contextId: row.contextId,
      suggestionType: row.suggestionType,
      recipientId: row.recipientId,
      recipientName: row.recipientName,
      recipientType: row.recipientType,
      message: row.message,
      status: row.status,
      relevanceScore: row.relevanceScore,
      aiReasoning: row.aiReasoning,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    };
  }
}
