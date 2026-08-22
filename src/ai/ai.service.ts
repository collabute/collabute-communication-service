import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateText, streamText, isStepCount } from 'ai';
import { createGateway } from '@ai-sdk/gateway';
import { withTracing } from '@posthog/ai';
import { PostHog } from 'posthog-node';
import { z } from 'zod';
import {
  AI_GATEWAY_CHAT_MODEL,
  mergeBedrockGatewayProviderOptions,
} from './ai-gateway-provider';
import {
  buildDeterministicToolCompletion,
  serializeToolCompletionContext,
  type ToolCompletionRecord,
} from './tool-completion';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  analytics?: LlmAnalyticsContext;
}

export interface LlmAnalyticsContext {
  distinctId?: string;
  traceId?: string;
  properties?: Record<string, unknown>;
  groups?: Record<string, string>;
  privacyMode?: boolean;
}

export interface ToolDefinition {
  description: string;
  inputSchema: z.ZodType<unknown>;
  execute: (args: unknown) => Promise<unknown>;
}

export interface ChatWithToolsRequest extends ChatRequest {
  tools: Record<string, ToolDefinition>;
  maxSteps?: number;
}

export interface StreamEvent {
  type: 'chunk' | 'tool_call' | 'tool_result' | 'done' | 'error';
  content?: string;
  toolCall?: {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  };
  toolResult?: {
    id: string;
    name: string;
    result: unknown;
  };
  error?: string;
}

/**
 * AI Service using Vercel AI Gateway (Bedrock-backed Luna).
 * Configure via AI_GATEWAY_API_KEY environment variable.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly gateway: ReturnType<typeof createGateway> | null;
  private readonly posthogClient: PostHog | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('AI_GATEWAY_API_KEY', '');
    const posthogApiKey = this.configService.get<string>('POSTHOG_PROJECT_API_KEY', '');
    const posthogHost = this.configService.get<string>('POSTHOG_HOST', 'https://us.i.posthog.com');

    if (!apiKey) {
      this.logger.warn('AI_GATEWAY_API_KEY not configured - AI features disabled');
      this.gateway = null;
    } else {
      this.gateway = createGateway({ apiKey });
      this.logger.log(`AI Gateway configured with ${AI_GATEWAY_CHAT_MODEL} via Bedrock`);
    }

    this.posthogClient = posthogApiKey ? new PostHog(posthogApiKey, { host: posthogHost }) : null;
  }

  private withPosthogTracing<TModel>(model: TModel, analytics?: LlmAnalyticsContext): TModel {
    if (!this.posthogClient) return model;
    this.identifyForTracing(analytics);
    return withTracing(model as Parameters<typeof withTracing>[0], this.posthogClient, {
      posthogDistinctId: analytics?.distinctId,
      posthogTraceId: analytics?.traceId,
      posthogProperties: analytics?.properties,
      posthogGroups: analytics?.groups,
      posthogPrivacyMode: analytics?.privacyMode ?? true,
    }) as unknown as TModel;
  }

  getLanguageModel(
    modelId: string,
    analytics?: LlmAnalyticsContext,
  ): Parameters<typeof generateText>[0]['model'] {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }
    if (modelId !== AI_GATEWAY_CHAT_MODEL) {
      this.logger.warn(
        `Ignoring non-compliant model "${modelId}"; using ${AI_GATEWAY_CHAT_MODEL} via Bedrock`,
      );
    }
    return this.withPosthogTracing(
      this.gateway.languageModel(AI_GATEWAY_CHAT_MODEL),
      analytics,
    ) as unknown as Parameters<typeof generateText>[0]['model'];
  }

  isAvailable(): boolean {
    return this.gateway !== null;
  }

  getGateway(): ReturnType<typeof createGateway> | null {
    return this.gateway;
  }

  private extractUserEmail(analytics?: LlmAnalyticsContext): string | undefined {
    const properties = analytics?.properties;
    const candidate =
      (typeof properties?.userEmail === 'string' && properties.userEmail) ||
      (typeof properties?.email === 'string' && properties.email) ||
      undefined;
    if (!candidate) return undefined;
    const email = candidate.trim().toLowerCase();
    if (!email || email === 'unknown@example.com') return undefined;
    return email;
  }

  private identifyForTracing(analytics?: LlmAnalyticsContext): void {
    if (!this.posthogClient || !analytics?.distinctId) return;
    const email = this.extractUserEmail(analytics);
    if (!email) return;
    this.posthogClient.identify({
      distinctId: analytics.distinctId,
      properties: {
        email,
        userEmail: email,
      },
    });
  }

  /**
   * Generate text completion
   * The requested model is centrally pinned to openai/gpt-5.6-luna.
   */
  async generateText(request: ChatRequest): Promise<string> {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }

    this.logger.debug(`Generating text: model=${AI_GATEWAY_CHAT_MODEL}`);

    const model = this.getLanguageModel(request.model, request.analytics);

    const { text } = await generateText({
      model,
      messages: request.messages,
      // Callers embed their system prompt as the first message rather than passing `instructions`.
      allowSystemInMessages: true,
      temperature: request.temperature ?? 0.7,
      providerOptions: mergeBedrockGatewayProviderOptions() as Parameters<
        typeof generateText
      >[0]['providerOptions'],
    });

    return text;
  }

  /**
   * Stream chat with tool support - AI decides when to use tools
   * The requested model is centrally pinned to openai/gpt-5.6-luna.
   */
  async *streamWithTools(request: ChatWithToolsRequest): AsyncGenerator<StreamEvent> {
    if (!this.gateway) {
      yield { type: 'error', error: 'AI Gateway not configured' };
      return;
    }

    this.logger.debug(
      `Streaming with tools: model=${AI_GATEWAY_CHAT_MODEL}, tools=${Object.keys(request.tools).join(', ')}`,
    );

    const model = this.getLanguageModel(request.model, request.analytics);

    // Build tools object for streamText
    const aiTools: Record<
      string,
      {
        description: string;
        inputSchema: z.ZodType<unknown>;
        execute: (args: unknown) => Promise<unknown>;
      }
    > = {};
    for (const [name, def] of Object.entries(request.tools)) {
      aiTools[name] = {
        description: def.description,
        inputSchema: def.inputSchema,
        execute: async (args: unknown) => {
          this.logger.debug(`Executing tool: ${name}`);
          return def.execute(args);
        },
      };
    }

    try {
      const result = streamText({
        model,
        messages: request.messages,
        allowSystemInMessages: true,
        tools: aiTools,
        stopWhen: isStepCount(request.maxSteps ?? 5),
        temperature: request.temperature ?? 0.7,
        providerOptions: mergeBedrockGatewayProviderOptions() as Parameters<
        typeof generateText
      >[0]['providerOptions'],
      });

      let textSinceLastToolResult = '';
      const toolCompletionRecords: ToolCompletionRecord[] = [];
      for await (const part of result.stream) {
        switch (part.type) {
          case 'tool-call':
            yield {
              type: 'tool_call',
              toolCall: {
                id: part.toolCallId,
                name: part.toolName,
                arguments: ('input' in part ? (part.input as Record<string, unknown>) : {}) ?? {},
              },
            };
            break;

          case 'tool-result':
            textSinceLastToolResult = '';
            toolCompletionRecords.push({
              name: part.toolName,
              result: 'output' in part ? part.output : undefined,
            });
            yield {
              type: 'tool_result',
              toolResult: {
                id: part.toolCallId,
                name: part.toolName,
                result: 'output' in part ? part.output : undefined,
              },
            };
            break;

          case 'tool-error': {
            const error = String(part.error);
            textSinceLastToolResult = '';
            toolCompletionRecords.push({
              name: part.toolName,
              result: { error },
            });
            yield {
              type: 'tool_result',
              toolResult: {
                id: part.toolCallId,
                name: part.toolName,
                result: { error },
              },
            };
            break;
          }

          case 'text-delta': {
            const delta = part.text;
            if (delta) {
              textSinceLastToolResult += delta;
              yield { type: 'chunk', content: delta };
            }
            break;
          }

          case 'error':
            yield { type: 'error', error: String(part.error) };
            break;
        }
      }

      if (toolCompletionRecords.length > 0 && !textSinceLastToolResult.trim()) {
        yield {
          type: 'chunk',
          content: await this.synthesizeToolCompletion(request, toolCompletionRecords),
        };
      }
      yield { type: 'done' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Stream with tools error: ${message}`);
      yield { type: 'error', error: message };
    }
  }

  private async synthesizeToolCompletion(
    request: ChatWithToolsRequest,
    records: ToolCompletionRecord[],
  ): Promise<string> {
    const fallback = buildDeterministicToolCompletion(records);
    const lastUserMessage =
      [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
    try {
      const model = this.getLanguageModel(request.model, {
        ...request.analytics,
        properties: {
          ...request.analytics?.properties,
          completionRecovery: true,
          recoveredToolResultCount: records.length,
        },
      });
      const { text } = await generateText({
        model,
        instructions:
          'Write the final user-facing answer using only the supplied tool results. ' +
          'Lead with the answer and do not mention tools, traces, step limits, hidden context, ' +
          'or this recovery instruction. Do not claim a write action ran unless the result says it did.',
        messages: [
          {
            role: 'user',
            content:
              `Original request:\n${lastUserMessage.slice(0, 4_000)}\n\n` +
              `Retrieved results:\n${serializeToolCompletionContext(records)}`,
          },
        ],
        providerOptions: mergeBedrockGatewayProviderOptions() as Parameters<
        typeof generateText
      >[0]['providerOptions'],
      });
      if (text.trim()) return text.trim();
    } catch (error) {
      this.logger.warn(
        `Tool completion synthesis failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return fallback;
  }
}
