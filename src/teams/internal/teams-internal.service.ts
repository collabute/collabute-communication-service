import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, ilike } from 'drizzle-orm';
import { DrizzleService, teamsChannels, teamsMessageBuffer } from '../../database';
import { TeamsApiService } from '../teams-api.service';
import type { TeamsChannel, TeamsMessage, TeamsUser } from '../teams.types';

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

    // Prefer the synced cache (fast, includes appInstalled); fall back to Graph.
    const cached = await this.drizzle.db
      .select()
      .from(teamsChannels)
      .where(eq(teamsChannels.tenantRecordId, tenant.id));

    if (cached.length > 0) {
      return {
        channels: cached.map((channel) => ({
          id: channel.channelId,
          teamId: channel.teamId,
          teamName: channel.teamName ?? undefined,
          name: channel.channelName,
          channelType: channel.channelType as TeamsChannel['channelType'],
          appInstalled: channel.appInstalled,
        })),
      };
    }

    const live = await this.teamsApi.listChannels(organizationId).catch(() => []);
    return { channels: live };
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
}
