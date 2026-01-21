import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateText, createGateway } from 'ai';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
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
      this.logger.warn('AI_GATEWAY_API_KEY not configured - AI features disabled');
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
}
