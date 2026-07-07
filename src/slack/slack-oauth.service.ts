import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { eq } from 'drizzle-orm';
import { InboxClient, TokenEncryptionService } from '../common';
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
import { looksLikeSlackUserId } from './slack-installer-id.util';
import { RedisService } from '../redis';

interface SlackOAuthState {
  organizationId: string;
  userId?: string;
  returnTo?: 'mobile';
}

interface ParsedSlackOAuthState extends SlackOAuthState {
  nonce?: string;
  exp?: number;
}

interface SignedSlackOAuthState extends SlackOAuthState {
  provider: 'slack';
  exp: number;
  nonce: string;
  signature: string;
}

interface SlackOAuthInstallOptions {
  userId?: string;
  returnTo?: 'mobile';
}

@Injectable()
export class SlackOAuthService {
  private readonly logger = new Logger(SlackOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly stateSecret: string;
  private readonly consumedStateNonces = new Map<string, number>();

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly redis: RedisService,
    private readonly inbox: InboxClient,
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

  getInstallUrl(organizationId: string, options: SlackOAuthInstallOptions = {}): string {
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
      state: this.createOAuthState(organizationId, options),
    });

    return `https://slack.com/oauth/v2/authorize?${params.toString()}`;
  }

  async handleCallback(code: string, state: string): Promise<SlackOAuthState> {
    const parsedState = this.parseState(state);
    await this.consumeStateNonce(parsedState);
    const { organizationId } = parsedState;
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
          // Collabute user id from the signed OAuth state, not Slack's
          // authed_user.id — this column feeds connect/disconnect
          // notifications routed through the gateway inbox.
          installerUserId: parsedState.userId,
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
        // Collabute user id from the signed OAuth state — see comment above.
        installerUserId: parsedState.userId,
        organizationId,
      });
    }

    this.logger.log(`Slack workspace ${data.team.name} connected to org ${organizationId}`);

    if (parsedState.userId) {
      void this.inbox.createIntegrationNotification({
        userId: parsedState.userId,
        organizationId,
        type: 'INTEGRATION_CONNECTED',
        title: 'Slack connected',
        description: `Your Slack workspace "${data.team.name}" is now connected to Collabute.`,
        metadata: { integration: 'slack' },
      });
    } else {
      this.logger.warn(
        `Skipped Slack connected notification for org ${organizationId}: no installing user on OAuth state`,
      );
    }

    return parsedState;
  }

  resolveCallbackRedirect(
    status: 'success' | 'error',
    error?: string,
    stateParam?: string,
  ): string {
    const returnTo = stateParam ? this.peekReturnTo(stateParam) : undefined;
    if (returnTo === 'mobile') {
      const params = new URLSearchParams({
        provider: 'slack',
        status,
      });
      if (error) {
        params.set('error', error);
      }
      return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
    }

    if (status === 'success') {
      return (
        this.configService.get<string>('SLACK_SUCCESS_REDIRECT_URI') ??
        'collabute://open?integration=slack&status=connected'
      );
    }

    const failureRedirect =
      this.configService.get<string>('SLACK_ERROR_REDIRECT_URI') ??
      'collabute://open?integration=slack&status=error';
    if (!error) {
      return failureRedirect;
    }

    const separator = failureRedirect.includes('?') ? '&' : '?';
    return `${failureRedirect}${separator}error=${encodeURIComponent(error)}`;
  }

  async disconnect(organizationId: string): Promise<void> {
    const [workspace] = await this.drizzle.db
      .select({ id: slackWorkspaces.id, installerUserId: slackWorkspaces.installerUserId })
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

    if (workspace.installerUserId && !looksLikeSlackUserId(workspace.installerUserId)) {
      void this.inbox.createIntegrationNotification({
        userId: workspace.installerUserId,
        organizationId,
        type: 'INTEGRATION_DISCONNECTED',
        title: 'Slack disconnected',
        description: 'Your Slack workspace was disconnected from Collabute. Reconnect it in Settings to keep using it.',
        metadata: { integration: 'slack' },
      });
    } else if (workspace.installerUserId) {
      this.logger.warn(
        `Skipped Slack disconnected notification for org ${organizationId}: stored installerUserId is a legacy Slack user id, not a Collabute user id (resolves on reconnect)`,
      );
    } else {
      this.logger.warn(
        `Skipped Slack disconnected notification for org ${organizationId}: workspace has no installerUserId`,
      );
    }

    this.logger.log(`Slack workspace disconnected from org ${organizationId}`);
  }

  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret && this.redirectUri);
  }

  private createOAuthState(
    organizationId: string,
    options: SlackOAuthInstallOptions,
  ): string {
    if (!this.stateSecret) {
      throw new BadRequestException('Slack OAuth state signing is not configured');
    }
    const payload = {
      provider: 'slack',
      organizationId,
      userId: options.userId,
      returnTo: options.returnTo,
      exp: Date.now() + 10 * 60 * 1000,
      nonce: randomBytes(16).toString('base64url'),
    } satisfies Omit<SignedSlackOAuthState, 'signature'>;
    const signature = this.signPayload(payload);
    return Buffer.from(JSON.stringify({ ...payload, signature })).toString('base64url');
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

  private parseState(stateParam: string): ParsedSlackOAuthState {
    const signed = this.tryParseSignedState(stateParam);
    if (signed) {
      return signed;
    }

    const legacySigned = this.tryParseLegacySignedState(stateParam);
    if (legacySigned) {
      return legacySigned;
    }

    // No unsigned fallback: an unsigned/raw state string must never be trusted
    // as an organization id (CSRF / org-binding forgery). Require a valid
    // signature; reject everything else.
    throw new BadRequestException('Invalid OAuth state');
  }

  private tryParseState(stateParam?: string): ParsedSlackOAuthState | null {
    if (!stateParam) return null;
    try {
      return this.parseState(stateParam);
    } catch {
      return null;
    }
  }

  private peekReturnTo(stateParam: string): 'mobile' | undefined {
    try {
      const decoded = JSON.parse(Buffer.from(stateParam, 'base64url').toString('utf8')) as {
        returnTo?: unknown;
      };
      return decoded.returnTo === 'mobile' ? 'mobile' : undefined;
    } catch {
      return this.tryParseState(stateParam)?.returnTo;
    }
  }

  private tryParseSignedState(stateParam: string): ParsedSlackOAuthState | null {
    try {
      const decoded = JSON.parse(
        Buffer.from(stateParam, 'base64url').toString('utf8'),
      ) as Partial<SignedSlackOAuthState>;
      if (
        decoded.provider !== 'slack' ||
        typeof decoded.organizationId !== 'string' ||
        typeof decoded.exp !== 'number' ||
        typeof decoded.nonce !== 'string' ||
        typeof decoded.signature !== 'string'
      ) {
        return null;
      }
      if (decoded.exp < Date.now()) {
        throw new BadRequestException('Expired OAuth state');
      }

      const payload = {
        provider: decoded.provider,
        organizationId: decoded.organizationId,
        userId: typeof decoded.userId === 'string' ? decoded.userId : undefined,
        returnTo: decoded.returnTo === 'mobile' ? ('mobile' as const) : undefined,
        exp: decoded.exp,
        nonce: decoded.nonce,
      };
      const expected = this.signPayload(payload);
      if (!this.secureEquals(decoded.signature, expected)) {
        throw new BadRequestException('Invalid OAuth state');
      }

      return {
        organizationId: decoded.organizationId,
        userId: typeof decoded.userId === 'string' ? decoded.userId : undefined,
        returnTo: decoded.returnTo === 'mobile' ? 'mobile' : undefined,
        nonce: decoded.nonce,
        exp: decoded.exp,
      };
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      return null;
    }
  }

  private tryParseLegacySignedState(stateParam: string): ParsedSlackOAuthState | null {
    if (!stateParam.includes('.')) {
      return null;
    }
    if (!this.stateSecret) {
      throw new BadRequestException('Slack OAuth state signing is not configured');
    }

    const [payload, signature] = stateParam.split('.');
    if (!payload || !signature) {
      throw new BadRequestException('Invalid Slack OAuth state');
    }
    const expected = createHmac('sha256', this.stateSecret).update(payload).digest('base64url');
    if (!this.secureEquals(signature, expected)) {
      throw new BadRequestException('Invalid Slack OAuth state');
    }

    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      organizationId?: string;
      userId?: string;
      exp?: number;
    };
    if (
      !parsed.organizationId ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      throw new BadRequestException('Expired Slack OAuth state');
    }
    return { organizationId: parsed.organizationId, userId: parsed.userId };
  }

  private signPayload(payload: Omit<SignedSlackOAuthState, 'signature'>): string {
    if (!this.stateSecret) {
      throw new BadRequestException('Slack OAuth state signing is not configured');
    }
    return createHmac('sha256', this.stateSecret).update(JSON.stringify(payload)).digest('hex');
  }

  private async consumeStateNonce(state: ParsedSlackOAuthState): Promise<void> {
    // Legacy signed states predate per-request nonces; they cannot be
    // single-use protected here. New states always carry a nonce.
    if (!state.nonce || typeof state.exp !== 'number') {
      return;
    }

    const key = `slack:oauth-state:${state.nonce}`;
    const ttlSeconds = Math.max(1, Math.ceil((state.exp - Date.now()) / 1000));

    if (this.redis.isAvailable()) {
      const inserted = await this.redis.setIfAbsent(key, state.organizationId, ttlSeconds);
      if (!inserted) {
        throw new BadRequestException('Slack OAuth state already used');
      }
      return;
    }

    const now = Date.now();
    for (const [nonce, expiresAt] of this.consumedStateNonces) {
      if (expiresAt <= now) {
        this.consumedStateNonces.delete(nonce);
      }
    }

    if (this.consumedStateNonces.has(state.nonce)) {
      throw new BadRequestException('Slack OAuth state already used');
    }
    this.consumedStateNonces.set(state.nonce, state.exp);
  }

  private secureEquals(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }
}
