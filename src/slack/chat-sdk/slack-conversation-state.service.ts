import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../redis';
import type {
  SlackAssistantContext,
  SlackConversationState,
} from './slack-chat-sdk.types';

const CONVERSATION_STATE_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class SlackConversationStateService {
  private readonly logger = new Logger(SlackConversationStateService.name);
  private readonly keyPrefix = 'slack:chat-sdk:conversation:';

  constructor(private readonly redis: RedisService) {}

  async get(
    teamId: string,
    threadId: string,
  ): Promise<SlackConversationState | null> {
    if (!this.redis.isAvailable()) {
      return null;
    }

    try {
      return await this.redis.getJSON<SlackConversationState>(
        this.buildKey(teamId, threadId),
      );
    } catch (error) {
      this.logger.warn('Failed to read Slack conversation state', error);
      return null;
    }
  }

  async touch(
    teamId: string,
    threadId: string,
    updates: Partial<SlackConversationState>,
  ): Promise<SlackConversationState> {
    const current =
      (await this.get(teamId, threadId)) ?? this.createDefaultState();
    const nextState: SlackConversationState = {
      ...current,
      ...updates,
      lastMessageAt: new Date().toISOString(),
    };

    if (!this.redis.isAvailable()) {
      return nextState;
    }

    try {
      await this.redis.setJSON(
        this.buildKey(teamId, threadId),
        nextState,
        CONVERSATION_STATE_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn('Failed to persist Slack conversation state', error);
    }

    return nextState;
  }

  async setAssistantContext(
    teamId: string,
    threadId: string,
    assistantContext: SlackAssistantContext,
  ): Promise<void> {
    await this.touch(teamId, threadId, { assistantContext });
  }

  async setConversationId(
    teamId: string,
    threadId: string,
    backendConversationId: string,
  ): Promise<void> {
    await this.touch(teamId, threadId, { backendConversationId });
  }

  private buildKey(teamId: string, threadId: string): string {
    return `${this.keyPrefix}${teamId}:${threadId}`;
  }

  private createDefaultState(): SlackConversationState {
    return {
      createdAt: new Date().toISOString(),
    };
  }
}
