import { Injectable } from '@nestjs/common';
import { TeamsChannelMonitorService } from './teams-channel-monitor.service';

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
 * 3-stage message filtering pipeline (Teams).
 * Stage 1: Channel filter (is channel monitored?)
 * Stage 2: Rules-based filter (keywords, length, mentions)
 * Stage 3 is handled by batch processing (TeamsMessageBufferService)
 */
@Injectable()
export class TeamsMessageFilterService {
  constructor(private readonly monitorService: TeamsChannelMonitorService) {}

  async shouldBuffer(ctx: FilterContext): Promise<FilterResult> {
    const isMonitored = await this.monitorService.isChannelMonitored(
      ctx.organizationId,
      ctx.channelId,
    );

    if (!isMonitored) {
      return { pass: false, reason: 'channel_not_monitored' };
    }

    return this.applyRules(ctx);
  }

  private async applyRules(ctx: FilterContext): Promise<FilterResult> {
    if (ctx.text.length < MIN_MESSAGE_LENGTH) {
      return { pass: false, reason: 'message_too_short' };
    }

    const keywords = await this.monitorService.getFilterKeywords(
      ctx.organizationId,
      ctx.channelId,
    );

    if (keywords && keywords.length > 0) {
      const lowerText = ctx.text.toLowerCase();
      const hasKeyword = keywords.some((kw) => lowerText.includes(kw.toLowerCase()));

      if (hasKeyword) {
        return { pass: true, reason: 'keyword_match' };
      }
    }

    // Teams renders mentions as <at>Name</at> in message HTML
    if (/<at[\s>]/i.test(ctx.text) || ctx.text.includes('@')) {
      return { pass: true, reason: 'mention_detected' };
    }

    if (!keywords || keywords.length === 0) {
      return { pass: true, reason: 'no_keyword_filter' };
    }

    return { pass: false, reason: 'no_keyword_match' };
  }
}
