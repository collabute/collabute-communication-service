import { Injectable, Logger } from '@nestjs/common';
import { SlackCommandsService } from '../slack-commands.service';
import { SlackEventsService } from '../slack-events.service';
import { SlackInteractiveService } from '../slack-interactive.service';
import {
  SlackCommandPayloadSchema,
  type SlackCommandResponse,
} from '../types/commands.types';
import {
  SlackEventPayloadSchema,
  type SlackEventCallback,
} from '../types/events.types';
import {
  SlackInteractivePayloadSchema,
  type ViewSubmissionResponse,
} from '../types/interactive.types';
import type { SlackWebhookRequestSummary } from './slack-chat-sdk.types';

export interface SlackLegacyWebhookResponse {
  body: string | object;
  headers?: Record<string, string>;
  status: number;
}

@Injectable()
export class SlackLegacyWebhookService {
  private readonly logger = new Logger(SlackLegacyWebhookService.name);

  constructor(
    private readonly commandsService: SlackCommandsService,
    private readonly eventsService: SlackEventsService,
    private readonly interactiveService: SlackInteractiveService,
  ) {}

  async handle(summary: SlackWebhookRequestSummary): Promise<SlackLegacyWebhookResponse> {
    switch (summary.kind) {
      case 'url_verification':
      case 'event_callback':
        return this.handleEvent(summary);

      case 'interactive':
        return this.handleInteractive(summary);

      case 'slash_command':
        return this.handleCommand(summary);

      default:
        return {
          body: 'ok',
          status: 200,
        };
    }
  }

  private async handleCommand(
    summary: SlackWebhookRequestSummary,
  ): Promise<SlackLegacyWebhookResponse> {
    const parsed = SlackCommandPayloadSchema.safeParse(summary.payload);
    if (!parsed.success) {
      this.logger.error('Invalid Slack command payload', parsed.error);
      return {
        body: {
          response_type: 'ephemeral',
          text: 'Invalid command payload received.',
        } satisfies SlackCommandResponse,
        status: 200,
      };
    }

    try {
      const response = await this.commandsService.handleCommand(parsed.data);
      return {
        body: response,
        status: 200,
      };
    } catch (error) {
      this.logger.error('Failed to process Slack command', error);
      return {
        body: {
          response_type: 'ephemeral',
          text: 'An error occurred processing your command. Please try again.',
        } satisfies SlackCommandResponse,
        status: 200,
      };
    }
  }

  private async handleEvent(
    summary: SlackWebhookRequestSummary,
  ): Promise<SlackLegacyWebhookResponse> {
    const parsed = SlackEventPayloadSchema.safeParse(summary.payload);
    if (!parsed.success) {
      this.logger.error('Invalid Slack event payload', parsed.error);
      return {
        body: 'ok',
        status: 200,
      };
    }

    if (parsed.data.type === 'url_verification') {
      return {
        body: { challenge: parsed.data.challenge },
        status: 200,
      };
    }

    setImmediate(() => {
      this.eventsService
        .handleEvent(parsed.data as SlackEventCallback)
        .catch((error) => {
          this.logger.error('Failed to process legacy Slack event', error);
        });
    });

    return {
      body: 'ok',
      status: 200,
    };
  }

  private async handleInteractive(
    summary: SlackWebhookRequestSummary,
  ): Promise<SlackLegacyWebhookResponse> {
    const parsed = SlackInteractivePayloadSchema.safeParse(summary.payload);
    if (!parsed.success) {
      this.logger.error('Invalid Slack interactive payload', parsed.error);
      return {
        body: '',
        status: 200,
      };
    }

    try {
      const response = await this.interactiveService.handleInteraction(
        parsed.data,
      );

      if (response) {
        return {
          body: response satisfies ViewSubmissionResponse,
          status: 200,
        };
      }

      return {
        body: '',
        status: 200,
      };
    } catch (error) {
      this.logger.error('Failed to handle legacy interactive payload', error);
      return {
        body: '',
        status: 200,
      };
    }
  }
}
