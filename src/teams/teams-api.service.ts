import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq } from 'drizzle-orm';
import { DrizzleService, teamsChannels, teamsTenants } from '../database';
import type {
  TeamsChannel,
  TeamsMessage,
  TeamsTeam,
  TeamsTenantConnectionStatus,
  TeamsUser,
} from './teams.types';

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const LOGIN_BASE = 'https://login.microsoftonline.com';
const BOT_FRAMEWORK_SCOPE = 'https://api.botframework.com/.default';
const GRAPH_SCOPE = 'https://graph.microsoft.com/.default';

interface CachedToken {
  token: string;
  expiresAt: number;
}

interface TenantRecord {
  id: string;
  tenantId: string;
  tenantName: string | null;
  serviceUrl: string | null;
  botId: string | null;
  organizationId: string;
  createdAt: Date;
}

interface GraphListResponse<T> {
  value: T[];
  '@odata.nextLink'?: string;
}

interface GraphChatMessage {
  id: string;
  replyToId?: string;
  createdDateTime?: string;
  messageType?: string;
  deletedDateTime?: string | null;
  subject?: string | null;
  from?: { user?: { id?: string; displayName?: string } };
  body?: { content?: string; contentType?: string };
  attachments?: Array<{ id?: string; contentType?: string; name?: string | null }>;
}

/**
 * Microsoft Teams API client.
 *
 * Reads go through Microsoft Graph with app-only (client credentials) tokens
 * scoped to the customer tenant. Writes (messages) go through the Bot
 * Framework connector, because Graph does not allow app-only message sends.
 */
@Injectable()
export class TeamsApiService {
  private readonly logger = new Logger(TeamsApiService.name);
  private readonly appId: string;
  private readonly appSecret: string;

  /** key: tenantId (or 'botframework') → cached token */
  private readonly tokenCache = new Map<string, CachedToken>();
  private readonly tenantCache = new Map<string, { record: TenantRecord; cachedAt: number }>();
  private readonly TENANT_CACHE_TTL_MS = 5 * 60 * 1000;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
  ) {
    this.appId = this.configService.get<string>('TEAMS_APP_ID') ?? '';
    this.appSecret = this.configService.get<string>('TEAMS_APP_SECRET') ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.appId && this.appSecret);
  }

  clearCache(organizationId: string): void {
    this.tenantCache.delete(organizationId);
  }

  async getTenantRecord(organizationId: string): Promise<TenantRecord | null> {
    const cached = this.tenantCache.get(organizationId);
    if (cached && Date.now() - cached.cachedAt < this.TENANT_CACHE_TTL_MS) {
      return cached.record;
    }

    const [tenant] = await this.drizzle.db
      .select({
        id: teamsTenants.id,
        tenantId: teamsTenants.tenantId,
        tenantName: teamsTenants.tenantName,
        serviceUrl: teamsTenants.serviceUrl,
        botId: teamsTenants.botId,
        organizationId: teamsTenants.organizationId,
        createdAt: teamsTenants.createdAt,
      })
      .from(teamsTenants)
      .where(eq(teamsTenants.organizationId, organizationId))
      .limit(1);

    if (!tenant) return null;
    this.tenantCache.set(organizationId, { record: tenant, cachedAt: Date.now() });
    return tenant;
  }

  async getTenantConnectionStatus(
    organizationId: string,
  ): Promise<TeamsTenantConnectionStatus | null> {
    const tenant = await this.getTenantRecord(organizationId);
    if (!tenant) return null;

    const warnings: string[] = [];
    if (!tenant.serviceUrl) {
      warnings.push(
        'The Collabute bot has not been installed in any team yet. Install the Teams app to enable messaging.',
      );
    }

    return {
      tenantRecordId: tenant.id,
      tenantId: tenant.tenantId,
      tenantName: tenant.tenantName,
      installedAt: tenant.createdAt,
      botInstalled: Boolean(tenant.serviceUrl),
      warnings,
    };
  }

  // ── Graph reads ──────────────────────────────────────────────────────────

  async listTeams(organizationId: string): Promise<TeamsTeam[]> {
    const tenant = await this.requireTenant(organizationId);
    const data = await this.graphGet<GraphListResponse<Record<string, unknown>>>(
      tenant.tenantId,
      `/groups?$filter=resourceProvisioningOptions/Any(x:x eq 'Team')&$select=id,displayName,description&$top=100`,
    );

    return data.value.map((group) => ({
      id: String(group.id),
      name: String(group.displayName ?? ''),
      description: typeof group.description === 'string' ? group.description : undefined,
    }));
  }

  async listChannels(organizationId: string, teamId?: string): Promise<TeamsChannel[]> {
    const tenant = await this.requireTenant(organizationId);
    const teams = teamId
      ? [{ id: teamId, name: '' }]
      : await this.listTeams(organizationId).catch(() => []);

    const installedChannels = await this.drizzle.db
      .select({ channelId: teamsChannels.channelId })
      .from(teamsChannels)
      .where(
        and(eq(teamsChannels.tenantRecordId, tenant.id), eq(teamsChannels.appInstalled, true)),
      );
    const installedSet = new Set(installedChannels.map((c) => c.channelId));

    const channels: TeamsChannel[] = [];
    for (const team of teams) {
      try {
        const data = await this.graphGet<GraphListResponse<Record<string, unknown>>>(
          tenant.tenantId,
          `/teams/${encodeURIComponent(team.id)}/channels?$select=id,displayName,membershipType`,
        );
        for (const channel of data.value) {
          const channelId = String(channel.id);
          channels.push({
            id: channelId,
            teamId: team.id,
            teamName: team.name || undefined,
            name: String(channel.displayName ?? ''),
            channelType: this.normalizeChannelType(channel.membershipType),
            appInstalled: installedSet.has(channelId),
          });
        }
      } catch (error) {
        this.logger.warn(
          `Failed listing channels for team ${team.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }

    return channels;
  }

  async getChannelInfo(
    organizationId: string,
    teamId: string,
    channelId: string,
  ): Promise<TeamsChannel | null> {
    const tenant = await this.requireTenant(organizationId);
    try {
      const channel = await this.graphGet<Record<string, unknown>>(
        tenant.tenantId,
        `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}`,
      );
      const [installed] = await this.drizzle.db
        .select({ id: teamsChannels.id })
        .from(teamsChannels)
        .where(
          and(
            eq(teamsChannels.tenantRecordId, tenant.id),
            eq(teamsChannels.channelId, channelId),
            eq(teamsChannels.appInstalled, true),
          ),
        )
        .limit(1);

      return {
        id: String(channel.id),
        teamId,
        name: String(channel.displayName ?? ''),
        channelType: this.normalizeChannelType(channel.membershipType),
        appInstalled: Boolean(installed),
      };
    } catch {
      return null;
    }
  }

  async listUsers(organizationId: string, limit = 100): Promise<TeamsUser[]> {
    const tenant = await this.requireTenant(organizationId);
    const data = await this.graphGet<GraphListResponse<Record<string, unknown>>>(
      tenant.tenantId,
      `/users?$select=id,displayName,mail,userPrincipalName&$top=${Math.min(limit, 999)}`,
    );

    return data.value.map((user) => this.mapGraphUser(user));
  }

  async getUserInfo(organizationId: string, aadUserId: string): Promise<TeamsUser | null> {
    const tenant = await this.requireTenant(organizationId);
    try {
      const user = await this.graphGet<Record<string, unknown>>(
        tenant.tenantId,
        `/users/${encodeURIComponent(aadUserId)}?$select=id,displayName,mail,userPrincipalName`,
      );
      return this.mapGraphUser(user);
    } catch {
      return null;
    }
  }

  async getChannelMessages(
    organizationId: string,
    teamId: string,
    channelId: string,
    limit = 20,
  ): Promise<TeamsMessage[]> {
    const tenant = await this.requireTenant(organizationId);
    const data = await this.graphGet<GraphListResponse<GraphChatMessage>>(
      tenant.tenantId,
      `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages?$top=${Math.min(limit, 50)}`,
    );

    return data.value
      // Drop Teams system posts ("X added Y", "channel renamed", …) and tombstones
      // for deleted messages — they otherwise reached the agent as blank-text rows
      // and made active channels look empty.
      .filter((message) => this.isHumanMessage(message))
      .map((message) => this.mapGraphMessage(message, teamId, channelId));
  }

  async getMessageReplies(
    organizationId: string,
    teamId: string,
    channelId: string,
    messageId: string,
    limit = 50,
  ): Promise<TeamsMessage[]> {
    const tenant = await this.requireTenant(organizationId);
    const data = await this.graphGet<GraphListResponse<GraphChatMessage>>(
      tenant.tenantId,
      `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/replies?$top=${Math.min(limit, 50)}`,
    );

    return data.value.map((message) => this.mapGraphMessage(message, teamId, channelId));
  }

  // ── Bot Framework writes ─────────────────────────────────────────────────

  /**
   * Post a message to a channel as the bot. Returns the new thread's
   * activity/message ID, or null on failure.
   */
  async sendChannelMessage(
    organizationId: string,
    channelId: string,
    text: string,
    options: { card?: Record<string, unknown>; replyToId?: string } = {},
  ): Promise<string | null> {
    const tenant = await this.requireTenant(organizationId);
    const serviceUrl = this.requireServiceUrl(tenant);
    const token = await this.getBotToken();
    const activity = this.buildActivity(text, options.card);

    if (options.replyToId) {
      // Reply within an existing thread.
      const conversationId = `${channelId};messageid=${options.replyToId}`;
      const result = await this.botPost<{ id?: string }>(
        `${serviceUrl}/v3/conversations/${encodeURIComponent(conversationId)}/activities`,
        token,
        activity,
      );
      return result?.id ?? null;
    }

    // Start a new thread in the channel.
    const result = await this.botPost<{ id?: string; activityId?: string }>(
      `${serviceUrl}/v3/conversations`,
      token,
      {
        isGroup: true,
        channelData: { channel: { id: channelId } },
        activity,
      },
    );
    return result?.activityId ?? result?.id ?? null;
  }

  /**
   * Send a 1:1 (personal) message to a tenant user as the bot.
   * The user must have the Collabute app available in their tenant scope.
   */
  async sendDirectMessage(
    organizationId: string,
    aadUserId: string,
    text: string,
    options: { card?: Record<string, unknown> } = {},
  ): Promise<{ messageId: string; conversationId: string } | null> {
    const tenant = await this.requireTenant(organizationId);
    const serviceUrl = this.requireServiceUrl(tenant);
    const token = await this.getBotToken();

    const conversation = await this.botPost<{ id?: string }>(
      `${serviceUrl}/v3/conversations`,
      token,
      {
        bot: { id: `28:${this.appId}` },
        members: [{ id: aadUserId }],
        tenantId: tenant.tenantId,
        isGroup: false,
      },
    );

    if (!conversation?.id) {
      this.logger.warn(`Failed creating personal conversation with user ${aadUserId}`);
      return null;
    }

    const activity = this.buildActivity(text, options.card);
    const result = await this.botPost<{ id?: string }>(
      `${serviceUrl}/v3/conversations/${encodeURIComponent(conversation.id)}/activities`,
      token,
      activity,
    );

    if (!result?.id) return null;
    return { messageId: result.id, conversationId: conversation.id };
  }

  // ── Token + HTTP helpers ─────────────────────────────────────────────────

  async getGraphToken(tenantId: string): Promise<string> {
    return this.getToken(tenantId, GRAPH_SCOPE);
  }

  async getBotToken(): Promise<string> {
    return this.getToken('botframework.com', BOT_FRAMEWORK_SCOPE);
  }

  private async getToken(tenantId: string, scope: string): Promise<string> {
    const cacheKey = `${tenantId}:${scope}`;
    const cached = this.tokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() + 60_000) {
      return cached.token;
    }

    const response = await fetch(`${LOGIN_BASE}/${tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.appId,
        client_secret: this.appSecret,
        scope,
      }),
    });

    const data = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
      error_description?: string;
    };

    if (!response.ok || !data.access_token) {
      throw new BadRequestException(
        `Microsoft token acquisition failed: ${data.error_description ?? response.status}`,
      );
    }

    this.tokenCache.set(cacheKey, {
      token: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    });
    return data.access_token;
  }

  private async graphGet<T>(tenantId: string, path: string, retried = false): Promise<T> {
    const token = await this.getGraphToken(tenantId);
    const response = await fetch(`${GRAPH_BASE}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (response.status === 429 && !retried) {
      const retryAfter = Number(response.headers.get('retry-after') ?? '2');
      await this.sleep(Math.min(retryAfter, 10) * 1000);
      return this.graphGet<T>(tenantId, path, true);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Graph request ${path} failed: ${response.status} ${body.slice(0, 300)}`);
    }

    return (await response.json()) as T;
  }

  private async botPost<T>(
    url: string,
    token: string,
    body: Record<string, unknown>,
    retried = false,
  ): Promise<T | null> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (response.status === 429 && !retried) {
      const retryAfter = Number(response.headers.get('retry-after') ?? '2');
      await this.sleep(Math.min(retryAfter, 10) * 1000);
      return this.botPost<T>(url, token, body, true);
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      this.logger.warn(`Bot Framework request failed: ${response.status} ${text.slice(0, 300)}`);
      return null;
    }

    return (await response.json().catch(() => null)) as T | null;
  }

  private buildActivity(
    text: string,
    card?: Record<string, unknown>,
  ): Record<string, unknown> {
    if (card) {
      return {
        type: 'message',
        attachments: [
          {
            contentType: 'application/vnd.microsoft.card.adaptive',
            content: card,
          },
        ],
      };
    }
    return { type: 'message', text, textFormat: 'markdown' };
  }

  private requireTenant(organizationId: string): Promise<TenantRecord> {
    return this.getTenantRecord(organizationId).then((tenant) => {
      if (!tenant) {
        throw new BadRequestException('No Microsoft Teams tenant connected');
      }
      return tenant;
    });
  }

  private requireServiceUrl(tenant: TenantRecord): string {
    if (!tenant.serviceUrl) {
      throw new BadRequestException(
        'The Collabute Teams app has not been installed in any team yet',
      );
    }
    return tenant.serviceUrl.replace(/\/$/, '');
  }

  private normalizeChannelType(membershipType: unknown): 'standard' | 'private' | 'shared' {
    if (membershipType === 'private') return 'private';
    if (membershipType === 'shared') return 'shared';
    return 'standard';
  }

  private mapGraphUser(user: Record<string, unknown>): TeamsUser {
    return {
      id: String(user.id),
      displayName: String(user.displayName ?? ''),
      email:
        typeof user.mail === 'string'
          ? user.mail
          : typeof user.userPrincipalName === 'string'
            ? user.userPrincipalName
            : undefined,
      userPrincipalName:
        typeof user.userPrincipalName === 'string' ? user.userPrincipalName : undefined,
    };
  }

  private mapGraphMessage(
    message: GraphChatMessage,
    teamId: string,
    channelId: string,
  ): TeamsMessage {
    return {
      id: message.id,
      text: this.extractMessageText(message),
      userId: message.from?.user?.id,
      userName: message.from?.user?.displayName,
      teamId,
      channelId,
      replyToId: message.replyToId,
      createdAt: message.createdDateTime ?? new Date().toISOString(),
    };
  }

  /**
   * True for real user posts. Filters out system event messages (joins, renames,
   * app installs) and deleted-message tombstones, both of which carry no body.
   */
  private isHumanMessage(message: GraphChatMessage): boolean {
    if (message.deletedDateTime) {
      return false;
    }
    return message.messageType === undefined || message.messageType === 'message';
  }

  /**
   * Best-effort human-readable text. Falls back to the subject and a summary of
   * attachments when the HTML body is empty (e.g. file/image-only posts) so the
   * agent sees "[shared: design.fig]" instead of an empty string.
   */
  private extractMessageText(message: GraphChatMessage): string {
    const body = this.stripHtml(message.body?.content ?? '');
    if (body) {
      return body;
    }

    const parts: string[] = [];
    const subject = this.stripHtml(message.subject ?? '');
    if (subject) {
      parts.push(subject);
    }
    if (message.attachments?.length) {
      const names = message.attachments
        .map((attachment) => attachment.name?.trim())
        .filter((name): name is string => Boolean(name));
      parts.push(
        names.length
          ? `[shared: ${names.join(', ')}]`
          : `[shared ${message.attachments.length} attachment(s)]`,
      );
    }
    return parts.join(' ').trim();
  }

  private stripHtml(content: string): string {
    return content
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
