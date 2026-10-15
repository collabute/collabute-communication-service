import {
  Injectable,
  Logger,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { WebClient } from '@slack/web-api';
import { eq } from 'drizzle-orm';
import { TokenEncryptionService } from '../common';
import { DrizzleService, slackWorkspaces } from '../database';
import { SlackRateLimiterService } from './slack-rate-limiter.service';
import { SlackErrorTrackerService } from './slack-error-tracker.service';
import { withRetry, type SlackApiError } from './slack-retry.util';
import type {
  SlackUser,
  SlackChannel,
  SlackChannelInfo,
  SlackMessage,
  SlackSearchResult,
  SlackWorkspaceConnectionStatus,
} from './slack.types';
import {
  buildChannelAccessWarnings,
  CHANNEL_ACCESS_UNVERIFIED_WARNING,
  deriveChannelAccessCapabilities,
  type SlackChannelAccessCapabilities,
  parseSlackScopeString,
} from './slack-channel-access.util';

interface CachedSlackClient {
  client: WebClient;
  tokenFromDb: string;
  cachedAtMs: number;
  workspaceId: string;
}

type SlackWorkspaceRecord = typeof slackWorkspaces.$inferSelect;

const CACHE_TTL_FIVE_MINUTES_MS = 5 * 60 * 1000;

function extractSlackErrorDetails(error: unknown): string {
  if (error instanceof Error) {
    const slackError = error as SlackApiError;
    const apiError = slackError.data?.error ?? slackError.code;
    return apiError ? `${slackError.message} (${apiError})` : slackError.message;
  }
  return 'Unknown Slack API error';
}

function isMissingScopeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const slackError = error as SlackApiError;
  const apiError = slackError.data?.error ?? slackError.code;
  return apiError === 'missing_scope' || error.message.includes('missing_scope');
}

interface SendMessageOptions {
  blocks?: Record<string, unknown>[];
  threadTs?: string;
  replyBroadcast?: boolean;
}

@Injectable()
export class SlackApiService {
  private readonly logger = new Logger(SlackApiService.name);
  private readonly clientCache = new Map<string, CachedSlackClient>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly rateLimiter: SlackRateLimiterService,
    private readonly errorTracker: SlackErrorTrackerService,
  ) {}

  /**
   * Execute a Slack API call with rate limiting, retry logic, and error tracking
   */
  private async executeWithRateLimitAndRetry<T>(
    workspaceId: string,
    operationName: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    // Acquire rate limit token (wait up to 30s)
    const acquired = await this.rateLimiter.acquireWithWait(workspaceId);
    if (!acquired) {
      const error = new InternalServerErrorException(
        `Rate limit exceeded for Slack API: ${operationName}`,
      );
      this.errorTracker.trackError(workspaceId, operationName, error);
      throw error;
    }

    try {
      return await withRetry(operation, {
        logger: this.logger,
        operationName,
        onRetryAfter: (seconds) => {
          this.rateLimiter.setRetryAfter(workspaceId, seconds);
        },
      });
    } catch (error) {
      // Track the error for monitoring
      this.errorTracker.trackError(workspaceId, operationName, error);
      throw error;
    }
  }

  /**
   * Get workspace health status (for monitoring endpoints)
   */
  getWorkspaceHealth(workspaceId: string): {
    rateLimitStatus: {
      tokens: number;
      isRateLimited: boolean;
      retryAfterMs: number | null;
    };
    errorHealth: { healthy: boolean; reason?: string };
  } {
    return {
      rateLimitStatus: this.rateLimiter.getBucketState(workspaceId),
      errorHealth: this.errorTracker.isWorkspaceHealthy(workspaceId),
    };
  }

  private async getWorkspaceByOrganizationId(
    organizationId: string,
  ): Promise<SlackWorkspaceRecord | null> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    return workspace ?? null;
  }

  private normalizeWorkspaceCapabilities(
    workspace: Pick<SlackWorkspaceRecord, 'canReadPublicChannels' | 'canReadPrivateChannels'>,
  ): SlackChannelAccessCapabilities | null {
    if (workspace.canReadPublicChannels === null || workspace.canReadPrivateChannels === null) {
      return null;
    }

    return {
      canReadPublicChannels: workspace.canReadPublicChannels,
      canReadPrivateChannels: workspace.canReadPrivateChannels,
    };
  }

  private async persistWorkspaceChannelAccessCapabilities(
    workspace: SlackWorkspaceRecord,
    capabilities: SlackChannelAccessCapabilities,
    options?: {
      grantedBotScopes?: string[] | null;
      source?: 'oauth' | 'auth_test_headers' | 'channel_probe';
    },
  ): Promise<void> {
    const grantedBotScopes =
      options?.grantedBotScopes === undefined
        ? workspace.grantedBotScopes
        : options.grantedBotScopes;

    await this.drizzle.db
      .update(slackWorkspaces)
      .set({
        grantedBotScopes,
        canReadPublicChannels: capabilities.canReadPublicChannels,
        canReadPrivateChannels: capabilities.canReadPrivateChannels,
        capabilitiesSyncedAt: new Date(),
      })
      .where(eq(slackWorkspaces.id, workspace.id));

    const firstSync =
      workspace.canReadPublicChannels === null || workspace.canReadPrivateChannels === null;
    const privateChannelDowngraded =
      workspace.canReadPrivateChannels !== false && !capabilities.canReadPrivateChannels;

    if (firstSync || privateChannelDowngraded) {
      const logContext = {
        workspaceId: workspace.id,
        organizationId: workspace.organizationId,
        source: options?.source ?? 'channel_probe',
        canReadPublicChannels: capabilities.canReadPublicChannels,
        canReadPrivateChannels: capabilities.canReadPrivateChannels,
      };

      if (!capabilities.canReadPublicChannels) {
        this.logger.warn('Slack workspace channel access unavailable', logContext);
      } else if (!capabilities.canReadPrivateChannels) {
        this.logger.warn('Slack workspace classified as public-channel-only', logContext);
      } else {
        this.logger.log('Slack workspace channel access synced', logContext);
      }
    }
  }

  private async readBotScopesFromAuthTest(accessToken: string): Promise<string[] | null> {
    try {
      const response = await fetch('https://slack.com/api/auth.test', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });

      const payload = (await response.json().catch(() => null)) as { ok?: boolean } | null;
      if (!response.ok || payload?.ok !== true) {
        return null;
      }

      return parseSlackScopeString(response.headers.get('x-oauth-scopes')) ?? null;
    } catch (error) {
      this.logger.debug(`Slack auth.test scope sync failed: ${extractSlackErrorDetails(error)}`);
      return null;
    }
  }

  private async syncLegacyWorkspaceChannelAccessCapabilities(
    workspace: SlackWorkspaceRecord,
  ): Promise<SlackChannelAccessCapabilities> {
    const accessToken = this.tokenEncryption.decrypt(workspace.accessToken);
    const scopesFromHeaders = await this.readBotScopesFromAuthTest(accessToken);

    if (scopesFromHeaders) {
      const capabilities = deriveChannelAccessCapabilities(scopesFromHeaders);
      await this.persistWorkspaceChannelAccessCapabilities(workspace, capabilities, {
        grantedBotScopes: scopesFromHeaders,
        source: 'auth_test_headers',
      });
      return capabilities;
    }

    const { client, workspaceId } = await this.getClientForOrg(workspace.organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'conversations.list.capability_probe',
        () =>
          client.conversations.list({
            types: 'public_channel,private_channel',
            exclude_archived: true,
            limit: 1,
          }),
      );

      if (!result.ok) {
        throw new BadRequestException('Slack API returned empty channel list');
      }

      // Slack may return success for a mixed-type probe even without groups:read,
      // silently omitting private channels. Check actual results to confirm private channel access.
      const hasPrivateChannel = (result.channels ?? []).some((ch) => ch.is_private === true);
      const capabilities = {
        canReadPublicChannels: true,
        canReadPrivateChannels: hasPrivateChannel,
      };
      await this.persistWorkspaceChannelAccessCapabilities(workspace, capabilities, {
        source: 'channel_probe',
      });
      return capabilities;
    } catch (error) {
      if (!isMissingScopeError(error)) {
        throw error;
      }

      try {
        const publicOnlyResult = await this.executeWithRateLimitAndRetry(
          workspaceId,
          'conversations.list.public_only_capability_probe',
          () =>
            client.conversations.list({
              types: 'public_channel',
              exclude_archived: true,
              limit: 1,
            }),
        );

        if (!publicOnlyResult.ok) {
          throw new BadRequestException('Slack API returned empty channel list');
        }

        const capabilities = { canReadPublicChannels: true, canReadPrivateChannels: false };
        await this.persistWorkspaceChannelAccessCapabilities(workspace, capabilities, {
          source: 'channel_probe',
        });
        return capabilities;
      } catch (publicOnlyError) {
        if (!isMissingScopeError(publicOnlyError)) {
          throw publicOnlyError;
        }

        const capabilities = { canReadPublicChannels: false, canReadPrivateChannels: false };
        await this.persistWorkspaceChannelAccessCapabilities(workspace, capabilities, {
          source: 'channel_probe',
        });
        return capabilities;
      }
    }
  }

  private async ensureWorkspaceChannelAccessCapabilities(
    workspace: SlackWorkspaceRecord,
  ): Promise<SlackChannelAccessCapabilities> {
    const existingCapabilities = this.normalizeWorkspaceCapabilities(workspace);
    if (existingCapabilities) {
      return existingCapabilities;
    }

    return this.syncLegacyWorkspaceChannelAccessCapabilities(workspace);
  }

  async getWorkspaceConnectionStatus(
    organizationId: string,
  ): Promise<SlackWorkspaceConnectionStatus | null> {
    const workspace = await this.getWorkspaceByOrganizationId(organizationId);
    if (!workspace) {
      this.logger.warn('Slack status check found no workspace for organization', {
        organizationId,
      });
      return null;
    }

    let capabilities = this.normalizeWorkspaceCapabilities(workspace);
    this.logger.log('Slack status check loaded workspace', {
      organizationId,
      workspaceId: workspace.id,
      hasStoredCapabilities: Boolean(capabilities),
      hasGrantedBotScopes: Boolean(workspace.grantedBotScopes?.length),
    });

    if (!capabilities) {
      try {
        capabilities = await this.syncLegacyWorkspaceChannelAccessCapabilities(workspace);
      } catch (error) {
        const errorDetails = extractSlackErrorDetails(error);
        this.logger.warn('Failed to sync Slack workspace capabilities', {
          organizationId,
          workspaceId: workspace.id,
          error: errorDetails,
        });
        return {
          workspaceId: workspace.teamId,
          workspaceName: workspace.teamName,
          installedAt: workspace.createdAt,
          capabilities: null,
          warnings: [CHANNEL_ACCESS_UNVERIFIED_WARNING],
        };
      }
    }

    const warnings = buildChannelAccessWarnings(capabilities);
    this.logger.log('Slack status check resolved workspace capabilities', {
      organizationId,
      workspaceId: workspace.id,
      canReadPublicChannels: capabilities.canReadPublicChannels,
      canReadPrivateChannels: capabilities.canReadPrivateChannels,
      warningCount: warnings.length,
    });

    return {
      workspaceId: workspace.teamId,
      workspaceName: workspace.teamName,
      installedAt: workspace.createdAt,
      capabilities,
      warnings,
    };
  }

  async getClientForOrg(
    organizationId: string,
  ): Promise<{ client: WebClient; workspaceId: string }> {
    const cached = this.clientCache.get(organizationId);
    const now = Date.now();

    const workspace = await this.getWorkspaceByOrganizationId(organizationId);

    if (!workspace) {
      throw new BadRequestException('No Slack workspace connected');
    }

    const cacheStillValid =
      cached &&
      cached.tokenFromDb === workspace.accessToken &&
      now - cached.cachedAtMs < CACHE_TTL_FIVE_MINUTES_MS;

    if (cacheStillValid) {
      return { client: cached.client, workspaceId: cached.workspaceId };
    }

    const accessToken = this.tokenEncryption.decrypt(workspace.accessToken);
    const client = new WebClient(accessToken);

    this.clientCache.set(organizationId, {
      client,
      tokenFromDb: workspace.accessToken,
      cachedAtMs: now,
      workspaceId: workspace.id,
    });

    return { client, workspaceId: workspace.id };
  }

  async listUsers(organizationId: string): Promise<SlackUser[]> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'users.list', () =>
        client.users.list({}),
      );

      if (!result.ok || !result.members) {
        throw new BadRequestException('Slack API returned empty user list');
      }

      return result.members
        .filter((member) => !member.is_bot && !member.deleted)
        .map((member) => ({
          id: member.id ?? '',
          name: member.name ?? '',
          realName: member.real_name,
          email: member.profile?.email,
          isBot: member.is_bot ?? false,
          isDeleted: member.deleted ?? false,
          profile: member.profile
            ? {
                email: member.profile.email,
                displayName: member.profile.display_name,
                realName: member.profile.real_name,
                image72: member.profile.image_72,
              }
            : undefined,
        }));
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to list Slack users: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to list Slack users: ${errorDetails}`);
    }
  }

  async listChannels(
    organizationId: string,
    includePrivate: boolean = true,
  ): Promise<SlackChannel[]> {
    const workspace = await this.getWorkspaceByOrganizationId(organizationId);
    if (!workspace) {
      throw new BadRequestException('No Slack workspace connected');
    }

    try {
      const capabilities = await this.ensureWorkspaceChannelAccessCapabilities(workspace);
      if (!capabilities.canReadPublicChannels) {
        throw new BadRequestException(
          'Slack workspace is missing required channel read scopes (missing_scope)',
        );
      }

      const shouldIncludePrivate = includePrivate && capabilities.canReadPrivateChannels;
      const conversationTypes = shouldIncludePrivate
        ? 'public_channel,private_channel'
        : 'public_channel';
      const operationName = shouldIncludePrivate
        ? 'conversations.list'
        : 'conversations.list.public_only';

      const { client, workspaceId } = await this.getClientForOrg(organizationId);
      const result = await this.executeWithRateLimitAndRetry(workspaceId, operationName, () =>
        client.conversations.list({
          types: conversationTypes,
          exclude_archived: true,
        }),
      );

      if (!result.ok || !result.channels) {
        this.logger.warn('Slack channel list returned no usable channels payload', {
          organizationId,
          workspaceId,
          operationName,
          ok: Boolean(result.ok),
          hasChannelsPayload: Boolean(result.channels),
        });
        throw new BadRequestException('Slack API returned empty channel list');
      }

      this.logger.log('Slack channel list completed', {
        organizationId,
        workspaceId,
        operationName,
        channelCount: result.channels.length,
        includePrivateRequested: includePrivate,
        includePrivateUsed: shouldIncludePrivate,
      });

      return result.channels.map((channel) => ({
        id: channel.id ?? '',
        name: channel.name ?? '',
        isPrivate: channel.is_private ?? false,
        isMember: channel.is_member ?? false,
      }));
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to list Slack channels: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to list Slack channels: ${errorDetails}`);
    }
  }

  async sendMessage(
    organizationId: string,
    channelId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<string | null> {
    const posted = await this.postMessage(organizationId, channelId, text, options);
    return posted?.messageTs ?? null;
  }

  /**
   * Like sendMessage, but also returns the conversation Slack actually posted
   * to. Posting to a user id lands in the app's DM with them (a D… id).
   */
  async postMessage(
    organizationId: string,
    channelId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<{ channelId: string; messageTs: string } | null> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'chat.postMessage', () =>
        client.chat.postMessage({
          channel: channelId,
          text,
          ...(options?.blocks && { blocks: options.blocks }),
          ...(options?.threadTs && { thread_ts: options.threadTs }),
          ...(options?.replyBroadcast && {
            reply_broadcast: options.replyBroadcast,
          }),
        } as Parameters<typeof client.chat.postMessage>[0]),
      );

      if (!result.ok) {
        throw new BadRequestException(`Slack API rejected message to channel ${channelId}`);
      }

      return result.ts ? { channelId: result.channel ?? channelId, messageTs: result.ts } : null;
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to send Slack message to ${channelId}: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to send Slack message: ${errorDetails}`);
    }
  }

  /** A link to a sent message, or null if Slack won't give one. Never throws. */
  async getPermalink(
    organizationId: string,
    channelId: string,
    messageTs: string,
  ): Promise<string | null> {
    try {
      const { client, workspaceId } = await this.getClientForOrg(organizationId);
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'chat.getPermalink', () =>
        client.chat.getPermalink({ channel: channelId, message_ts: messageTs }),
      );
      return result.ok ? (result.permalink ?? null) : null;
    } catch (error) {
      this.logger.warn(
        `Could not get a permalink for ${channelId}/${messageTs}: ${extractSlackErrorDetails(error)}`,
      );
      return null;
    }
  }

  async sendEphemeralMessage(
    organizationId: string,
    channelId: string,
    userId: string,
    text: string,
    options?: {
      blocks?: Record<string, unknown>[];
    },
  ): Promise<void> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'chat.postEphemeral',
        () =>
          client.chat.postEphemeral({
            channel: channelId,
            text,
            user: userId,
            ...(options?.blocks && { blocks: options.blocks }),
          } as Parameters<typeof client.chat.postEphemeral>[0]),
      );

      if (!result.ok) {
        throw new BadRequestException(
          `Slack API rejected ephemeral message to channel ${channelId}`,
        );
      }
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to send Slack ephemeral message to ${channelId}: ${errorDetails}`);
      throw new InternalServerErrorException(
        `Failed to send Slack ephemeral message: ${errorDetails}`,
      );
    }
  }

  async sendDirectMessage(
    organizationId: string,
    slackUserId: string,
    text: string,
    options?: {
      blocks?: Record<string, unknown>[];
      threadTs?: string;
    },
  ): Promise<{ channelId: string; messageTs: string } | null> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      // Open DM channel (rate limited)
      const conversation = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'conversations.open',
        () => client.conversations.open({ users: slackUserId }),
      );

      if (!conversation.ok || !conversation.channel?.id) {
        throw new BadRequestException(`Failed to open DM channel with user ${slackUserId}`);
      }

      const channelId = conversation.channel.id;

      // Send message (rate limited)
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'chat.postMessage', () =>
        client.chat.postMessage({
          channel: channelId,
          text,
          ...(options?.blocks && { blocks: options.blocks }),
          ...(options?.threadTs && { thread_ts: options.threadTs }),
        } as Parameters<typeof client.chat.postMessage>[0]),
      );

      if (!result.ok) {
        throw new BadRequestException(`Slack API rejected DM to user ${slackUserId}`);
      }

      return result.ts ? { channelId, messageTs: result.ts } : null;
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to send Slack DM to ${slackUserId}: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to send Slack DM: ${errorDetails}`);
    }
  }

  async getUserInfo(organizationId: string, slackUserId: string): Promise<SlackUser | null> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'users.info', () =>
        client.users.info({ user: slackUserId }),
      );

      if (!result.ok || !result.user) {
        return null;
      }

      const user = result.user;
      return {
        id: user.id ?? '',
        name: user.name ?? '',
        realName: user.real_name,
        email: user.profile?.email,
        isBot: user.is_bot ?? false,
        isDeleted: user.deleted ?? false,
        profile: user.profile
          ? {
              email: user.profile.email,
              displayName: user.profile.display_name,
              realName: user.profile.real_name,
              image72: user.profile.image_72,
            }
          : undefined,
      };
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.warn(`Failed to get Slack user info for ${slackUserId}: ${errorDetails}`);
      return null;
    }
  }

  /**
   * Look up a Slack user by email address.
   */
  async lookupUserByEmail(organizationId: string, email: string): Promise<SlackUser | null> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'users.lookupByEmail',
        () => client.users.lookupByEmail({ email }),
      );

      if (!result.ok || !result.user) {
        return null;
      }

      const user = result.user;
      return {
        id: user.id ?? '',
        name: user.name ?? '',
        realName: user.real_name,
        email: user.profile?.email,
        isBot: user.is_bot ?? false,
        isDeleted: user.deleted ?? false,
        profile: user.profile
          ? {
              email: user.profile.email,
              displayName: user.profile.display_name,
              realName: user.profile.real_name,
              image72: user.profile.image_72,
            }
          : undefined,
      };
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      // users_not_found is expected when email doesn't exist in workspace
      if (!errorDetails.includes('users_not_found')) {
        this.logger.warn(`Failed to lookup Slack user by email ${email}: ${errorDetails}`);
      }
      return null;
    }
  }

  clearCache(organizationId: string): void {
    this.clientCache.delete(organizationId);
  }

  /**
   * Clear rate limiter state for a workspace (e.g., on reconnect)
   */
  clearRateLimitState(workspaceId: string): void {
    this.rateLimiter.clearWorkspace(workspaceId);
  }

  /**
   * Get rate limit status for monitoring
   */
  getRateLimitStatus(workspaceId: string): {
    tokens: number;
    isRateLimited: boolean;
    retryAfterMs: number | null;
  } {
    return this.rateLimiter.getBucketState(workspaceId);
  }

  async openModal(
    organizationId: string,
    triggerId: string,
    view: Record<string, unknown>,
  ): Promise<string | null> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'views.open', () =>
        client.views.open({
          trigger_id: triggerId,
          view: view as unknown as Parameters<typeof client.views.open>[0]['view'],
        }),
      );

      if (!result.ok) {
        throw new BadRequestException('Failed to open modal');
      }

      return (result.view as { id?: string })?.id ?? null;
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to open Slack modal: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to open modal: ${errorDetails}`);
    }
  }

  async updateModal(
    organizationId: string,
    viewId: string,
    view: Record<string, unknown>,
  ): Promise<void> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'views.update', () =>
        client.views.update({
          view_id: viewId,
          view: view as unknown as Parameters<typeof client.views.update>[0]['view'],
        }),
      );

      if (!result.ok) {
        throw new BadRequestException('Failed to update modal');
      }
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to update Slack modal: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to update modal: ${errorDetails}`);
    }
  }

  async getClientForTeam(teamId: string): Promise<{ client: WebClient; workspaceId: string }> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('Slack workspace not found');
    }

    return this.getClientForOrg(workspace.organizationId);
  }

  async getWorkspaceByTeamId(
    teamId: string,
  ): Promise<{ id: string; organizationId: string } | null> {
    const [workspace] = await this.drizzle.db
      .select({
        id: slackWorkspaces.id,
        organizationId: slackWorkspaces.organizationId,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    return workspace ?? null;
  }

  // ============================================================================
  // AI Agent Streaming Methods (Phase 7)
  // ============================================================================

  /**
   * Set the assistant thread status (e.g., "Thinking...", "Searching meetings...")
   */
  async setAssistantThreadStatus(
    organizationId: string,
    channelId: string,
    threadTs: string,
    status: string,
  ): Promise<void> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      await this.executeWithRateLimitAndRetry(workspaceId, 'assistant.threads.setStatus', () =>
        client.apiCall('assistant.threads.setStatus', {
          channel_id: channelId,
          thread_ts: threadTs,
          status,
        }),
      );
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to set assistant thread status: ${errorDetails}`);
      // Non-critical, don't throw
    }
  }

  /**
   * Set suggested prompts for the assistant thread
   */
  async setAssistantSuggestedPrompts(
    organizationId: string,
    channelId: string,
    threadTs: string,
    prompts: Array<{ title: string; message: string }>,
  ): Promise<void> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      await this.executeWithRateLimitAndRetry(
        workspaceId,
        'assistant.threads.setSuggestedPrompts',
        () =>
          client.apiCall('assistant.threads.setSuggestedPrompts', {
            channel_id: channelId,
            thread_ts: threadTs,
            prompts,
          }),
      );
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to set suggested prompts: ${errorDetails}`);
      // Non-critical, don't throw
    }
  }

  /**
   * Set the assistant thread title
   */
  async setAssistantThreadTitle(
    organizationId: string,
    channelId: string,
    threadTs: string,
    title: string,
  ): Promise<void> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      await this.executeWithRateLimitAndRetry(workspaceId, 'assistant.threads.setTitle', () =>
        client.apiCall('assistant.threads.setTitle', {
          channel_id: channelId,
          thread_ts: threadTs,
          title,
        }),
      );
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to set thread title: ${errorDetails}`);
      // Non-critical, don't throw
    }
  }

  /**
   * Get the bot's user ID for the workspace
   */
  async getBotUserId(organizationId: string): Promise<string | null> {
    const [workspace] = await this.drizzle.db
      .select({ botUserId: slackWorkspaces.botUserId })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    return workspace?.botUserId ?? null;
  }

  /**
   * Get conversation history for a DM thread
   */
  async getConversationHistory(
    organizationId: string,
    channelId: string,
    threadTs?: string,
    limit = 10,
  ): Promise<Array<{ user?: string; text?: string; ts: string; bot_id?: string }>> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'conversations.replies',
        () =>
          client.conversations.replies({
            channel: channelId,
            ts: threadTs ?? '',
            limit,
          }),
      );

      if (!result.ok || !result.messages) {
        return [];
      }

      return result.messages.map((msg) => ({
        user: msg.user,
        text: msg.text,
        ts: msg.ts ?? '',
        bot_id: msg.bot_id,
      }));
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.warn(`Failed to get conversation history: ${errorDetails}`);
      return [];
    }
  }

  // ============================================================================
  // Slack Data Access Methods (for AI Tools)
  // ============================================================================

  /**
   * Get messages from a channel or DM (conversations.history)
   */
  async getConversationMessages(
    organizationId: string,
    channelId: string,
    limit = 20,
    cursor?: string,
  ): Promise<{
    messages: SlackMessage[];
    hasMore: boolean;
    nextCursor?: string;
  }> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'conversations.history',
        () =>
          client.conversations.history({
            channel: channelId,
            limit,
            ...(cursor && { cursor }),
          }),
      );

      if (!result.ok || !result.messages) {
        return { messages: [], hasMore: false };
      }

      const messages: SlackMessage[] = result.messages.map((msg) => ({
        ts: msg.ts ?? '',
        text: msg.text ?? '',
        userId: msg.user,
        channelId,
        threadTs: msg.thread_ts,
        replyCount: msg.reply_count,
        timestamp: msg.ts
          ? new Date(parseFloat(msg.ts) * 1000).toISOString()
          : new Date().toISOString(),
      }));

      return {
        messages,
        hasMore: result.has_more ?? false,
        nextCursor: result.response_metadata?.next_cursor,
      };
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to get conversation messages: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to get messages: ${errorDetails}`);
    }
  }

  /**
   * Get thread replies
   */
  async getThreadReplies(
    organizationId: string,
    channelId: string,
    threadTs: string,
    limit = 50,
  ): Promise<SlackMessage[]> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'conversations.replies',
        () =>
          client.conversations.replies({
            channel: channelId,
            ts: threadTs,
            limit,
          }),
      );

      if (!result.ok || !result.messages) {
        return [];
      }

      return result.messages.map((msg) => ({
        ts: msg.ts ?? '',
        text: msg.text ?? '',
        userId: msg.user,
        channelId,
        threadTs: msg.thread_ts,
        timestamp: msg.ts
          ? new Date(parseFloat(msg.ts) * 1000).toISOString()
          : new Date().toISOString(),
      }));
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to get thread replies: ${errorDetails}`);
      throw new InternalServerErrorException(`Failed to get thread replies: ${errorDetails}`);
    }
  }

  /**
   * Get channel information
   */
  async getChannelInfo(
    organizationId: string,
    channelId: string,
  ): Promise<SlackChannelInfo | null> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'conversations.info',
        () =>
          client.conversations.info({
            channel: channelId,
            include_num_members: true,
          }),
      );

      if (!result.ok || !result.channel) {
        return null;
      }

      const channel = result.channel;
      return {
        id: channel.id ?? '',
        name: channel.name ?? '',
        isPrivate: channel.is_private ?? false,
        isMember: channel.is_member ?? false,
        topic: channel.topic?.value,
        purpose: channel.purpose?.value,
        memberCount: channel.num_members,
        created: channel.created,
      };
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to get channel info: ${errorDetails}`);
      return null;
    }
  }

  /**
   * Search messages across workspace
   * Note: Requires search:read scope (user token with search access)
   */
  async searchMessages(
    organizationId: string,
    query: string,
    options?: {
      channelId?: string;
      limit?: number;
      sort?: 'score' | 'timestamp';
      sortDir?: 'asc' | 'desc';
    },
  ): Promise<SlackSearchResult> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    // Build search query with optional channel filter
    let searchQuery = query;
    if (options?.channelId) {
      searchQuery = `in:<#${options.channelId}> ${query}`;
    }

    try {
      const result = await this.executeWithRateLimitAndRetry(workspaceId, 'search.messages', () =>
        client.search.messages({
          query: searchQuery,
          count: options?.limit ?? 20,
          sort: options?.sort ?? 'timestamp',
          sort_dir: options?.sortDir ?? 'desc',
        }),
      );

      if (!result.ok || !result.messages) {
        return { messages: [], total: 0 };
      }

      const matches = result.messages.matches ?? [];
      const messages: SlackMessage[] = matches.map((match) => ({
        ts: match.ts ?? '',
        text: match.text ?? '',
        userId: match.user,
        userName: match.username,
        channelId: match.channel?.id ?? '',
        channelName: match.channel?.name,
        threadTs: match.ts, // Search results don't include thread_ts directly
        timestamp: match.ts
          ? new Date(parseFloat(match.ts) * 1000).toISOString()
          : new Date().toISOString(),
      }));

      return {
        messages,
        total: result.messages.total ?? messages.length,
      };
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to search messages: ${errorDetails}`);

      if (
        errorDetails.includes('not_allowed_token_type') ||
        errorDetails.includes('missing_scope')
      ) {
        this.logger.log('Falling back to bounded Slack channel-history search', {
          organizationId,
          channelId: options?.channelId,
        });
        return this.searchRecentChannelHistory(organizationId, query, options);
      }

      throw new InternalServerErrorException(`Failed to search messages: ${errorDetails}`);
    }
  }

  private async searchRecentChannelHistory(
    organizationId: string,
    query: string,
    options?: { channelId?: string; limit?: number },
  ): Promise<SlackSearchResult> {
    const requestedLimit = options?.limit ?? 20;
    const channels = options?.channelId
      ? [{ id: options.channelId, name: undefined, isMember: true }]
      : (await this.listChannels(organizationId)).sort(
          (left, right) => Number(right.isMember) - Number(left.isMember),
        );
    const boundedChannels = channels.filter((channel) => channel.isMember).slice(0, 20);
    const queryTokens = query
      .toLowerCase()
      .split(/\s+/)
      .map((token) => token.replace(/[^a-z0-9@._-]/g, ''))
      .filter(Boolean);
    const matches: SlackMessage[] = [];
    let successfulChannelReads = 0;

    for (let index = 0; index < boundedChannels.length; index += 5) {
      const batch = boundedChannels.slice(index, index + 5);
      const results = await Promise.all(
        batch.map(async (channel) => {
          try {
            const history = await this.getConversationMessages(organizationId, channel.id, 50);
            successfulChannelReads += 1;
            return history.messages
              .filter((message) => {
                const text = message.text.toLowerCase();
                return queryTokens.length > 0 && queryTokens.every((token) => text.includes(token));
              })
              .map((message) => ({ ...message, channelName: channel.name }));
          } catch (error) {
            this.logger.warn('Skipping unreadable Slack channel during fallback search', {
              organizationId,
              channelId: channel.id,
              error: extractSlackErrorDetails(error),
            });
            return [];
          }
        }),
      );
      matches.push(...results.flat());
    }

    if (boundedChannels.length > 0 && successfulChannelReads === 0) {
      throw new InternalServerErrorException(
        'Slack search failed because no connected channels were readable',
      );
    }

    matches.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
    return {
      messages: matches.slice(0, requestedLimit),
      total: matches.length,
    };
  }

  /**
   * List DM conversations for the bot
   */
  async listDirectMessageChannels(
    organizationId: string,
    limit = 20,
  ): Promise<Array<{ id: string; userId: string }>> {
    const { client, workspaceId } = await this.getClientForOrg(organizationId);

    try {
      const result = await this.executeWithRateLimitAndRetry(
        workspaceId,
        'conversations.list',
        () =>
          client.conversations.list({
            types: 'im',
            limit,
          }),
      );

      if (!result.ok || !result.channels) {
        return [];
      }

      return result.channels
        .filter((ch) => ch.id && ch.user)
        .map((ch) => ({
          id: ch.id!,
          userId: ch.user!,
        }));
    } catch (error) {
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(`Failed to list DM channels: ${errorDetails}`);
      return [];
    }
  }
}
