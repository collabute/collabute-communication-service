import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Public } from '../../common';
import { InternalServiceGuard } from '../../common/guards';
import { TeamsProactiveService } from '../teams-proactive.service';
import { TeamsSuggestionService } from '../suggestions/teams-suggestion.service';
import {
  InternalTeamsProactiveTriggerSchema,
  type InternalTeamsProactiveTriggerInput,
} from '../teams.types';
import { TeamsInternalService } from './teams-internal.service';

interface ProactiveScanBody {
  organizationId?: string;
}

interface EvaluateBatchBody {
  channelId: string;
  memoryContext?: string;
  messages: Array<{
    aadUserId: string;
    text: string;
    messageId: string;
    replyToId?: string | null;
  }>;
}

/**
 * Internal API endpoints for Microsoft Teams data access.
 * Used by Meeting Service AI tools and Inngest batch processing.
 *
 * All endpoints require:
 * - x-internal-service-key header (service authentication)
 * - x-organization-id header (data scoping)
 */
@Controller('internal/teams')
@Public()
@UseGuards(InternalServiceGuard)
export class TeamsInternalController {
  constructor(
    private readonly teamsInternal: TeamsInternalService,
    private readonly proactiveService: TeamsProactiveService,
    private readonly suggestionService: TeamsSuggestionService,
  ) {}

  @Get('status')
  async getStatus(@Headers('x-organization-id') organizationId: string) {
    return this.teamsInternal.getConnectionStatus(organizationId);
  }

  @Get('conversations')
  async getConversations(
    @Headers('x-organization-id') organizationId: string,
    @Query('teamId') teamId: string,
    @Query('channelId') channelId: string,
    @Query('limit') limitStr?: string,
  ) {
    if (!teamId || !channelId) {
      throw new BadRequestException('teamId and channelId are required');
    }

    const limit = limitStr ? parseInt(limitStr, 10) : 20;
    if (isNaN(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('limit must be between 1 and 100');
    }

    return this.teamsInternal.getConversations(organizationId, teamId, channelId, limit);
  }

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

    return this.teamsInternal.searchMessages(organizationId, query.trim(), { channelId, limit });
  }

  @Get('channels')
  async listChannels(@Headers('x-organization-id') organizationId: string) {
    return this.teamsInternal.listChannels(organizationId);
  }

  @Get('channels/:teamId/:channelId')
  async getChannelInfo(
    @Headers('x-organization-id') organizationId: string,
    @Param('teamId') teamId: string,
    @Param('channelId') channelId: string,
  ) {
    if (!teamId || !channelId) {
      throw new BadRequestException('teamId and channelId are required');
    }

    return this.teamsInternal.getChannelInfo(organizationId, teamId, channelId);
  }

  @Get('users')
  async listUsers(
    @Headers('x-organization-id') organizationId: string,
    @Query('limit') limitStr?: string,
  ) {
    const limit = limitStr ? parseInt(limitStr, 10) : 100;
    if (isNaN(limit) || limit < 1 || limit > 500) {
      throw new BadRequestException('limit must be between 1 and 500');
    }

    return this.teamsInternal.listUsers(organizationId, limit);
  }

  @Get('users/:userId')
  async getUserInfo(
    @Headers('x-organization-id') organizationId: string,
    @Param('userId') userId: string,
  ) {
    if (!userId) {
      throw new BadRequestException('userId is required');
    }

    return this.teamsInternal.getUserInfo(organizationId, userId);
  }

  @Get('threads/:teamId/:channelId/:messageId')
  async getThreadReplies(
    @Headers('x-organization-id') organizationId: string,
    @Param('teamId') teamId: string,
    @Param('channelId') channelId: string,
    @Param('messageId') messageId: string,
    @Query('limit') limitStr?: string,
  ) {
    if (!teamId || !channelId || !messageId) {
      throw new BadRequestException('teamId, channelId and messageId are required');
    }

    const limit = limitStr ? parseInt(limitStr, 10) : 50;
    if (isNaN(limit) || limit < 1 || limit > 200) {
      throw new BadRequestException('limit must be between 1 and 200');
    }

    return this.teamsInternal.getThreadReplies(organizationId, teamId, channelId, messageId, limit);
  }

  @Post('messages')
  async sendMessage(
    @Headers('x-organization-id') organizationId: string,
    @Body()
    body: {
      channelId: string;
      text: string;
      replyToId?: string;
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

    return this.teamsInternal.sendMessage(
      organizationId,
      body.channelId,
      body.text.trim(),
      body.replyToId,
    );
  }

  /**
   * POST /internal/teams/dm
   * Send a 1:1 message, to a Collabute user (`userId`, resolved to their Teams
   * identity in the org's tenant) or to a tenant member by Microsoft id
   * (`aadUserId`). Returns { delivered: false, reason } (HTTP 200) when the
   * person can't be reached.
   */
  @Post('dm')
  async sendDirectMessage(
    @Headers('x-organization-id') organizationId: string,
    @Body()
    body: {
      userId?: string;
      aadUserId?: string;
      text: string;
      card?: Record<string, unknown>;
    },
  ) {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    const hasUserId = typeof body.userId === 'string' && body.userId.length > 0;
    const hasAadUserId = typeof body.aadUserId === 'string' && body.aadUserId.length > 0;
    if (hasUserId === hasAadUserId) {
      throw new BadRequestException('Provide exactly one of userId or aadUserId');
    }

    if (!body.text || body.text.trim().length === 0) {
      throw new BadRequestException('text is required');
    }

    if (body.card !== undefined && (typeof body.card !== 'object' || body.card === null)) {
      throw new BadRequestException('card must be an object');
    }

    return hasAadUserId
      ? this.teamsInternal.sendDirectMessageToAadUser(
          organizationId,
          body.aadUserId as string,
          body.text.trim(),
          body.card,
        )
      : this.teamsInternal.sendDirectMessageToUser(
          organizationId,
          body.userId as string,
          body.text.trim(),
          body.card,
        );
  }

  /**
   * POST /internal/teams/evaluate-batch
   * Batch AI evaluation of buffered messages (called by Inngest cron).
   */
  @Post('evaluate-batch')
  async evaluateBatch(
    @Headers('x-organization-id') organizationId: string,
    @Body() body: EvaluateBatchBody,
  ) {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }
    if (!body.channelId || !Array.isArray(body.messages)) {
      throw new BadRequestException('channelId and messages are required');
    }

    return this.suggestionService.evaluateBatch({
      organizationId,
      channelId: body.channelId,
      memoryContext: body.memoryContext,
      messages: body.messages,
    });
  }

  /**
   * POST /internal/teams/proactive/trigger
   * Trusted entrypoint for cross-service proactive draft generation.
   */
  @Post('proactive/trigger')
  async triggerProactive(
    @Headers('x-organization-id') organizationId: string,
    @Body() body: InternalTeamsProactiveTriggerInput,
  ) {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    const validated = InternalTeamsProactiveTriggerSchema.parse(body);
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

  @Post('proactive/scan-no-response')
  async scanNoResponse(
    @Headers('x-organization-id') organizationIdHeader: string,
    @Body() body: ProactiveScanBody = {},
  ) {
    const organizationId =
      body.organizationId ?? (organizationIdHeader === 'system' ? undefined : organizationIdHeader);
    return this.proactiveService.runNoResponseFollowUpScan(organizationId);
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
}
