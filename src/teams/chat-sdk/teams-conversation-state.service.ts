import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../redis';
import type { TeamsConversationState } from './teams-chat-sdk.types';

const CONVERSATION_STATE_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class TeamsConversationStateService {
  private readonly logger = new Logger(TeamsConversationStateService.name);
  private readonly keyPrefix = 'teams:chat-sdk:conversation:';

  constructor(private readonly redis: RedisService) {}

  async get(tenantId: string, threadId: string): Promise<TeamsConversationState | null> {
    if (!this.redis.isAvailable()) {
      return null;
    }

    try {
      return await this.redis.getJSON<TeamsConversationState>(this.buildKey(tenantId, threadId));
    } catch (error) {
      this.logger.warn('Failed to read Teams conversation state', error);
      return null;
    }
  }

  async touch(
    tenantId: string,
    threadId: string,
    updates: Partial<TeamsConversationState>,
  ): Promise<TeamsConversationState> {
    const current = (await this.get(tenantId, threadId)) ?? this.createDefaultState();
    const nextState: TeamsConversationState = {
      ...current,
      ...updates,
      lastMessageAt: new Date().toISOString(),
    };

    if (!this.redis.isAvailable()) {
      return nextState;
    }

    try {
      await this.redis.setJSON(
        this.buildKey(tenantId, threadId),
        nextState,
        CONVERSATION_STATE_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn('Failed to persist Teams conversation state', error);
    }

    return nextState;
  }

  private buildKey(tenantId: string, threadId: string): string {
    return `${this.keyPrefix}${tenantId}:${threadId}`;
  }

  private createDefaultState(): TeamsConversationState {
    return {
      createdAt: new Date().toISOString(),
    };
  }
}
