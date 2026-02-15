import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

const CONTEXT_GRAPH_CHANNEL = 'context-graph-events';

export interface ToolCallData {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result?: Record<string, unknown>;
  duration?: number;
  success: boolean;
}

export interface ContextSourceRef {
  type: 'meeting' | 'task' | 'conversation' | 'decision';
  id: string;
}

export interface SlackConversationEventData {
  conversationId: string;
  organizationId: string;
  channelId: string;
  threadTs: string;
  userId: string;
  channelType: 'im' | 'channel' | 'group';
}

export interface SlackAgentCompletedEventData {
  traceId: string;
  conversationId: string;
  organizationId: string;
  userId: string;
  model: string;
  input: string;
  output: string;
  inputTokens?: number;
  outputTokens?: number;
  duration?: number;
  toolCalls: ToolCallData[];
  contextSources: ContextSourceRef[];
  slackChannelId: string;
  slackThreadTs: string;
}

export interface DecisionExtractedEventData {
  id: string;
  organizationId: string;
  title: string;
  description: string;
  decisionType: 'technical' | 'process' | 'resource' | 'strategic';
  confidence: number;
  embedding?: number[];
  sourceType: 'slack';
  sourceId: string;
  madeByUserId?: string;
  agreedByUserIds?: string[];
  slackChannelId: string;
  slackThreadTs: string;
  slackMessageTs: string;
}

@Injectable()
export class ContextPublisherService {
  private readonly logger = new Logger(ContextPublisherService.name);

  constructor(private readonly redis: RedisService) {}

  async publishSlackConversation(
    data: SlackConversationEventData,
  ): Promise<void> {
    await this.publish({
      type: 'slack.conversation.created',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishSlackAgentCompleted(
    data: SlackAgentCompletedEventData,
  ): Promise<void> {
    await this.publish({
      type: 'slack.agent.completed',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishDecisionExtracted(
    data: DecisionExtractedEventData,
  ): Promise<void> {
    await this.publish({
      type: 'decision.extracted',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  private async publish(event: {
    type: string;
    timestamp: string;
    data: unknown;
  }): Promise<void> {
    if (!this.redis.isAvailable()) {
      this.logger.warn('Redis not available - context event not published');
      return;
    }

    try {
      const payload = JSON.stringify(event);
      await this.redis.publish(CONTEXT_GRAPH_CHANNEL, payload);
      this.logger.debug(`Published context event: ${event.type}`);
    } catch (error) {
      this.logger.error(
        `Failed to publish context event: ${event.type}`,
        error,
      );
    }
  }
}
