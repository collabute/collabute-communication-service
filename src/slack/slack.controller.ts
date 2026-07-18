import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Logger,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, InternalAuthGuard, Public, type RequestUser } from '../common';
import { RequirePermissions, Permission } from '../common/guards/permissions.guard';
import { SlackApiService } from './slack-api.service';
import { SlackOAuthService } from './slack-oauth.service';
import { SlackReactionsService } from './slack-reactions.service';
import { SlackUserMatcherService } from './slack-user-matcher.service';
import {
  AddReactionSchema,
  MatchParticipantsSchema,
  RemoveReactionSchema,
  SendDmSchema,
  SendMessageSchema,
  ShareMeetingToSlackSchema,
  SlackOAuthCallbackSchema,
  type AddReactionInput,
  type MatchParticipantsInput,
  type MatchParticipantsResponse,
  type RemoveReactionInput,
  type SendDmInput,
  type SendMessageInput,
  type ShareMeetingToSlackInput,
  type ShareMeetingToSlackResult,
  type SlackChannel,
  type SlackChannelAccessCapabilities,
  type SlackOAuthCallbackInput,
  type SlackReactionsResponse,
  type UserMatchResult,
} from './slack.types';
import { SlackShareService } from './slack-share.service';

@Controller('slack')
@UseGuards(InternalAuthGuard)
export class SlackController {
  private readonly logger = new Logger(SlackController.name);

  constructor(
    private readonly oauthService: SlackOAuthService,
    private readonly apiService: SlackApiService,
    private readonly matcherService: SlackUserMatcherService,
    private readonly reactionsService: SlackReactionsService,
    private readonly shareService: SlackShareService,
  ) {}

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getStatus(@CurrentUser() user: RequestUser): Promise<{
    connected: boolean;
    workspaceName: string | null;
    workspaceId: string | null;
    installedAt: string | null;
    capabilities?: SlackChannelAccessCapabilities | null;
    warnings?: string[];
  }> {
    if (!user.organizationId) {
      return {
        connected: false,
        workspaceName: null,
        workspaceId: null,
        installedAt: null,
      };
    }

    const workspaceStatus = await this.apiService.getWorkspaceConnectionStatus(user.organizationId);
    if (!workspaceStatus) {
      return {
        connected: false,
        workspaceName: null,
        workspaceId: null,
        installedAt: null,
      };
    }

    return {
      connected: true,
      workspaceName: workspaceStatus.workspaceName,
      workspaceId: workspaceStatus.workspaceId,
      installedAt: workspaceStatus.installedAt?.toISOString() ?? null,
      capabilities: workspaceStatus.capabilities,
      warnings: workspaceStatus.warnings,
    };
  }

  @Get('oauth/install-url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  getInstallUrl(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo?: string,
  ): { url: string } {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Slack integration is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Getting Slack OAuth URL for org ${user.organizationId}`);
    const url = this.oauthService.getInstallUrl(user.organizationId, {
      userId: user.id,
      returnTo: this.parseReturnTo(returnTo),
    });
    return { url };
  }

  @Get('oauth/install')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  initiateOAuth(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo: string | undefined,
    @Res() res: Response,
  ): void {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Slack integration is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Initiating Slack OAuth for org ${user.organizationId}`);
    const url = this.oauthService.getInstallUrl(user.organizationId, {
      userId: user.id,
      returnTo: this.parseReturnTo(returnTo),
    });
    res.redirect(url);
  }

  @Public()
  @Get('oauth/callback')
  async handleCallback(
    @Query() query: SlackOAuthCallbackInput,
    @Res() res: Response,
  ): Promise<void> {
    const validated = SlackOAuthCallbackSchema.parse(query);

    if (validated.error) {
      res.redirect(
        this.oauthService.resolveCallbackRedirect('error', validated.error, validated.state),
      );
      return;
    }

    if (!validated.code) {
      res.redirect(
        this.oauthService.resolveCallbackRedirect('error', 'missing_code', validated.state),
      );
      return;
    }

    if (!validated.state) {
      throw new BadRequestException('Missing organization state');
    }

    try {
      this.logger.log('Handling Slack OAuth callback');
      await this.oauthService.handleCallback(validated.code, validated.state);
      res.redirect(
        this.oauthService.resolveCallbackRedirect('success', undefined, validated.state),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Slack OAuth failed';
      res.redirect(this.oauthService.resolveCallbackRedirect('error', message, validated.state));
    }
  }

  private parseReturnTo(returnTo?: string): 'mobile' | 'web' | undefined {
    if (!returnTo) {
      return undefined;
    }
    if (returnTo !== 'mobile' && returnTo !== 'web') {
      throw new BadRequestException('Unsupported Slack OAuth return target');
    }
    return returnTo;
  }

  @Post('disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(@CurrentUser() user: RequestUser): Promise<{ message: string }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Disconnecting Slack for org ${user.organizationId}`);
    await this.oauthService.disconnect(user.organizationId);
    this.apiService.clearCache(user.organizationId);

    return { message: 'Slack disconnected successfully' };
  }

  @Get('channels')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async listChannels(@CurrentUser() user: RequestUser): Promise<SlackChannel[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.apiService.listChannels(user.organizationId);
  }

  @Post('sync-users')
  async syncUsers(@CurrentUser() user: RequestUser): Promise<UserMatchResult[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Syncing Slack users for org ${user.organizationId}`);
    return this.matcherService.syncAndMatchUsers(user.organizationId);
  }

  @Post('match-participants')
  async matchParticipants(
    @CurrentUser() user: RequestUser,
    @Body() input: MatchParticipantsInput,
  ): Promise<MatchParticipantsResponse> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = MatchParticipantsSchema.parse(input);
    this.logger.debug(
      `Matching ${validated.participantEmails.length} participants for meeting ${validated.meetingId}`,
    );

    const matches = await this.matcherService.matchParticipantsToSlack(
      user.organizationId,
      validated.participantEmails,
    );

    return { matches };
  }

  @Post('send-message')
  async sendMessage(
    @CurrentUser() user: RequestUser,
    @Body() input: SendMessageInput,
  ): Promise<{ messageTs: string | null }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SendMessageSchema.parse(input);
    this.logger.debug(`Sending Slack message to channel ${validated.channelId}`);
    const messageTs = await this.apiService.sendMessage(
      user.organizationId,
      validated.channelId,
      validated.text,
      { blocks: validated.blocks },
    );

    return { messageTs };
  }

  @Post('send-dm')
  async sendDm(
    @CurrentUser() user: RequestUser,
    @Body() input: SendDmInput,
  ): Promise<{ messageTs: string | null; channelId?: string }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SendDmSchema.parse(input);
    this.logger.debug(`Sending Slack DM to user ${validated.slackUserId}`);
    const result = await this.apiService.sendDirectMessage(
      user.organizationId,
      validated.slackUserId,
      validated.text,
      { blocks: validated.blocks },
    );

    return {
      messageTs: result?.messageTs ?? null,
      channelId: result?.channelId,
    };
  }

  @Post('share-meeting')
  async shareMeeting(
    @CurrentUser() user: RequestUser,
    @Body() input: ShareMeetingToSlackInput,
  ): Promise<ShareMeetingToSlackResult> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = ShareMeetingToSlackSchema.parse(input);
    return this.shareService.shareMeeting(user.organizationId, user.id, validated);
  }

  // Backward-compatible endpoint for one release cycle
  @Post('share-meeting/:meetingId')
  async shareMeetingLegacy(
    @CurrentUser() user: RequestUser,
    @Param('meetingId') meetingId: string,
    @Body() input?: Partial<ShareMeetingToSlackInput>,
  ): Promise<ShareMeetingToSlackResult> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = ShareMeetingToSlackSchema.parse({
      meetingId,
      recipientType: input?.recipientType ?? 'channel',
      recipientId: input?.recipientId ?? 'default',
      messageOverride: input?.messageOverride,
      source: input?.source ?? 'manual',
    });

    return this.shareService.shareMeeting(user.organizationId, user.id, validated);
  }

  @Post('reactions/add')
  async addReaction(
    @CurrentUser() user: RequestUser,
    @Body() input: AddReactionInput,
  ): Promise<{ success: boolean }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = AddReactionSchema.parse(input);
    this.logger.debug(`Adding reaction ${validated.emoji} to message`);
    await this.reactionsService.addReaction(
      user.organizationId,
      validated.channel,
      validated.timestamp,
      validated.emoji,
    );

    return { success: true };
  }

  @Post('reactions/remove')
  async removeReaction(
    @CurrentUser() user: RequestUser,
    @Body() input: RemoveReactionInput,
  ): Promise<{ success: boolean }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = RemoveReactionSchema.parse(input);
    this.logger.debug(`Removing reaction ${validated.emoji} from message`);
    await this.reactionsService.removeReaction(
      user.organizationId,
      validated.channel,
      validated.timestamp,
      validated.emoji,
    );

    return { success: true };
  }

  @Get('reactions/:channel/:timestamp')
  async getReactions(
    @CurrentUser() user: RequestUser,
    @Param('channel') channel: string,
    @Param('timestamp') timestamp: string,
  ): Promise<SlackReactionsResponse> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.reactionsService.getReactions(user.organizationId, channel, timestamp);
  }
}
