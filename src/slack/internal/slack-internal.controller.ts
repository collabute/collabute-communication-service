import {
  Controller,
  Get,
  Post,
  Query,
  Param,
  Body,
  Headers,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { InternalServiceGuard } from '../../common/guards';
import { SlackInternalService } from './slack-internal.service';
import { SlackProactiveService } from '../slack-proactive.service';
import {
  SlackDecisionExtractorService,
  type DecisionExtractionResult,
} from '../../context-graph/slack-decision-extractor.service';
import {
  InternalSlackProactiveTriggerSchema,
  type InternalSlackProactiveTriggerInput,
} from '../slack.types';
import { z } from 'zod';
import { Public } from '../../common';

interface ExtractDecisionsDto {
  organizationId: string;
  channelId: string;
  threadTs: string;
  reactingUserId: string;
}

interface ProactiveScanBody {
  organizationId?: string;
}

const BlockerTicketSuggestionSchema = z.object({
  userId: z.string().min(1),
  sessionId: z.string().min(1),
  ticketKey: z.string().min(1),
  ticketUrl: z.string().url(),
  ticketTitle: z.string().min(1),
  blockerTitle: z.string().min(1),
  meetingTitle: z.string().optional(),
});

/**
 * Internal API endpoints for Slack data access.
 * Used by Meeting Service AI tools.
 *
 * All endpoints require:
 * - x-internal-service-key header (service authentication)
 * - x-organization-id header (data scoping)
 */
@Controller('internal/slack')
@Public()
@UseGuards(InternalServiceGuard)
export class SlackInternalController {
  constructor(
    private readonly slackInternal: SlackInternalService,
    private readonly decisionExtractor: SlackDecisionExtractorService,
    private readonly proactiveService: SlackProactiveService,
  ) {}

  /**
   * GET /internal/slack/status
   * Check if Slack is connected for the organization
   */
  @Get('status')
  async getStatus(@Headers('x-organization-id') organizationId: string) {
    return this.slackInternal.getConnectionStatus(organizationId);
  }

  /**
   * GET /internal/slack/conversations
   * Get messages from a channel or DM
   */
  @Get('conversations')
  async getConversations(
    @Headers('x-organization-id') organizationId: string,
    @Query('channelId') channelId: string,
    @Query('limit') limitStr?: string,
  ) {
    if (!channelId) {
      throw new BadRequestException('channelId is required');
    }

    const limit = limitStr ? parseInt(limitStr, 10) : 20;
    if (isNaN(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('limit must be between 1 and 100');
    }

    return this.slackInternal.getConversations(organizationId, channelId, limit);
  }

  /**
   * GET /internal/slack/search
   * Search messages across workspace
   */
  @Get('search')
  async searchMessages(
    @Headers('x-organization-id') organizationId: string,
    @Query('query') query: string,
    @Query('channelId') channelId?: string,
    @Query('limit') limitStr?: string,
  ) {
    if (!query || query.trim().length === 0) {
      throw new BadRequestException('query is required');
    }

    const limit = limitStr ? parseInt(limitStr, 10) : 20;
    if (isNaN(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('limit must be between 1 and 100');
    }

    return this.slackInternal.searchMessages(organizationId, query.trim(), {
      channelId,
      limit,
    });
  }

  /**
   * GET /internal/slack/channels
   * List channels user has access to
   */
  @Get('channels')
  async listChannels(
    @Headers('x-organization-id') organizationId: string,
    @Query('includePrivate') includePrivateStr?: string,
  ) {
    const includePrivate = includePrivateStr !== 'false';
    return this.slackInternal.listChannels(organizationId, includePrivate);
  }

  /**
   * GET /internal/slack/channels/:channelId
   * Get channel details
   */
  @Get('channels/:channelId')
  async getChannelInfo(
    @Headers('x-organization-id') organizationId: string,
    @Param('channelId') channelId: string,
  ) {
    if (!channelId) {
      throw new BadRequestException('channelId is required');
    }

    return this.slackInternal.getChannelInfo(organizationId, channelId);
  }

  /**
   * GET /internal/slack/users
   * List workspace users
   */
  @Get('users')
  async listUsers(
    @Headers('x-organization-id') organizationId: string,
    @Query('limit') limitStr?: string,
  ) {
    const limit = limitStr ? parseInt(limitStr, 10) : 100;
    if (isNaN(limit) || limit < 1 || limit > 500) {
      throw new BadRequestException('limit must be between 1 and 500');
    }

    return this.slackInternal.listUsers(organizationId, limit);
  }

  /**
   * GET /internal/slack/users/:userId
   * Get user details
   */
  @Get('users/:userId')
  async getUserInfo(
    @Headers('x-organization-id') organizationId: string,
    @Param('userId') userId: string,
  ) {
    if (!userId) {
      throw new BadRequestException('userId is required');
    }

    return this.slackInternal.getUserInfo(organizationId, userId);
  }

  /**
   * GET /internal/slack/threads/:channelId/:threadTs
   * Get thread replies
   */
  @Get('threads/:channelId/:threadTs')
  async getThreadReplies(
    @Headers('x-organization-id') organizationId: string,
    @Param('channelId') channelId: string,
    @Param('threadTs') threadTs: string,
    @Query('limit') limitStr?: string,
  ) {
    if (!channelId || !threadTs) {
      throw new BadRequestException('channelId and threadTs are required');
    }

    const limit = limitStr ? parseInt(limitStr, 10) : 50;
    if (isNaN(limit) || limit < 1 || limit > 200) {
      throw new BadRequestException('limit must be between 1 and 200');
    }

    return this.slackInternal.getThreadReplies(organizationId, channelId, threadTs, limit);
  }

  /**
   * POST /internal/slack/messages
   * Send a message to a channel or DM
   */
  @Post('messages')
  async sendMessage(
    @Headers('x-organization-id') organizationId: string,
    @Body()
    body: {
      channelId: string;
      text: string;
      threadTs?: string;
    },
  ) {
    if (!body.channelId) {
      throw new BadRequestException('channelId is required');
    }

    if (!body.text || body.text.trim().length === 0) {
      throw new BadRequestException('text is required');
    }

    if (body.text.length > 4000) {
      throw new BadRequestException('text must be 4000 characters or less');
    }

    return this.slackInternal.sendMessage(
      organizationId,
      body.channelId,
      body.text.trim(),
      body.threadTs,
    );
  }

  /**
   * POST /internal/slack/dm
   * Resolve a Collabute userId to their Slack identity within the org and send a DM.
   * Returns { delivered: false, reason: 'no_identity' } (HTTP 200) when unmapped.
   */
  @Post('dm')
  async sendDirectMessage(
    @Headers('x-organization-id') organizationId: string,
    @Body()
    body: {
      userId: string;
      text: string;
      blocks?: Array<Record<string, unknown>>;
    },
  ) {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    if (!body.userId || typeof body.userId !== 'string') {
      throw new BadRequestException('userId is required');
    }

    if (!body.text || body.text.trim().length === 0) {
      throw new BadRequestException('text is required');
    }

    if (body.blocks !== undefined && !Array.isArray(body.blocks)) {
      throw new BadRequestException('blocks must be an array');
    }

    return this.slackInternal.sendDirectMessageToUser(
      organizationId,
      body.userId,
      body.text.trim(),
      body.blocks,
    );
  }

  /**
   * POST /internal/slack/extract-decisions
   * Extract decisions from a Slack thread
   */
  @Post('extract-decisions')
  async extractDecisions(@Body() body: ExtractDecisionsDto): Promise<DecisionExtractionResult> {
    if (!body.organizationId || typeof body.organizationId !== 'string') {
      throw new BadRequestException('organizationId is required and must be a string');
    }

    if (!body.channelId || typeof body.channelId !== 'string') {
      throw new BadRequestException('channelId is required and must be a string');
    }

    if (!body.threadTs || typeof body.threadTs !== 'string') {
      throw new BadRequestException('threadTs is required and must be a string');
    }

    return this.decisionExtractor.extractFromThread(
      body.organizationId,
      body.channelId,
      body.threadTs,
    );
  }

  /**
   * POST /internal/slack/proactive/trigger
   * Trusted entrypoint for cross-service proactive draft generation.
   */
  @Post('proactive/trigger')
  async triggerProactive(
    @Headers('x-organization-id') organizationId: string,
    @Body() body: InternalSlackProactiveTriggerInput,
  ) {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    const validated = InternalSlackProactiveTriggerSchema.parse(body);
    const userId = validated.userId ?? 'system';

    return this.proactiveService.run(organizationId, userId, {
      proactiveType: validated.proactiveType,
      meetingId: validated.meetingId,
      taskId: validated.taskId,
      contextId: validated.contextId,
      recipientId: validated.recipientId,
      recipientType: validated.recipientType,
      severity: validated.severity,
      evidenceSnippet: validated.evidenceSnippet,
      dryRun: validated.dryRun,
    });
  }

  @Post('proactive/scan-owner-nudges')
  async scanOwnerNudges(
    @Headers('x-organization-id') organizationIdHeader: string,
    @Body() body: ProactiveScanBody = {},
  ) {
    const organizationId =
      body.organizationId ?? (organizationIdHeader === 'system' ? undefined : organizationIdHeader);
    return this.proactiveService.runOwnerNudgeReminderScan(organizationId);
  }

  @Post('proactive/scan-no-response')
  async scanNoResponse(
    @Headers('x-organization-id') organizationIdHeader: string,
    @Body() body: ProactiveScanBody = {},
  ) {
    const organizationId =
      body.organizationId ?? (organizationIdHeader === 'system' ? undefined : organizationIdHeader);
    return this.proactiveService.runNoResponseFollowUpScan(organizationId);
  }

  @Post('suggestions/blocker-ticket')
  async createBlockerTicketSuggestion(
    @Headers('x-organization-id') organizationId: string,
    @Body() body: unknown,
  ) {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    const parsed = BlockerTicketSuggestionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((issue) => issue.message).join('; '),
      );
    }

    const result = await this.proactiveService.createBlockerTicketSuggestion({
      organizationId,
      userId: parsed.data.userId,
      sessionId: parsed.data.sessionId,
      ticketKey: parsed.data.ticketKey,
      ticketUrl: parsed.data.ticketUrl,
      ticketTitle: parsed.data.ticketTitle,
      blockerTitle: parsed.data.blockerTitle,
      meetingTitle: parsed.data.meetingTitle,
    });

    if (!result) {
      throw new BadRequestException('Unable to create Slack suggestion for blocker ticket');
    }

    return result;
  }
}
