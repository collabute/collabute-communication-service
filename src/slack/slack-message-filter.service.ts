import { Injectable, Logger } from '@nestjs/common';
import { SlackChannelMonitorService } from './slack-channel-monitor.service';

/** Minimum message length to consider for AI evaluation */
const MIN_MESSAGE_LENGTH = 15;

interface FilterContext {
  organizationId: string;
  channelId: string;
  text: string;
  userId: string;
}

export interface FilterResult {
  pass: boolean;
  reason: string;
}

/**
 * 3-stage message filtering pipeline.
 * Stage 1: Channel filter (is channel monitored?)
 * Stage 2: Rules-based filter (keywords, length, mentions)
 * Stage 3 is handled by batch processing (SlackMessageBufferService)
 */
@Injectable()
export class SlackMessageFilterService {
  private readonly logger = new Logger(SlackMessageFilterService.name);

  constructor(
    private readonly monitorService: SlackChannelMonitorService,
  ) {}

  /**
   * Run stages 1 and 2 of the filter pipeline.
   * Returns whether the message should be buffered for batch AI evaluation.
   */
  async shouldBuffer(ctx: FilterContext): Promise<FilterResult> {
    // Stage 1: Channel filter (zero cost — in-memory cache)
    const isMonitored = await this.monitorService.isChannelMonitored(
      ctx.organizationId,
      ctx.channelId,
    );

    if (!isMonitored) {
      return { pass: false, reason: 'channel_not_monitored' };
    }

    // Stage 2: Rules-based filter (zero cost)
    return this.applyRules(ctx);
  }

  private async applyRules(ctx: FilterContext): Promise<FilterResult> {
    // Skip very short messages (greetings, "ok", "thanks", etc.)
    if (ctx.text.length < MIN_MESSAGE_LENGTH) {
      return { pass: false, reason: 'message_too_short' };
    }

    // Check keyword match if filter keywords are configured
    const keywords = await this.monitorService.getFilterKeywords(
      ctx.organizationId,
      ctx.channelId,
    );

    if (keywords && keywords.length > 0) {
      const lowerText = ctx.text.toLowerCase();
      const hasKeyword = keywords.some((kw) =>
        lowerText.includes(kw.toLowerCase()),
      );

      if (hasKeyword) {
        return { pass: true, reason: 'keyword_match' };
      }
    }

    // Check for @mentions (potential action items)
    if (ctx.text.includes('<@')) {
      return { pass: true, reason: 'mention_detected' };
    }

    // If no keywords configured, pass all qualifying messages
    if (!keywords || keywords.length === 0) {
      return { pass: true, reason: 'no_keyword_filter' };
    }

    return { pass: false, reason: 'no_keyword_match' };
  }
}
