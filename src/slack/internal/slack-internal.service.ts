import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DrizzleService, slackIdentities, slackWorkspaces } from '../../database';
import { SlackApiService } from '../slack-api.service';
import type {
  SlackUser,
  SlackChannel,
  SlackChannelInfo,
  SlackMessage,
  SlackChannelAccessCapabilities,
} from '../slack.types';

export interface SlackConversationsResult {
  type: 'slack_conversations';
  channelId: string;
  channelName?: string;
  messages: SlackMessage[];
  hasMore: boolean;
  error?: string;
}

export interface SlackSearchMessagesResult {
  type: 'slack_search';
  query: string;
  messages: SlackMessage[];
  total: number;
  error?: string;
}

export interface SlackChannelsResult {
  type: 'slack_channels';
  channels: SlackChannel[];
  channelCount?: number;
  readableChannelCount?: number;
  skippedChannelCount?: number;
  error?: string;
}

export interface SlackChannelInfoResult {
  type: 'slack_channel_info';
  channel: SlackChannelInfo | null;
  error?: string;
}

export interface SlackUsersResult {
  type: 'slack_users';
  users: SlackUser[];
  error?: string;
}

export interface SlackUserInfoResult {
  type: 'slack_user_info';
  user: SlackUser | null;
  error?: string;
}

export interface SlackThreadRepliesResult {
  type: 'slack_thread_replies';
  channelId: string;
  threadTs: string;
  messages: SlackMessage[];
  error?: string;
}

export interface SlackSendMessageResult {
  type: 'slack_send_message';
  success: boolean;
  /** The conversation the message landed in (a D… id when sent to a user). */
  channelId: string;
  messageTs?: string;
  /** A link to the message, when Slack provides one. */
  permalink?: string;
  error?: string;
}

export interface SlackStatusResult {
  isConnected: boolean;
  workspaceName?: string;
  capabilities?: SlackChannelAccessCapabilities | null;
  warnings?: string[];
  error?: string;
}

export type SlackDirectMessageResult =
  | { delivered: true; channelId: string; messageTs?: string }
  | { delivered: false; reason: 'no_identity' | 'send_failed'; error?: string };

/**
 * Internal service for Slack data access.
 * Used by Meeting Service AI tools via HTTP.
 */
@Injectable()
export class SlackInternalService {
  private readonly logger = new Logger(SlackInternalService.name);

  constructor(
    private readonly slackApi: SlackApiService,
    private readonly drizzle: DrizzleService,
  ) {}

  /**
   * Resolve a Collabute userId to their Slack identity within the org and send a DM.
   * Returns { delivered: false, reason: 'no_identity' } (not an error) when the user
   * has no Slack identity mapping in the org's workspace.
   */
  async sendDirectMessageToUser(
    organizationId: string,
    userId: string,
    text: string,
    blocks?: Record<string, unknown>[],
  ): Promise<SlackDirectMessageResult> {
    const [workspace] = await this.drizzle.db
      .select({ id: slackWorkspaces.id })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      this.logger.warn('Slack DM skipped: no workspace for organization', {
        organizationId,
        userId,
      });
      return { delivered: false, reason: 'no_identity' };
    }

    const [identity] = await this.drizzle.db
      .select({ slackUserId: slackIdentities.slackUserId })
      .from(slackIdentities)
      .where(and(eq(slackIdentities.userId, userId), eq(slackIdentities.workspaceId, workspace.id)))
      .limit(1);

    if (!identity) {
      this.logger.log('Slack DM skipped: no identity mapping for user', {
        organizationId,
        userId,
      });
      return { delivered: false, reason: 'no_identity' };
    }

    try {
      const result = await this.slackApi.sendDirectMessage(
        organizationId,
        identity.slackUserId,
        text,
        blocks ? { blocks } : undefined,
      );

      if (!result) {
        return { delivered: false, reason: 'send_failed' };
      }

      return { delivered: true, channelId: result.channelId, messageTs: result.messageTs };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error('Failed to send Slack DM to user', { organizationId, userId, message });
      return { delivered: false, reason: 'send_failed', error: this.getErrorMessage(error) };
    }
  }

  /**
   * Check if Slack is connected for an organization
   */
  async getConnectionStatus(organizationId: string): Promise<SlackStatusResult> {
    try {
      const workspaceStatus = await this.slackApi.getWorkspaceConnectionStatus(organizationId);
      if (!workspaceStatus) {
        this.logger.warn('Internal Slack status check returned not connected', {
          organizationId,
          reason: 'workspace_not_found',
        });
        return { isConnected: false };
      }

      this.logger.log('Internal Slack status check returned connected', {
        organizationId,
        hasCapabilities: Boolean(workspaceStatus.capabilities),
        warningCount: workspaceStatus.warnings?.length ?? 0,
        canReadPublicChannels: workspaceStatus.capabilities?.canReadPublicChannels ?? null,
        canReadPrivateChannels: workspaceStatus.capabilities?.canReadPrivateChannels ?? null,
      });

      return {
        isConnected: true,
        workspaceName: workspaceStatus.workspaceName,
        capabilities: workspaceStatus.capabilities,
        warnings: workspaceStatus.warnings,
      };
    } catch (error) {
      this.logger.error('Failed to check Slack connection status', {
        organizationId,
        message: error instanceof Error ? error.message : 'Unknown error',
      });
      return { isConnected: false, error: 'Failed to check status' };
    }
  }

  /**
   * Get messages from a channel or DM
   */
  async getConversations(
    organizationId: string,
    channelId: string,
    limit = 20,
  ): Promise<SlackConversationsResult> {
    try {
      // Get channel info for name
      const channelInfo = await this.slackApi.getChannelInfo(organizationId, channelId);

      const result = await this.slackApi.getConversationMessages(organizationId, channelId, limit);

      // Enrich messages with user names
      const enrichedMessages = await this.enrichMessagesWithUserNames(
        organizationId,
        result.messages,
      );

      return {
        type: 'slack_conversations',
        channelId,
        channelName: channelInfo?.name,
        messages: enrichedMessages,
        hasMore: result.hasMore,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get conversations: ${message}`);
      return {
        type: 'slack_conversations',
        channelId,
        messages: [],
        hasMore: false,
        error: this.getErrorMessage(error),
      };
    }
  }

  /**
   * Search messages across workspace
   */
  async searchMessages(
    organizationId: string,
    query: string,
    options?: {
      channelId?: string;
      limit?: number;
    },
  ): Promise<SlackSearchMessagesResult> {
    try {
      const result = await this.slackApi.searchMessages(organizationId, query, {
        channelId: options?.channelId,
        limit: options?.limit ?? 20,
        sort: 'timestamp',
        sortDir: 'desc',
      });

      return {
        type: 'slack_search',
        query,
        messages: result.messages,
        total: result.total,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to search messages: ${message}`);
      return {
        type: 'slack_search',
        query,
        messages: [],
        total: 0,
        error: this.getErrorMessage(error),
      };
    }
  }

  /**
   * List channels user has access to
   */
  async listChannels(organizationId: string, includePrivate = true): Promise<SlackChannelsResult> {
    try {
      const channels = await this.slackApi.listChannels(organizationId, includePrivate);
      const readableChannels = channels.filter((channel) => channel.isMember);
      const skippedChannelCount = channels.length - readableChannels.length;

      this.logger.log('Internal Slack channel list returned readable channels', {
        organizationId,
        includePrivate,
        channelCount: channels.length,
        readableChannelCount: readableChannels.length,
        skippedChannelCount,
      });

      return {
        type: 'slack_channels',
        channels: readableChannels,
        channelCount: channels.length,
        readableChannelCount: readableChannels.length,
        skippedChannelCount,
        ...(channels.length > 0 && readableChannels.length === 0
          ? { error: 'No readable Slack channels found. Invite the bot to a channel first.' }
          : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error('Failed to list channels', {
        organizationId,
        includePrivate,
        message,
      });
      return {
        type: 'slack_channels',
        channels: [],
        error: this.getErrorMessage(error),
      };
    }
  }

  /**
   * Get channel details
   */
  async getChannelInfo(organizationId: string, channelId: string): Promise<SlackChannelInfoResult> {
    try {
      const channel = await this.slackApi.getChannelInfo(organizationId, channelId);

      if (!channel) {
        return {
          type: 'slack_channel_info',
          channel: null,
          error: 'Channel not found',
        };
      }

      return {
        type: 'slack_channel_info',
        channel,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get channel info: ${message}`);
      return {
        type: 'slack_channel_info',
        channel: null,
        error: this.getErrorMessage(error),
      };
    }
  }

  /**
   * List workspace users
   */
  async listUsers(organizationId: string, limit = 100): Promise<SlackUsersResult> {
    try {
      const users = await this.slackApi.listUsers(organizationId);

      // Limit results
      const limited = users.slice(0, limit);

      return {
        type: 'slack_users',
        users: limited,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to list users: ${message}`);
      return {
        type: 'slack_users',
        users: [],
        error: this.getErrorMessage(error),
      };
    }
  }

  /**
   * Get user details
   */
  async getUserInfo(organizationId: string, userId: string): Promise<SlackUserInfoResult> {
    try {
      const user = await this.slackApi.getUserInfo(organizationId, userId);

      if (!user) {
        return {
          type: 'slack_user_info',
          user: null,
          error: 'User not found',
        };
      }

      return {
        type: 'slack_user_info',
        user,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get user info: ${message}`);
      return {
        type: 'slack_user_info',
        user: null,
        error: this.getErrorMessage(error),
      };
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
  ): Promise<SlackThreadRepliesResult> {
    try {
      const messages = await this.slackApi.getThreadReplies(
        organizationId,
        channelId,
        threadTs,
        limit,
      );

      // Enrich with user names
      const enrichedMessages = await this.enrichMessagesWithUserNames(organizationId, messages);

      return {
        type: 'slack_thread_replies',
        channelId,
        threadTs,
        messages: enrichedMessages,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get thread replies: ${message}`);
      return {
        type: 'slack_thread_replies',
        channelId,
        threadTs,
        messages: [],
        error: this.getErrorMessage(error),
      };
    }
  }

  /**
   * Send a message to a channel or DM
   */
  async sendMessage(
    organizationId: string,
    channelId: string,
    text: string,
    threadTs?: string,
  ): Promise<SlackSendMessageResult> {
    try {
      const posted = await this.slackApi.postMessage(
        organizationId,
        channelId,
        text,
        threadTs ? { threadTs } : undefined,
      );
      const permalink = posted
        ? await this.slackApi.getPermalink(organizationId, posted.channelId, posted.messageTs)
        : null;

      return {
        type: 'slack_send_message',
        success: true,
        channelId: posted?.channelId ?? channelId,
        messageTs: posted?.messageTs,
        permalink: permalink ?? undefined,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to send message: ${message}`);
      return {
        type: 'slack_send_message',
        success: false,
        channelId,
        error: this.getErrorMessage(error),
      };
    }
  }

  /**
   * Enrich messages with user display names
   */
  private async enrichMessagesWithUserNames(
    organizationId: string,
    messages: SlackMessage[],
  ): Promise<SlackMessage[]> {
    // Collect unique user IDs
    const userIds = new Set<string>();
    for (const msg of messages) {
      if (msg.userId && !msg.userName) {
        userIds.add(msg.userId);
      }
    }

    if (userIds.size === 0) {
      return messages;
    }

    // Fetch user info in parallel (with limit to avoid rate limits)
    const userMap = new Map<string, string>();
    const userIdArray = Array.from(userIds).slice(0, 20);

    await Promise.all(
      userIdArray.map(async (userId) => {
        const user = await this.slackApi.getUserInfo(organizationId, userId);
        if (user) {
          userMap.set(userId, user.profile?.displayName || user.realName || user.name);
        }
      }),
    );

    // Enrich messages
    return messages.map((msg) => ({
      ...msg,
      userName: msg.userName ?? userMap.get(msg.userId ?? '') ?? msg.userId,
    }));
  }

  /**
   * Get user-friendly error message
   */
  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      const message = error.message.toLowerCase();

      if (message.includes('no slack workspace')) {
        return 'Slack is not connected. Please connect Slack in Settings.';
      }
      if (message.includes('channel_not_found')) {
        return 'Channel not found or bot does not have access.';
      }
      if (message.includes('user_not_found')) {
        return 'User not found.';
      }
      if (message.includes('not_in_channel')) {
        return 'Bot is not a member of this channel.';
      }
      if (message.includes('missing_scope')) {
        return 'Missing required Slack permissions. Please reconnect Slack.';
      }

      return error.message;
    }

    return 'An unexpected error occurred';
  }
}
