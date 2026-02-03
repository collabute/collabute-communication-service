import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createId } from '@paralleldrive/cuid2';
import { SlackApiService } from '../slack/slack-api.service';
import { ContextPublisherService } from './context-publisher.service';

export interface ExtractedDecision {
  title: string;
  description: string;
  decisionType: 'technical' | 'process' | 'resource' | 'strategic';
  confidence: number;
  madeByUserId?: string;
  agreedByUserIds?: string[];
  reasoning: string;
}

export interface DecisionExtractionResult {
  decisions: ExtractedDecision[];
  processingTime: number;
}

interface ThreadMessage {
  user?: string;
  text?: string;
  ts: string;
}

interface UserMapping {
  slackUserId: string;
  userId?: string;
  displayName?: string;
}

interface ExistingDecision {
  id: string;
  title: string;
  description: string;
  decisionType: string;
  sourceType: string;
  madeAt: string;
}

/**
 * Slack Decision Extractor Service
 *
 * Extracts decisions from Slack threads when users react with specific emojis.
 * Delegates AI extraction to Meeting Service and publishes to context graph.
 */
@Injectable()
export class SlackDecisionExtractorService {
  private readonly logger = new Logger(SlackDecisionExtractorService.name);
  private readonly gatewayUrl: string;
  private readonly internalServiceKey?: string;

  // Emojis that trigger decision extraction
  static readonly DECISION_EMOJIS = [
    'white_check_mark',
    'heavy_check_mark',
    'ballot_box_with_check',
    'decision',
    'agreed',
  ];

  constructor(
    private readonly slackApi: SlackApiService,
    private readonly contextPublisher: ContextPublisherService,
    private readonly configService: ConfigService,
  ) {
    this.gatewayUrl =
      this.configService.get<string>('API_GATEWAY_URL') ??
      'http://localhost:3000';
    this.internalServiceKey = this.configService.get<string>(
      'INTERNAL_SERVICE_KEY',
    );
  }

  /**
   * Check if an emoji triggers decision extraction
   */
  isDecisionEmoji(emoji: string): boolean {
    return SlackDecisionExtractorService.DECISION_EMOJIS.includes(emoji);
  }

  /**
   * Extract decisions from a Slack thread
   *
   * @param organizationId - Organization ID
   * @param channelId - Slack channel ID
   * @param threadTs - Thread timestamp
   * @param reactingUserId - User who added the reaction (for attribution)
   * @param userMapping - Optional mapping of Slack users to internal user IDs
   */
  async extractFromThread(
    organizationId: string,
    channelId: string,
    threadTs: string,
    userMapping?: UserMapping[],
  ): Promise<DecisionExtractionResult> {
    const startTime = Date.now();

    try {
      // 1. Fetch thread messages
      const messages = await this.getThreadMessages(
        organizationId,
        channelId,
        threadTs,
      );

      if (messages.length < 2) {
        this.logger.debug('Thread too short for decision extraction');
        return { decisions: [], processingTime: Date.now() - startTime };
      }

      // 2. Format messages for AI analysis
      const formattedThread = this.formatThreadForAnalysis(
        messages,
        userMapping,
      );

      // 3. Fetch existing decisions for deduplication
      const existingDecisions =
        await this.fetchExistingDecisions(organizationId);

      // 4. Extract decisions using AI
      const rawDecisions = await this.extractDecisionsWithAI(formattedThread);

      // 5. Filter out duplicates
      const decisions = rawDecisions.filter(
        (d) => !this.isDuplicateDecision(d, existingDecisions),
      );

      if (decisions.length < rawDecisions.length) {
        this.logger.debug(
          `Filtered ${rawDecisions.length - decisions.length} duplicate decisions`,
        );
      }

      // 6. Publish each decision to context graph
      for (const decision of decisions) {
        const decisionId = createId();

        await this.contextPublisher.publishDecisionExtracted({
          id: decisionId,
          organizationId,
          title: decision.title,
          description: decision.description,
          decisionType: decision.decisionType,
          confidence: decision.confidence,
          sourceType: 'slack',
          sourceId: `${channelId}:${threadTs}`,
          madeByUserId: decision.madeByUserId,
          agreedByUserIds: decision.agreedByUserIds,
          slackChannelId: channelId,
          slackThreadTs: threadTs,
          slackMessageTs: threadTs, // Thread root message timestamp
        });

        this.logger.log(
          `Extracted Slack decision "${decision.title}" with confidence ${decision.confidence}`,
        );
      }

      return {
        decisions,
        processingTime: Date.now() - startTime,
      };
    } catch (error) {
      this.logger.error('Slack decision extraction failed', error);
      return { decisions: [], processingTime: Date.now() - startTime };
    }
  }

  /**
   * Get thread messages from Slack
   */
  private async getThreadMessages(
    organizationId: string,
    channelId: string,
    threadTs: string,
  ): Promise<ThreadMessage[]> {
    const replies = await this.slackApi.getThreadReplies(
      organizationId,
      channelId,
      threadTs,
      50, // Max messages to fetch
    );

    return replies
      .filter((m) => m.text)
      .map((m) => ({
        user: m.userId,
        text: m.text,
        ts: m.ts,
      }));
  }

  /**
   * Format thread messages for AI analysis
   */
  private formatThreadForAnalysis(
    messages: ThreadMessage[],
    userMapping?: UserMapping[],
  ): string {
    return messages
      .map((m) => {
        const userName = this.resolveUserName(m.user, userMapping);
        return `[${userName}]: ${m.text}`;
      })
      .join('\n');
  }

  /**
   * Resolve Slack user ID to display name
   */
  private resolveUserName(
    slackUserId: string | undefined,
    mapping?: UserMapping[],
  ): string {
    if (!slackUserId) return 'Unknown';

    const user = mapping?.find((u) => u.slackUserId === slackUserId);
    return user?.displayName ?? slackUserId;
  }

  /**
   * Extract decisions using AI (delegates to Gateway/Meeting Service)
   */
  private async extractDecisionsWithAI(
    threadContent: string,
  ): Promise<ExtractedDecision[]> {
    if (threadContent.length < 50) {
      return [];
    }

    try {
      // Call internal API on Gateway for AI extraction
      const response = await fetch(
        `${this.gatewayUrl}/internal/context/extract-decisions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(this.internalServiceKey && {
              'x-internal-key': this.internalServiceKey,
            }),
          },
          body: JSON.stringify({
            content: threadContent,
            sourceType: 'slack',
          }),
        },
      );

      if (!response.ok) {
        this.logger.warn(`Decision extraction API returned ${response.status}`);
        return this.extractDecisionsLocally(threadContent);
      }

      const result = (await response.json()) as {
        decisions: ExtractedDecision[];
      };
      return result.decisions ?? [];
    } catch (error) {
      this.logger.warn(
        'Failed to call decision extraction API, using local fallback',
      );
      return this.extractDecisionsLocally(threadContent);
    }
  }

  /**
   * Local fallback: simple pattern-based decision extraction
   * Used when AI API is unavailable
   */
  private extractDecisionsLocally(threadContent: string): ExtractedDecision[] {
    const decisions: ExtractedDecision[] = [];

    // Look for explicit decision patterns
    const decisionPatterns = [
      /(?:let's|we'll|going to|decided to|agreed to|plan is to)\s+(.{10,100})/gi,
      /(?:final decision|conclusion|we're going with):\s*(.{10,100})/gi,
      /(?:agreed|confirmed|approved):\s*(.{10,100})/gi,
    ];

    for (const pattern of decisionPatterns) {
      let match;
      while ((match = pattern.exec(threadContent)) !== null) {
        const title = match[1].trim().slice(0, 50);
        const description = match[1].trim();

        // Avoid duplicates
        if (
          !decisions.some((d) => d.title.toLowerCase() === title.toLowerCase())
        ) {
          decisions.push({
            title,
            description,
            decisionType: 'process',
            confidence: 0.5, // Low confidence for pattern-based extraction
            reasoning: 'Extracted via pattern matching (AI unavailable)',
          });
        }
      }
    }

    return decisions.slice(0, 3); // Limit to 3 decisions
  }

  /**
   * Map Slack user ID to internal user ID
   */
  mapSlackUserToInternal(
    slackUserId: string | undefined,
    mapping?: UserMapping[],
  ): string | undefined {
    if (!slackUserId || !mapping) return undefined;
    return mapping.find((u) => u.slackUserId === slackUserId)?.userId;
  }

  /**
   * Fetch existing decisions for deduplication
   */
  private async fetchExistingDecisions(
    organizationId: string,
  ): Promise<ExistingDecision[]> {
    if (!this.internalServiceKey) {
      this.logger.debug('Service key not configured, skipping dedup check');
      return [];
    }

    try {
      const response = await fetch(
        `${this.gatewayUrl}/internal/context/existing-decisions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-key': this.internalServiceKey,
          },
          body: JSON.stringify({
            organizationId,
            timeWindowDays: 30,
            limit: 20,
          }),
        },
      );

      if (!response.ok) {
        this.logger.warn(
          `Failed to fetch existing decisions: ${response.status}`,
        );
        return [];
      }

      const data = (await response.json()) as { decisions: ExistingDecision[] };
      this.logger.debug(
        `Fetched ${data.decisions.length} existing decisions for deduplication`,
      );

      return data.decisions;
    } catch (error) {
      this.logger.warn(
        `Failed to fetch existing decisions: ${error instanceof Error ? error.message : 'Unknown'}`,
      );
      return [];
    }
  }

  /**
   * Check if a decision is likely a duplicate of existing decisions
   */
  private isDuplicateDecision(
    decision: ExtractedDecision,
    existingDecisions: ExistingDecision[],
  ): boolean {
    const newTitle = decision.title.toLowerCase().trim();

    for (const existing of existingDecisions) {
      const existingTitle = existing.title.toLowerCase().trim();

      // Exact title match
      if (newTitle === existingTitle) {
        return true;
      }

      // High similarity check (simple word overlap)
      const newWords = new Set(newTitle.split(/\s+/));
      const existingWords = new Set(existingTitle.split(/\s+/));
      const intersection = [...newWords].filter((w) => existingWords.has(w));
      const similarity =
        (2 * intersection.length) / (newWords.size + existingWords.size);

      if (similarity > 0.7) {
        this.logger.debug(
          `Skipping likely duplicate decision: "${decision.title}" similar to "${existing.title}"`,
        );
        return true;
      }
    }

    return false;
  }
}
