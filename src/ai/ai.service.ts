import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateText, streamText, createGateway, stepCountIs } from 'ai';
import { z } from 'zod';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
}

export interface ToolDefinition {
  description: string;
  parameters: z.ZodType<unknown>;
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
 * AI Service using Vercel AI SDK
 *
 * Uses the same gateway pattern as meeting-service for consistency.
 * Configure via AI_GATEWAY_API_KEY environment variable.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly gateway: ReturnType<typeof createGateway> | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('AI_GATEWAY_API_KEY', '');

    if (!apiKey) {
      this.logger.warn(
        'AI_GATEWAY_API_KEY not configured - AI features disabled',
      );
      this.gateway = null;
    } else {
      this.gateway = createGateway({ apiKey });
      this.logger.log('AI Gateway configured');
    }
  }

  isAvailable(): boolean {
    return this.gateway !== null;
  }

  /**
   * Generate text completion
   * Model format: "provider/model" (e.g., "groq/gpt-oss-120b")
   */
  async generateText(request: ChatRequest): Promise<string> {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }

    this.logger.debug(`Generating text: model=${request.model}`);

    const model = this.gateway.languageModel(request.model);

    const { text } = await generateText({
      model,
      messages: request.messages,
      temperature: request.temperature ?? 0.7,
    });

    return text;
  }

  /**
   * Stream chat with tool support - AI decides when to use tools
   * Model format: "provider/model" (e.g., "groq/gpt-oss-120b")
   */
  async *streamWithTools(
    request: ChatWithToolsRequest,
  ): AsyncGenerator<StreamEvent> {
    if (!this.gateway) {
      yield { type: 'error', error: 'AI Gateway not configured' };
      return;
    }

    this.logger.debug(
      `Streaming with tools: model=${request.model}, tools=${Object.keys(request.tools).join(', ')}`,
    );

    const model = this.gateway.languageModel(request.model);

    // Build tools object for streamText
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const aiTools: Record<string, any> = {};
    for (const [name, def] of Object.entries(request.tools)) {
      aiTools[name] = {
        description: def.description,
        parameters: def.parameters,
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
        tools: aiTools,
        stopWhen: stepCountIs(request.maxSteps ?? 5),
        temperature: request.temperature ?? 0.7,
      });

      for await (const part of result.fullStream) {
        switch (part.type) {
          case 'tool-call':
            yield {
              type: 'tool_call',
              toolCall: {
                id: part.toolCallId,
                name: part.toolName,
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                arguments: (part as any).input ?? {},
              },
            };
            break;

          case 'tool-result':
            yield {
              type: 'tool_result',
              toolResult: {
                id: part.toolCallId,
                name: part.toolName,
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                result: (part as any).output,
              },
            };
            break;

          case 'text-delta':
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const text = (part as any).text || (part as any).textDelta;
            if (text) {
              yield { type: 'chunk', content: text };
            }
            break;

          case 'error':
            yield { type: 'error', error: String(part.error) };
            break;
        }
      }

      yield { type: 'done' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Stream with tools error: ${message}`);
      yield { type: 'error', error: message };
    }
  }
}
