import { Injectable, Logger } from '@nestjs/common';
import { InternalServiceClient } from '../common/clients/internal-service-client';

interface FeedbackSyncResult {
  success: boolean;
  syncedCount: number;
  errors: string[];
}

interface SlackMessageAsFeedback {
  sourceType: 'slack';
  sourceId: string;
  sourceUrl?: string;
  title: string;
  content: string;
  submittedByEmail?: string;
  submittedByName?: string;
  submittedAt: Date;
  externalMetadata: {
    channelId: string;
    channelName?: string;
    threadTs?: string;
    reactions?: Array<{ name: string; count: number }>;
  };
}

/**
 * Service to sync feedback from Slack conversations
 * Identifies product feedback in Slack and sends it to the Gateway for processing
 */
@Injectable()
export class FeedbackSyncService {
  private readonly logger = new Logger(FeedbackSyncService.name);

  constructor(private readonly internalClient: InternalServiceClient) {}

  /**
   * Sync a Slack message as feedback
   * Called when a message is identified as product feedback
   */
  async syncSlackMessageAsFeedback(
    message: SlackMessageAsFeedback,
    organizationId: string,
  ): Promise<{ feedbackId: string } | null> {
    try {
      const gatewayUrl = process.env.API_GATEWAY_URL || 'http://localhost:8080';
      const response = await this.internalClient.call<{ id: string }>(
        gatewayUrl,
        '/api/feedback/sync',
        {
          userId: '', // Not needed for feedback sync
          organizationId,
        },
        {
          method: 'POST',
          body: {
            ...message,
            organizationId,
          },
        },
      );

      this.logger.log(`Synced Slack message as feedback: ${response.id}`);
      return { feedbackId: response.id };
    } catch (error) {
      this.logger.error('Failed to sync Slack message as feedback', error);
      return null;
    }
  }

  /**
   * Batch sync multiple Slack messages
   */
  async batchSyncSlackMessages(
    messages: SlackMessageAsFeedback[],
    organizationId: string,
  ): Promise<FeedbackSyncResult> {
    const results: string[] = [];
    const errors: string[] = [];

    for (const message of messages) {
      try {
        const result = await this.syncSlackMessageAsFeedback(
          message,
          organizationId,
        );
        if (result) {
          results.push(result.feedbackId);
        }
      } catch (error) {
        errors.push(`Failed to sync ${message.sourceId}: ${error}`);
      }
    }

    return {
      success: errors.length === 0,
      syncedCount: results.length,
      errors,
    };
  }

  /**
   * Check if a Slack message should be synced as feedback
   * Uses heuristics to identify product feedback messages
   */
  shouldSyncAsFeedback(
    text: string,
    reactions: Array<{ name: string; count: number }>,
    channelType: 'im' | 'channel' | 'group',
  ): boolean {
    // Check for feedback-related reactions
    const feedbackReactions = [
      'eyes',
      'memo',
      'bulb',
      'thinking_face',
      'bug',
      'sparkles',
    ];
    const hasFeedbackReaction = reactions.some(
      (r) => feedbackReactions.includes(r.name) && r.count > 0,
    );

    if (hasFeedbackReaction) {
      return true;
    }

    // Check for feedback keywords
    const feedbackKeywords = [
      'feedback',
      'suggestion',
      'feature request',
      'bug report',
      'would be nice',
      'could we',
      'we need',
      'pain point',
      'frustrating',
      'annoying',
      'broken',
      'doesnt work',
      "doesn't work",
      'improvement',
      'idea',
    ];

    const lowerText = text.toLowerCase();
    const hasKeyword = feedbackKeywords.some((keyword) =>
      lowerText.includes(keyword),
    );

    // DMs are more likely to be feedback
    if (channelType === 'im' && hasKeyword) {
      return true;
    }

    // In channels, require stronger signals
    if (channelType === 'channel') {
      // Check for multiple keywords or longer messages with keywords
      const keywordCount = feedbackKeywords.filter((k) =>
        lowerText.includes(k),
      ).length;
      if (keywordCount >= 2 || (hasKeyword && text.length > 200)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Extract a title from feedback content
   */
  extractTitle(content: string): string {
    // Use the first line or first sentence as title
    const firstLine = content.split('\n')[0] || '';
    const firstSentence = firstLine.split(/[.!?]/)[0] || '';

    if (firstSentence.length > 10 && firstSentence.length < 100) {
      return firstSentence.trim();
    }

    // Truncate if too long
    if (content.length > 100) {
      return content.substring(0, 97) + '...';
    }

    return content.trim() || 'Slack Feedback';
  }

  /**
   * Trigger feedback processing after sync
   */
  async triggerFeedbackProcessing(
    feedbackIds: string[],
    organizationId: string,
  ): Promise<void> {
    if (feedbackIds.length === 0) {
      return;
    }

    try {
      // Send to Inngest for async processing
      const gatewayUrl = process.env.API_GATEWAY_URL || 'http://localhost:8080';
      await this.internalClient.call(
        gatewayUrl,
        '/api/inngest/send',
        {
          userId: '', // Not needed for internal event
          organizationId,
        },
        {
          method: 'POST',
          body: {
            name: 'feedback/batch-process',
            data: {
              feedbackIds,
              organizationId,
            },
          },
        },
      );

      this.logger.log(
        `Triggered processing for ${feedbackIds.length} feedback items`,
      );
    } catch (error) {
      this.logger.error('Failed to trigger feedback processing', error);
    }
  }
}
