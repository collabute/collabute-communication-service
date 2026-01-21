import {
  Controller,
  Post,
  Body,
  Headers,
  Logger,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { SlackSignatureGuard } from '../common';
import { SlackEventsService } from './slack-events.service';
import {
  SlackEventPayloadSchema,
  type SlackEventPayload,
} from './types/events.types';

@Controller('slack/events')
export class SlackEventsController {
  private readonly logger = new Logger(SlackEventsController.name);

  constructor(private readonly eventsService: SlackEventsService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(SlackSignatureGuard)
  async handleEvent(
    @Body() body: SlackEventPayload,
    @Headers('x-slack-retry-num') retryNum?: string,
    @Headers('x-slack-retry-reason') retryReason?: string,
  ): Promise<string | { challenge: string }> {
    // Log retry information if present
    if (retryNum) {
      this.logger.warn(
        `Slack retry #${retryNum}, reason: ${retryReason ?? 'unknown'}`,
      );
    }

    const parsed = SlackEventPayloadSchema.safeParse(body);
    if (!parsed.success) {
      this.logger.error('Invalid Slack event payload', parsed.error);
      return 'ok';
    }

    const payload = parsed.data;

    // Handle URL verification challenge
    if (payload.type === 'url_verification') {
      this.logger.log('Responding to Slack URL verification challenge');
      return { challenge: payload.challenge };
    }

    // Handle event callbacks asynchronously
    // Return 200 immediately, process in background via Inngest
    setImmediate(() => {
      this.eventsService.handleEvent(payload).catch((error) => {
        this.logger.error('Failed to process Slack event', error);
      });
    });

    return 'ok';
  }
}
