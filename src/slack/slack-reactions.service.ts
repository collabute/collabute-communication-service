import { Injectable, Logger } from '@nestjs/common';
import { SlackApiService } from './slack-api.service';
import type { SlackReaction, SlackReactionsResponse } from './slack.types';

@Injectable()
export class SlackReactionsService {
  private readonly logger = new Logger(SlackReactionsService.name);

  constructor(private readonly slackApi: SlackApiService) {}

  async addReaction(
    organizationId: string,
    channel: string,
    timestamp: string,
    emoji: string,
  ): Promise<void> {
    const { client } = await this.slackApi.getClientForOrg(organizationId);

    try {
      const result = await client.reactions.add({
        channel,
        timestamp,
        name: emoji,
      });

      if (!result.ok) {
        throw new Error(`Failed to add reaction: ${result.error}`);
      }

      this.logger.log(`Added reaction :${emoji}: to message ${timestamp}`);
    } catch (error) {
      // Ignore "already_reacted" error - reaction already exists
      if (error instanceof Error && error.message.includes('already_reacted')) {
        this.logger.debug(`Reaction :${emoji}: already exists on message`);
        return;
      }
      this.logger.error('Failed to add Slack reaction', error);
      throw error;
    }
  }

  async removeReaction(
    organizationId: string,
    channel: string,
    timestamp: string,
    emoji: string,
  ): Promise<void> {
    const { client } = await this.slackApi.getClientForOrg(organizationId);

    try {
      const result = await client.reactions.remove({
        channel,
        timestamp,
        name: emoji,
      });

      if (!result.ok) {
        throw new Error(`Failed to remove reaction: ${result.error}`);
      }

      this.logger.log(`Removed reaction :${emoji}: from message ${timestamp}`);
    } catch (error) {
      // Ignore "no_reaction" error - reaction doesn't exist
      if (error instanceof Error && error.message.includes('no_reaction')) {
        this.logger.debug(`Reaction :${emoji}: not found on message`);
        return;
      }
      this.logger.error('Failed to remove Slack reaction', error);
      throw error;
    }
  }

  async getReactions(
    organizationId: string,
    channel: string,
    timestamp: string,
  ): Promise<SlackReactionsResponse> {
    const { client } = await this.slackApi.getClientForOrg(organizationId);

    try {
      const result = await client.reactions.get({
        channel,
        timestamp,
        full: true,
      });

      if (!result.ok) {
        throw new Error(`Failed to get reactions: ${result.error}`);
      }

      const message = result.message as {
        reactions?: Array<{ name: string; count: number; users: string[] }>;
      };

      const reactions: SlackReaction[] = (message?.reactions ?? []).map(
        (reaction) => ({
          name: reaction.name,
          count: reaction.count,
          users: reaction.users,
        }),
      );

      return {
        channel,
        timestamp,
        reactions,
      };
    } catch (error) {
      this.logger.error('Failed to get Slack reactions', error);
      throw error;
    }
  }

  async hasReaction(
    organizationId: string,
    channel: string,
    timestamp: string,
    emoji: string,
  ): Promise<boolean> {
    const { reactions } = await this.getReactions(
      organizationId,
      channel,
      timestamp,
    );
    return reactions.some((r) => r.name === emoji);
  }
}
