import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { eq } from 'drizzle-orm';
import { TokenEncryptionService } from '../common';
import {
  DrizzleService,
  organizations,
  slackChannels,
  slackIdentities,
  slackMessageBuffer,
  slackMessageThreads,
  slackSuggestions,
  slackWorkspaces,
} from '../database';
import type { SlackOAuthResponse } from './slack.types';
import {
  deriveChannelAccessCapabilities,
  parseSlackScopeString,
} from './slack-channel-access.util';

@Injectable()
export class SlackOAuthService {
  private readonly logger = new Logger(SlackOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly stateSecret: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {
    this.clientId = this.configService.get<string>('SLACK_CLIENT_ID') ?? '';
    this.clientSecret = this.configService.get<string>('SLACK_CLIENT_SECRET') ?? '';
    // Slack OAuth callback must always use an explicitly configured public URL.
    this.redirectUri = this.configService.get<string>('SLACK_REDIRECT_URI') ?? '';
    this.stateSecret =
      this.configService.get<string>('INTERNAL_SERVICE_KEY') ??
      this.configService.get<string>('SLACK_SIGNING_SECRET') ??
      '';
  }

  getInstallUrl(organizationId: string, userId: string): string {
    const scopes = [
      // Base scopes
      'channels:read',
      'groups:read',
      'chat:write',
      'users:read',
      'users:read.email',
      'team:read',
      'im:write',
      // Phase 1 - Reactions
      'reactions:read',
      'reactions:write',
      // Phase 2 - Reminders
      'reminders:read',
      'reminders:write',
      // Phase 3 - Interactive
      'commands',
      'app_mentions:read',
      'incoming-webhook',
      // Phase 4 - History
      'channels:history',
      'groups:history',
      'im:history',
      'mpim:history',
      // Phase 5 - Presence & Files
      'users.profile:read',
      'dnd:read',
      'files:read',
      'files:write',
      // Phase 6 - Pins & Bookmarks
      'pins:read',
      'pins:write',
      'bookmarks:read',
      'bookmarks:write',
      // Phase 7 - AI Agent
      'assistant:write',
      'im:read',
      'mpim:read',
    ].join(',');

    const params = new URLSearchParams({
      client_id: this.clientId,
      scope: scopes,
      redirect_uri: this.redirectUri,
      state: this.createOAuthState(organizationId, userId),
    });

    return `https://slack.com/oauth/v2/authorize?${params.toString()}`;
  }

  async handleCallback(code: string, state: string): Promise<void> {
    const { organizationId } = this.verifyOAuthState(state);
    const response = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        redirect_uri: this.redirectUri,
      }),
    });

    const data = (await response.json()) as SlackOAuthResponse;

    if (!data.ok || !data.access_token || !data.team) {
      this.logger.error('Slack OAuth failed', data.error);
      throw new BadRequestException(data.error ?? 'Slack OAuth failed');
    }

    // Check if organization exists
    const [organization] = await this.drizzle.db
      .select()
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .limit(1);

    if (!organization) {
      throw new BadRequestException('Organization not found');
    }

    // Check if workspace already connected to another org
    const [existingWorkspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, data.team.id))
      .limit(1);

    if (existingWorkspace && existingWorkspace.organizationId !== organizationId) {
      throw new BadRequestException('Slack workspace already connected to another organization');
    }

    const encryptedToken = this.tokenEncryption.encrypt(data.access_token);
    const grantedBotScopes = parseSlackScopeString(data.scope) ?? [];
    const channelAccess = deriveChannelAccessCapabilities(grantedBotScopes);
    const capabilitiesSyncedAt = new Date();

    if (existingWorkspace) {
      await this.drizzle.db
        .update(slackWorkspaces)
        .set({
          teamName: data.team.name,
          accessToken: encryptedToken,
          grantedBotScopes,
          canReadPublicChannels: channelAccess.canReadPublicChannels,
          canReadPrivateChannels: channelAccess.canReadPrivateChannels,
          capabilitiesSyncedAt,
          botUserId: data.bot_user_id ?? '',
          installerUserId: data.authed_user?.id,
        })
        .where(eq(slackWorkspaces.teamId, data.team.id));
    } else {
      await this.drizzle.db.insert(slackWorkspaces).values({
        teamId: data.team.id,
        teamName: data.team.name,
        accessToken: encryptedToken,
        grantedBotScopes,
        canReadPublicChannels: channelAccess.canReadPublicChannels,
        canReadPrivateChannels: channelAccess.canReadPrivateChannels,
        capabilitiesSyncedAt,
        botUserId: data.bot_user_id ?? '',
        installerUserId: data.authed_user?.id,
        organizationId,
      });
    }

    this.logger.log(`Slack workspace ${data.team.name} connected to org ${organizationId}`);
  }

  async disconnect(organizationId: string): Promise<void> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('No Slack workspace connected');
    }

    // Delete all related data in order
    await this.drizzle.db
      .delete(slackMessageThreads)
      .where(eq(slackMessageThreads.workspaceId, workspace.id));

    await this.drizzle.db
      .delete(slackMessageBuffer)
      .where(eq(slackMessageBuffer.workspaceId, workspace.id));

    await this.drizzle.db
      .delete(slackSuggestions)
      .where(eq(slackSuggestions.organizationId, organizationId));

    await this.drizzle.db
      .delete(slackIdentities)
      .where(eq(slackIdentities.workspaceId, workspace.id));

    await this.drizzle.db.delete(slackChannels).where(eq(slackChannels.workspaceId, workspace.id));

    await this.drizzle.db.delete(slackWorkspaces).where(eq(slackWorkspaces.id, workspace.id));

    this.logger.log(`Slack workspace disconnected from org ${organizationId}`);
  }

  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret && this.redirectUri);
  }

  private createOAuthState(organizationId: string, userId: string): string {
    if (!this.stateSecret) {
      throw new BadRequestException('Slack OAuth state signing is not configured');
    }
    const payload = Buffer.from(
      JSON.stringify({
        organizationId,
        userId,
        nonce: randomBytes(16).toString('base64url'),
        exp: Date.now() + 10 * 60 * 1000,
      }),
      'utf8',
    ).toString('base64url');
    const signature = createHmac('sha256', this.stateSecret).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  private verifyOAuthState(state: string): { organizationId: string; userId: string } {
    if (!this.stateSecret) {
      throw new BadRequestException('Slack OAuth state signing is not configured');
    }
    const [payload, signature] = state.split('.');
    if (!payload || !signature) {
      throw new BadRequestException('Invalid Slack OAuth state');
    }
    const expected = createHmac('sha256', this.stateSecret).update(payload).digest('base64url');
    const provided = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    if (provided.length !== expectedBuffer.length || !timingSafeEqual(provided, expectedBuffer)) {
      throw new BadRequestException('Invalid Slack OAuth state');
    }
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      organizationId?: string;
      userId?: string;
      exp?: number;
    };
    if (!parsed.organizationId || !parsed.userId || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      throw new BadRequestException('Expired Slack OAuth state');
    }
    return { organizationId: parsed.organizationId, userId: parsed.userId };
  }

  async getInstallation(organizationId: string): Promise<{
    teamId: string;
    teamName: string;
    installedAt: Date | null;
  } | null> {
    const [workspace] = await this.drizzle.db
      .select({
        teamId: slackWorkspaces.teamId,
        teamName: slackWorkspaces.teamName,
        installedAt: slackWorkspaces.createdAt,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    return workspace ?? null;
  }
}
