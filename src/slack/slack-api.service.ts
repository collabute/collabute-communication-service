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
import type { SlackUser, SlackChannel } from './slack.types';

interface SlackApiError extends Error {
  code?: string;
  data?: { error?: string };
}

interface CachedSlackClient {
  client: WebClient;
  tokenFromDb: string;
  cachedAtMs: number;
}

const CACHE_TTL_FIVE_MINUTES_MS = 5 * 60 * 1000;

function extractSlackErrorDetails(error: unknown): string {
  if (error instanceof Error) {
    const slackError = error as SlackApiError;
    const apiError = slackError.data?.error ?? slackError.code;
    return apiError
      ? `${slackError.message} (${apiError})`
      : slackError.message;
  }
  return 'Unknown Slack API error';
}

@Injectable()
export class SlackApiService {
  private readonly logger = new Logger(SlackApiService.name);
  private readonly clientCache = new Map<string, CachedSlackClient>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {}

  async getClientForOrg(organizationId: string): Promise<WebClient> {
    const cached = this.clientCache.get(organizationId);
    const now = Date.now();

    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('No Slack workspace connected');
    }

    const cacheStillValid =
      cached &&
      cached.tokenFromDb === workspace.accessToken &&
      now - cached.cachedAtMs < CACHE_TTL_FIVE_MINUTES_MS;

    if (cacheStillValid) {
      return cached.client;
    }

    const accessToken = this.tokenEncryption.decrypt(workspace.accessToken);
    const client = new WebClient(accessToken);

    this.clientCache.set(organizationId, {
      client,
      tokenFromDb: workspace.accessToken,
      cachedAtMs: now,
    });

    return client;
  }

  async listUsers(organizationId: string): Promise<SlackUser[]> {
    const client = await this.getClientForOrg(organizationId);

    try {
      const result = await client.users.list({});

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
      throw new InternalServerErrorException(
        `Failed to list Slack users: ${errorDetails}`,
      );
    }
  }

  async listChannels(organizationId: string): Promise<SlackChannel[]> {
    const client = await this.getClientForOrg(organizationId);

    try {
      const result = await client.conversations.list({
        types: 'public_channel,private_channel',
        exclude_archived: true,
      });

      if (!result.ok || !result.channels) {
        throw new BadRequestException('Slack API returned empty channel list');
      }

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
      throw new InternalServerErrorException(
        `Failed to list Slack channels: ${errorDetails}`,
      );
    }
  }

  async sendMessage(
    organizationId: string,
    channelId: string,
    text: string,
    blocks?: Record<string, unknown>[],
  ): Promise<string | null> {
    const client = await this.getClientForOrg(organizationId);

    try {
      const result = await client.chat.postMessage({
        channel: channelId,
        text,
        ...(blocks && { blocks }),
      } as Parameters<typeof client.chat.postMessage>[0]);

      if (!result.ok) {
        throw new BadRequestException(
          `Slack API rejected message to channel ${channelId}`,
        );
      }

      return result.ts ?? null;
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(
        `Failed to send Slack message to ${channelId}: ${errorDetails}`,
      );
      throw new InternalServerErrorException(
        `Failed to send Slack message: ${errorDetails}`,
      );
    }
  }

  async sendDirectMessage(
    organizationId: string,
    slackUserId: string,
    text: string,
    blocks?: Record<string, unknown>[],
  ): Promise<string | null> {
    const client = await this.getClientForOrg(organizationId);

    try {
      const conversation = await client.conversations.open({
        users: slackUserId,
      });

      if (!conversation.ok || !conversation.channel?.id) {
        throw new BadRequestException(
          `Failed to open DM channel with user ${slackUserId}`,
        );
      }

      const result = await client.chat.postMessage({
        channel: conversation.channel.id,
        text,
        ...(blocks && { blocks }),
      } as Parameters<typeof client.chat.postMessage>[0]);

      if (!result.ok) {
        throw new BadRequestException(
          `Slack API rejected DM to user ${slackUserId}`,
        );
      }

      return result.ts ?? null;
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const errorDetails = extractSlackErrorDetails(error);
      this.logger.error(
        `Failed to send Slack DM to ${slackUserId}: ${errorDetails}`,
      );
      throw new InternalServerErrorException(
        `Failed to send Slack DM: ${errorDetails}`,
      );
    }
  }

  async getUserInfo(
    organizationId: string,
    slackUserId: string,
  ): Promise<SlackUser | null> {
    const client = await this.getClientForOrg(organizationId);

    try {
      const result = await client.users.info({
        user: slackUserId,
      });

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
      this.logger.warn(
        `Failed to get Slack user info for ${slackUserId}: ${errorDetails}`,
      );
      return null;
    }
  }

  clearCache(organizationId: string): void {
    this.clientCache.delete(organizationId);
  }
}
