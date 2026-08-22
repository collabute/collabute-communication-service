import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { eq } from 'drizzle-orm';
import {
  DrizzleService,
  teamsChannelMonitors,
  teamsChannels,
  teamsIdentities,
  teamsMessageBuffer,
  teamsMessageThreads,
  teamsSuggestions,
  teamsTenants,
} from '../database';
import { IntegrationNotificationService } from '../common';
import { RedisService } from '../redis';

interface TeamsOAuthState {
  organizationId: string;
  userId?: string;
  returnTo?: TeamsOAuthReturnTarget;
}

type TeamsOAuthReturnTarget = 'mobile' | 'web';

interface ParsedTeamsOAuthState extends TeamsOAuthState {
  exp: number;
  nonce: string;
}

interface SignedTeamsOAuthState extends TeamsOAuthState {
  provider: 'teams';
  exp: number;
  nonce: string;
  signature: string;
}

interface TeamsOAuthInstallOptions {
  userId?: string;
  returnTo?: TeamsOAuthReturnTarget;
}

const SAFE_OAUTH_ERROR_CODES = new Set([
  'access_denied',
  'consent_denied',
  'expired_or_invalid_state',
  'invalid_state',
  'missing_params',
  'oauth_failed',
]);

/**
 * Microsoft Teams org-level connect flow.
 *
 * Unlike Slack's code-exchange OAuth, Teams uses the Entra admin-consent
 * grant: a tenant admin approves the multi-tenant app's application
 * permissions, and the callback carries the tenant ID. Bot routing data
 * (serviceUrl) arrives later via the first conversationUpdate activity.
 */
@Injectable()
export class TeamsOAuthService {
  private readonly logger = new Logger(TeamsOAuthService.name);
  private readonly appId: string;
  private readonly redirectUri: string;
  private readonly stateSecret: string;
  private readonly consumedStateNonces = new Map<string, number>();

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly redis: RedisService,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
    this.appId = this.configService.get<string>('TEAMS_APP_ID') ?? '';
    this.redirectUri = this.configService.get<string>('TEAMS_REDIRECT_URI') ?? '';
    this.stateSecret = this.configService.get<string>('INTERNAL_SERVICE_KEY') ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.appId && this.redirectUri);
  }

  getInstallUrl(organizationId: string, options: TeamsOAuthInstallOptions = {}): string {
    const params = new URLSearchParams({
      client_id: this.appId,
      redirect_uri: this.redirectUri,
      state: this.createOAuthState(organizationId, options),
    });

    return `https://login.microsoftonline.com/organizations/adminconsent?${params.toString()}`;
  }

  async handleCallback(tenantId: string, state: string): Promise<TeamsOAuthState> {
    const parsedState = this.parseState(state);
    const { organizationId, userId } = parsedState;
    await this.consumeStateNonce(parsedState);

    const [existingTenant] = await this.drizzle.db
      .select()
      .from(teamsTenants)
      .where(eq(teamsTenants.tenantId, tenantId))
      .limit(1);

    if (existingTenant && existingTenant.organizationId !== organizationId) {
      throw new BadRequestException(
        'Microsoft Teams tenant already connected to another organization',
      );
    }

    const tenantName = await this.fetchTenantName(tenantId);

    if (existingTenant) {
      await this.drizzle.db
        .update(teamsTenants)
        .set({
          tenantName,
          adminConsentGrantedAt: new Date(),
          installerUserId: userId,
        })
        .where(eq(teamsTenants.tenantId, tenantId));
    } else {
      await this.drizzle.db.insert(teamsTenants).values({
        tenantId,
        tenantName,
        botId: `28:${this.appId}`,
        adminConsentGrantedAt: new Date(),
        installerUserId: userId,
        organizationId,
      });
    }

    this.logger.log(`Teams tenant ${tenantId} connected to org ${organizationId}`);

    this.integrationNotifications.notifyConnected(userId, 'teams', {
      organizationId,
      description: `Your Microsoft Teams tenant${tenantName ? ` "${tenantName}"` : ''} is now connected to Collabute.`,
    });

    return parsedState;
  }

  resolveCallbackRedirect(
    status: 'success' | 'error',
    error?: string,
    stateParam?: string,
  ): string {
    const returnTo = stateParam ? this.peekReturnTo(stateParam) : undefined;
    if (returnTo === 'mobile') {
      const params = new URLSearchParams({ provider: 'teams', status });
      if (status === 'error') {
        params.set('error', this.safeOAuthErrorCode(error));
      }
      return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
    }

    if (returnTo === 'web') {
      const params = new URLSearchParams({ provider: 'teams', status });
      if (status === 'error') {
        params.set('error', this.safeOAuthErrorCode(error));
      }
      return `${this.frontendUrl}/app/integrations?${params.toString()}`;
    }

    if (status === 'success') {
      return (
        this.configService.get<string>('TEAMS_SUCCESS_REDIRECT_URI') ??
        'collabute://open?integration=teams&status=connected'
      );
    }

    const failureRedirect =
      this.configService.get<string>('TEAMS_ERROR_REDIRECT_URI') ??
      'collabute://open?integration=teams&status=error';
    if (!error) {
      return failureRedirect;
    }

    const separator = failureRedirect.includes('?') ? '&' : '?';
    return `${failureRedirect}${separator}error=${encodeURIComponent(error)}`;
  }

  async disconnect(organizationId: string): Promise<void> {
    const [tenant] = await this.drizzle.db
      .select({ id: teamsTenants.id, installerUserId: teamsTenants.installerUserId })
      .from(teamsTenants)
      .where(eq(teamsTenants.organizationId, organizationId))
      .limit(1);

    if (!tenant) {
      throw new BadRequestException('No Microsoft Teams tenant connected');
    }

    await this.drizzle.db
      .delete(teamsMessageThreads)
      .where(eq(teamsMessageThreads.tenantRecordId, tenant.id));

    await this.drizzle.db
      .delete(teamsMessageBuffer)
      .where(eq(teamsMessageBuffer.tenantRecordId, tenant.id));

    await this.drizzle.db
      .delete(teamsSuggestions)
      .where(eq(teamsSuggestions.organizationId, organizationId));

    await this.drizzle.db
      .delete(teamsChannelMonitors)
      .where(eq(teamsChannelMonitors.organizationId, organizationId));

    await this.drizzle.db
      .delete(teamsIdentities)
      .where(eq(teamsIdentities.tenantRecordId, tenant.id));

    await this.drizzle.db
      .delete(teamsChannels)
      .where(eq(teamsChannels.tenantRecordId, tenant.id));

    await this.drizzle.db.delete(teamsTenants).where(eq(teamsTenants.id, tenant.id));

    this.integrationNotifications.notifyDisconnected(tenant.installerUserId, 'teams', {
      organizationId,
      description:
        'Your Microsoft Teams tenant was disconnected from Collabute. Reconnect it in Settings to keep using it.',
    });

    this.logger.log(`Teams tenant disconnected from org ${organizationId}`);
  }

  async getInstallation(organizationId: string): Promise<{
    tenantId: string;
    tenantName: string | null;
    installedAt: Date | null;
  } | null> {
    const [tenant] = await this.drizzle.db
      .select({
        tenantId: teamsTenants.tenantId,
        tenantName: teamsTenants.tenantName,
        installedAt: teamsTenants.createdAt,
      })
      .from(teamsTenants)
      .where(eq(teamsTenants.organizationId, organizationId))
      .limit(1);

    return tenant ?? null;
  }

  /** Best-effort tenant display name lookup via Graph (requires admin consent). */
  private async fetchTenantName(tenantId: string): Promise<string | null> {
    const appSecret = this.configService.get<string>('TEAMS_APP_SECRET') ?? '';
    if (!this.appId || !appSecret) return null;

    try {
      const tokenResponse = await fetch(
        `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: this.appId,
            client_secret: appSecret,
            scope: 'https://graph.microsoft.com/.default',
          }),
        },
      );
      const tokenData = (await tokenResponse.json()) as { access_token?: string };
      if (!tokenData.access_token) return null;

      const orgResponse = await fetch(
        'https://graph.microsoft.com/v1.0/organization?$select=displayName',
        { headers: { Authorization: `Bearer ${tokenData.access_token}` } },
      );
      if (!orgResponse.ok) return null;
      const orgData = (await orgResponse.json()) as {
        value?: Array<{ displayName?: string }>;
      };
      return orgData.value?.[0]?.displayName ?? null;
    } catch {
      return null;
    }
  }

  private createOAuthState(organizationId: string, options: TeamsOAuthInstallOptions): string {
    if (!this.stateSecret) {
      throw new BadRequestException('Teams OAuth state signing is not configured');
    }
    const payload = {
      provider: 'teams' as const,
      organizationId,
      userId: options.userId,
      returnTo: options.returnTo,
      exp: Date.now() + 10 * 60 * 1000,
      nonce: randomBytes(16).toString('base64url'),
    } satisfies Omit<SignedTeamsOAuthState, 'signature'>;
    const signature = this.signPayload(payload);
    return Buffer.from(JSON.stringify({ ...payload, signature })).toString('base64url');
  }

  private parseState(stateParam: string): ParsedTeamsOAuthState {
    const decoded = (() => {
      try {
        return JSON.parse(
          Buffer.from(stateParam, 'base64url').toString('utf8'),
        ) as Partial<SignedTeamsOAuthState>;
      } catch {
        return null;
      }
    })();

    if (
      !decoded ||
      decoded.provider !== 'teams' ||
      typeof decoded.organizationId !== 'string' ||
      typeof decoded.exp !== 'number' ||
      typeof decoded.nonce !== 'string' ||
      typeof decoded.signature !== 'string'
    ) {
      throw new BadRequestException('Invalid Teams OAuth state');
    }
    if (decoded.exp < Date.now()) {
      throw new BadRequestException('Expired Teams OAuth state');
    }

    const payload = {
      provider: decoded.provider,
      organizationId: decoded.organizationId,
      userId: typeof decoded.userId === 'string' ? decoded.userId : undefined,
      returnTo:
        decoded.returnTo === 'mobile'
          ? ('mobile' as const)
          : decoded.returnTo === 'web'
            ? ('web' as const)
            : undefined,
      exp: decoded.exp,
      nonce: decoded.nonce,
    };
    const expected = this.signPayload(payload);
    if (!this.secureEquals(decoded.signature, expected)) {
      throw new BadRequestException('Invalid Teams OAuth state');
    }

    return {
      organizationId: decoded.organizationId,
      userId: payload.userId,
      returnTo: payload.returnTo,
      exp: payload.exp,
      nonce: payload.nonce,
    };
  }

  private async consumeStateNonce(state: ParsedTeamsOAuthState): Promise<void> {
    const key = `teams:oauth-state:${state.nonce}`;
    const ttlSeconds = Math.max(1, Math.ceil((state.exp - Date.now()) / 1000));

    if (this.redis.isAvailable()) {
      const inserted = await this.redis.setIfAbsent(key, state.organizationId, ttlSeconds);
      if (!inserted) {
        throw new BadRequestException('Teams OAuth state already used');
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
      throw new BadRequestException('Teams OAuth state already used');
    }
    this.consumedStateNonces.set(state.nonce, state.exp);
  }

  private peekReturnTo(stateParam: string): TeamsOAuthReturnTarget | undefined {
    try {
      return this.parseState(stateParam).returnTo;
    } catch {
      return undefined;
    }
  }

  private get frontendUrl(): string {
    return (this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000').replace(
      /\/+$/,
      '',
    );
  }

  private safeOAuthErrorCode(error?: string): string {
    return error && SAFE_OAUTH_ERROR_CODES.has(error) ? error : 'oauth_failed';
  }

  private signPayload(payload: Omit<SignedTeamsOAuthState, 'signature'>): string {
    if (!this.stateSecret) {
      throw new BadRequestException('Teams OAuth state signing is not configured');
    }
    return createHmac('sha256', this.stateSecret).update(JSON.stringify(payload)).digest('hex');
  }

  private secureEquals(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }
}
