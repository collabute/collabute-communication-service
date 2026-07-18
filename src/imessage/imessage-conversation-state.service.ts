import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis';
import type { ImessageConversationState } from './imessage.types';

const CONVERSATION_STATE_TTL_SECONDS = 7 * 24 * 60 * 60;

@Injectable()
export class ImessageConversationStateService {
  private readonly logger = new Logger(ImessageConversationStateService.name);
  private readonly keyPrefix = 'imessage:photon:conversation:';

  constructor(private readonly redis: RedisService) {}

  async get(spaceId: string): Promise<ImessageConversationState | null> {
    if (!this.redis.isAvailable()) {
      return null;
    }

    try {
      return await this.redis.getJSON<ImessageConversationState>(this.buildKey(spaceId));
    } catch (error) {
      this.logger.warn('Failed to read iMessage conversation state', error);
      return null;
    }
  }

  async touch(
    spaceId: string,
    updates: Partial<ImessageConversationState>,
  ): Promise<ImessageConversationState> {
    const current = (await this.get(spaceId)) ?? this.createDefaultState();
    const nextState: ImessageConversationState = {
      ...current,
      ...updates,
      lastMessageAt: new Date().toISOString(),
    };

    if (!this.redis.isAvailable()) {
      return nextState;
    }

    try {
      await this.redis.setJSON(this.buildKey(spaceId), nextState, CONVERSATION_STATE_TTL_SECONDS);
    } catch (error) {
      this.logger.warn('Failed to persist iMessage conversation state', error);
    }

    return nextState;
  }

  private buildKey(spaceId: string): string {
    return `${this.keyPrefix}${spaceId}`;
  }

  private createDefaultState(): ImessageConversationState {
    return {
      createdAt: new Date().toISOString(),
    };
  }
}
