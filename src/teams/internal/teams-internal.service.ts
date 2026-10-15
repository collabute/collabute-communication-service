import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, ilike } from 'drizzle-orm';
import { DrizzleService, teamsChannels, teamsIdentities, teamsMessageBuffer } from '../../database';
import { TeamsApiService } from '../teams-api.service';
import type { TeamsChannel, TeamsMessage, TeamsUser } from '../teams.types';

export type TeamsDirectMessageResult =
  | { delivered: true; conversationId: string; messageId?: string }
  | { delivered: false; reason: 'no_identity' | 'send_failed'; error?: string };

/**
 * Internal Teams data access for Meeting Service AI tools.
 * Mirrors SlackInternalService: live Graph reads with a buffered-message
 * fallback for search (Graph search needs delegated auth).
 */
@Injectable()
export class TeamsInternalService {
  private readonly logger = new Logger(TeamsInternalService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly teamsApi: TeamsApiService,
  ) {}

  async getConnectionStatus(organizationId: string): Promise<{
    connected: boolean;
    tenantName: string | null;
    tenantId: string | null;
    botInstalled: boolean;
  }> {
    const status = await this.teamsApi.getTenantConnectionStatus(organizationId);
    if (!status) {
      return { connected: false, tenantName: null, tenantId: null, botInstalled: false };
    }
    return {
      connected: true,
      tenantName: status.tenantName,
      tenantId: status.tenantId,
      botInstalled: status.botInstalled,
    };
  }

  async getConversations(
    organizationId: string,
    teamId: string,
    channelId: string,
    limit: number,
  ): Promise<{ messages: TeamsMessage[]; error?: string }> {
    const resolved = await this.resolveTeamAndChannel(organizationId, teamId, channelId);
    try {
      const messages = await this.teamsApi.getChannelMessages(
        organizationId,
        resolved.teamId,
        resolved.channelId,
        limit,
      );
      return { messages };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`getConversations failed for org ${organizationId}: ${message}`);
      return {
        messages: [],
        error:
          'Could not read that Teams channel. Call listTeamsChannels to get the exact teamId and channelId, then retry.',
      };
    }
  }

  /**
   * Search messages. Graph message search requires delegated permissions, so
   * this searches the monitored-message buffer (same data the batch AI sees).
   */
  async searchMessages(
    organizationId: string,
    query: string,
    options: { channelId?: string; limit?: number } = {},
  ): Promise<{ messages: TeamsMessage[]; total: number }> {
    const tenant = await this.teamsApi.getTenantRecord(organizationId);
    if (!tenant) {
      return { messages: [], total: 0 };
    }

    const conditions = [
      eq(teamsMessageBuffer.tenantRecordId, tenant.id),
      ilike(teamsMessageBuffer.text, `%${query}%`),
    ];
    if (options.channelId) {
      conditions.push(eq(teamsMessageBuffer.channelId, options.channelId));
    }

    const rows = await this.drizzle.db
      .select()
      .from(teamsMessageBuffer)
      .where(and(...conditions))
      .orderBy(desc(teamsMessageBuffer.createdAt))
      .limit(options.limit ?? 20);

    return {
      messages: rows.map((row) => ({
        id: row.messageId,
        text: row.text,
        userId: row.aadUserId,
        teamId: row.teamId ?? undefined,
        channelId: row.channelId,
        replyToId: row.replyToId ?? undefined,
        createdAt: row.createdAt.toISOString(),
      })),
      total: rows.length,
    };
  }

  async listChannels(organizationId: string): Promise<{ channels: TeamsChannel[] }> {
    const tenant = await this.teamsApi.getTenantRecord(organizationId);
    if (!tenant) {
      return { channels: [] };
    }

    // Enumerate the full tenant channel set live from Graph — the same view the
    // desktop UI shows. The `teamsChannels` cache is seeded only as a side effect
    // of bot installs and channel-monitor creation, so it is NOT a complete mirror
    // of the tenant; preferring it left the AI agent blind to every channel that
    // had not been explicitly monitored. `teamsApi.listChannels` already annotates
    // `appInstalled` from the cache, so the live list is strictly more informative.
    const live = await this.teamsApi.listChannels(organizationId).catch((error: unknown) => {
      this.logger.warn(
        `Live Teams channel listing failed for org ${organizationId}, falling back to cache: ${
          error instanceof Error ? error.message : error
        }`,
      );
      return [] as TeamsChannel[];
    });

    const cached = await this.drizzle.db
      .select()
      .from(teamsChannels)
      .where(eq(teamsChannels.tenantRecordId, tenant.id));
    const cachedChannels: TeamsChannel[] = cached.map((channel) => ({
      id: channel.channelId,
      teamId: channel.teamId,
      teamName: channel.teamName ?? undefined,
      name: channel.channelName,
      channelType: channel.channelType as TeamsChannel['channelType'],
      appInstalled: channel.appInstalled,
    }));

    // Graph unavailable: the cache is the best we have.
    if (live.length === 0) {
      return { channels: cachedChannels };
    }

    // Union live ∪ cache so we never regress below previously-known channels
    // (e.g. private/shared channels surfaced via bot events but not Graph listing).
    const liveIds = new Set(live.map((channel) => channel.id));
    const extras = cachedChannels.filter((channel) => !liveIds.has(channel.id));
    return { channels: [...live, ...extras] };
  }

  async getChannelInfo(
    organizationId: string,
    teamId: string,
    channelId: string,
  ): Promise<{ channel: TeamsChannel | null }> {
    const channel = await this.teamsApi.getChannelInfo(organizationId, teamId, channelId);
    return { channel };
  }

  async listUsers(organizationId: string, limit: number): Promise<{ users: TeamsUser[] }> {
    const users = await this.teamsApi.listUsers(organizationId, limit);
    return { users };
  }

  async getUserInfo(organizationId: string, userId: string): Promise<{ user: TeamsUser | null }> {
    const user = await this.teamsApi.getUserInfo(organizationId, userId);
    return { user };
  }

  async getThreadReplies(
    organizationId: string,
    teamId: string,
    channelId: string,
    messageId: string,
    limit: number,
  ): Promise<{ messages: TeamsMessage[]; error?: string }> {
    const resolved = await this.resolveTeamAndChannel(organizationId, teamId, channelId);
    try {
      const messages = await this.teamsApi.getMessageReplies(
        organizationId,
        resolved.teamId,
        resolved.channelId,
        messageId,
        limit,
      );
      return { messages };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`getThreadReplies failed for org ${organizationId}: ${message}`);
      return {
        messages: [],
        error:
          'Could not read that Teams thread. Call listTeamsChannels to get the exact teamId and channelId, then retry.',
      };
    }
  }

  private static readonly GUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /**
   * The AI agent sometimes passes a team/channel *name* (e.g. "Collabute"/"General")
   * instead of the GUID/channel id. Microsoft Graph requires a GUID teamId, so when
   * the teamId is not already a GUID, resolve names -> ids via the live channel list.
   * Falls back to the given values when no match is found.
   */
  private async resolveTeamAndChannel(
    organizationId: string,
    teamId: string,
    channelId: string,
  ): Promise<{ teamId: string; channelId: string }> {
    if (TeamsInternalService.GUID_RE.test(teamId)) {
      return { teamId, channelId };
    }
    const channels = await this.listChannels(organizationId)
      .then((result) => result.channels)
      .catch(() => [] as TeamsChannel[]);
    const wantedTeam = teamId.toLowerCase();
    const wantedChannel = channelId.toLowerCase();
    const match =
      channels.find(
        (channel) =>
          (channel.teamId === teamId || (channel.teamName ?? '').toLowerCase() === wantedTeam) &&
          (channel.id === channelId || channel.name.toLowerCase() === wantedChannel),
      ) ??
      channels.find(
        (channel) => channel.id === channelId || channel.name.toLowerCase() === wantedChannel,
      );
    if (match) {
      this.logger.log(
        `Resolved Teams name->id: team "${teamId}"/channel "${channelId}" -> ${match.teamId}/${match.id}`,
      );
      return { teamId: match.teamId, channelId: match.id };
    }
    return { teamId, channelId };
  }

  async sendMessage(
    organizationId: string,
    channelId: string,
    text: string,
    replyToId?: string,
  ): Promise<{ messageId: string | null }> {
    const messageId = await this.teamsApi.sendChannelMessage(organizationId, channelId, text, {
      replyToId,
    });
    this.logger.log(`Internal Teams message sent to channel ${channelId}`);
    return { messageId };
  }

  /**
   * Resolve a Collabute userId to their Teams identity within the org's tenant and
   * send a 1:1 message. Returns { delivered: false, reason: 'no_identity' } (not an
   * error) when the user has no Teams identity mapping in the tenant.
   */
  async sendDirectMessageToUser(
    organizationId: string,
    userId: string,
    text: string,
    card?: Record<string, unknown>,
  ): Promise<TeamsDirectMessageResult> {
    const tenant = await this.teamsApi.getTenantRecord(organizationId);
    if (!tenant) {
      this.logger.warn('Teams DM skipped: no tenant for organization', {
        organizationId,
        userId,
      });
      return { delivered: false, reason: 'no_identity' };
    }

    const [identity] = await this.drizzle.db
      .select({ aadUserId: teamsIdentities.aadUserId })
      .from(teamsIdentities)
      .where(and(eq(teamsIdentities.userId, userId), eq(teamsIdentities.tenantRecordId, tenant.id)))
      .limit(1);

    if (!identity) {
      this.logger.log('Teams DM skipped: no identity mapping for user', {
        organizationId,
        userId,
      });
      return { delivered: false, reason: 'no_identity' };
    }

    return this.deliverDirectMessage(organizationId, identity.aadUserId, text, card);
  }

  /**
   * Send a 1:1 message to a Teams user by their Microsoft (AAD) id, for people
   * found in the tenant's directory who may not have a Collabute account.
   * Teams only lets the bot open a chat with someone who has the app.
   */
  async sendDirectMessageToAadUser(
    organizationId: string,
    aadUserId: string,
    text: string,
    card?: Record<string, unknown>,
  ): Promise<TeamsDirectMessageResult> {
    return this.deliverDirectMessage(organizationId, aadUserId, text, card);
  }

  private async deliverDirectMessage(
    organizationId: string,
    aadUserId: string,
    text: string,
    card?: Record<string, unknown>,
  ): Promise<TeamsDirectMessageResult> {
    try {
      const result = await this.teamsApi.sendDirectMessage(
        organizationId,
        aadUserId,
        text,
        card ? { card } : undefined,
      );

      if (!result) {
        return {
          delivered: false,
          reason: 'send_failed',
          error: 'Teams would not open a chat with them. They may need to add the Collabute app.',
        };
      }

      this.logger.log(`Internal Teams DM sent to ${aadUserId}`);
      return {
        delivered: true,
        conversationId: result.conversationId,
        messageId: result.messageId,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error('Failed to send Teams DM', { organizationId, aadUserId, message });
      return { delivered: false, reason: 'send_failed', error: message };
    }
  }
}
