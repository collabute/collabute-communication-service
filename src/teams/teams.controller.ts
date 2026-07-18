import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Logger,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, InternalAuthGuard, Public, type RequestUser } from '../common';
import { RequirePermissions, Permission } from '../common/guards/permissions.guard';
import { TeamsApiService } from './teams-api.service';
import { TeamsOAuthService } from './teams-oauth.service';
import { TeamsShareService } from './teams-share.service';
import { TeamsUserMatcherService } from './teams-user-matcher.service';
import {
  MatchParticipantsSchema,
  SendChannelMessageSchema,
  SendDmSchema,
  ShareMeetingToTeamsSchema,
  TeamsOAuthCallbackSchema,
  type MatchParticipantsInput,
  type MatchParticipantsResponse,
  type SendChannelMessageInput,
  type SendDmInput,
  type ShareMeetingToTeamsInput,
  type ShareMeetingToTeamsResult,
  type TeamsChannel,
  type TeamsOAuthCallbackInput,
  type TeamsTeam,
  type UserMatchResult,
} from './teams.types';

@Controller('teams')
@UseGuards(InternalAuthGuard)
export class TeamsController {
  private readonly logger = new Logger(TeamsController.name);

  constructor(
    private readonly oauthService: TeamsOAuthService,
    private readonly apiService: TeamsApiService,
    private readonly matcherService: TeamsUserMatcherService,
    private readonly shareService: TeamsShareService,
  ) {}

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getStatus(@CurrentUser() user: RequestUser): Promise<{
    connected: boolean;
    tenantName: string | null;
    tenantId: string | null;
    installedAt: string | null;
    botInstalled?: boolean;
    warnings?: string[];
  }> {
    if (!user.organizationId) {
      return { connected: false, tenantName: null, tenantId: null, installedAt: null };
    }

    const status = await this.apiService.getTenantConnectionStatus(user.organizationId);
    if (!status) {
      return { connected: false, tenantName: null, tenantId: null, installedAt: null };
    }

    return {
      connected: true,
      tenantName: status.tenantName,
      tenantId: status.tenantId,
      installedAt: status.installedAt?.toISOString() ?? null,
      botInstalled: status.botInstalled,
      warnings: status.warnings,
    };
  }

  @Get('oauth/install-url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  getInstallUrl(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo?: string,
  ): { url: string } {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Microsoft Teams integration is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Getting Teams admin-consent URL for org ${user.organizationId}`);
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
      throw new BadRequestException('Microsoft Teams integration is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Initiating Teams admin consent for org ${user.organizationId}`);
    const url = this.oauthService.getInstallUrl(user.organizationId, {
      userId: user.id,
      returnTo: this.parseReturnTo(returnTo),
    });
    res.redirect(url);
  }

  @Public()
  @Get('oauth/callback')
  async handleCallback(
    @Query() query: TeamsOAuthCallbackInput,
    @Res() res: Response,
  ): Promise<void> {
    const validated = TeamsOAuthCallbackSchema.parse(query);

    if (validated.error) {
      const message = validated.error_description ?? validated.error;
      res.redirect(this.oauthService.resolveCallbackRedirect('error', message, validated.state));
      return;
    }

    if (validated.admin_consent?.toLowerCase() !== 'true' || !validated.tenant) {
      res.redirect(
        this.oauthService.resolveCallbackRedirect('error', 'consent_denied', validated.state),
      );
      return;
    }

    if (!validated.state) {
      throw new BadRequestException('Missing organization state');
    }

    try {
      this.logger.log('Handling Teams admin-consent callback');
      await this.oauthService.handleCallback(validated.tenant, validated.state);
      res.redirect(
        this.oauthService.resolveCallbackRedirect('success', undefined, validated.state),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Teams connect failed';
      res.redirect(this.oauthService.resolveCallbackRedirect('error', message, validated.state));
    }
  }

  @Post('disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(@CurrentUser() user: RequestUser): Promise<{ message: string }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Disconnecting Teams for org ${user.organizationId}`);
    await this.oauthService.disconnect(user.organizationId);
    this.apiService.clearCache(user.organizationId);

    return { message: 'Microsoft Teams disconnected successfully' };
  }

  @Get('teams')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async listTeams(@CurrentUser() user: RequestUser): Promise<TeamsTeam[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.apiService.listTeams(user.organizationId);
  }

  @Get('channels')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async listChannels(
    @CurrentUser() user: RequestUser,
    @Query('teamId') teamId?: string,
  ): Promise<TeamsChannel[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.apiService.listChannels(user.organizationId, teamId);
  }

  @Post('sync-users')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async syncUsers(@CurrentUser() user: RequestUser): Promise<UserMatchResult[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Syncing Teams users for org ${user.organizationId}`);
    return this.matcherService.syncAndMatchUsers(user.organizationId);
  }

  @Post('match-participants')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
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

    const matches = await this.matcherService.matchParticipantsToTeams(
      user.organizationId,
      validated.participantEmails,
    );

    return { matches };
  }

  @Post('send-message')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async sendMessage(
    @CurrentUser() user: RequestUser,
    @Body() input: SendChannelMessageInput,
  ): Promise<{ messageId: string | null }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SendChannelMessageSchema.parse(input);
    this.logger.debug(`Sending Teams message to channel ${validated.channelId}`);
    const messageId = await this.apiService.sendChannelMessage(
      user.organizationId,
      validated.channelId,
      validated.text,
      { card: validated.card },
    );

    return { messageId };
  }

  @Post('send-dm')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async sendDm(
    @CurrentUser() user: RequestUser,
    @Body() input: SendDmInput,
  ): Promise<{ messageId: string | null; conversationId?: string }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SendDmSchema.parse(input);
    this.logger.debug(`Sending Teams DM to user ${validated.aadUserId}`);
    const result = await this.apiService.sendDirectMessage(
      user.organizationId,
      validated.aadUserId,
      validated.text,
      { card: validated.card },
    );

    return {
      messageId: result?.messageId ?? null,
      conversationId: result?.conversationId,
    };
  }

  @Post('share-meeting')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async shareMeeting(
    @CurrentUser() user: RequestUser,
    @Body() input: ShareMeetingToTeamsInput,
  ): Promise<ShareMeetingToTeamsResult> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = ShareMeetingToTeamsSchema.parse(input);
    return this.shareService.shareMeeting(user.organizationId, user.id, validated);
  }

  private parseReturnTo(returnTo?: string): 'mobile' | 'web' | undefined {
    if (!returnTo) {
      return undefined;
    }
    if (returnTo !== 'mobile' && returnTo !== 'web') {
      throw new BadRequestException('Unsupported Teams OAuth return target');
    }
    return returnTo;
  }
}
