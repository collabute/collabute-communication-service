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
import { Public, SlackSignatureGuard } from '../common';
import { SlackEventsService } from './slack-events.service';
import { SlackEventPayloadSchema } from './types/events.types';

// Raw body type for URL verification (before schema validation)
interface SlackRawBody {
  type?: string;
  challenge?: string;
  token?: string;
  [key: string]: unknown;
}

@Controller('slack/events')
@Public()
export class SlackEventsController {
  private readonly logger = new Logger(SlackEventsController.name);

  constructor(private readonly eventsService: SlackEventsService) {}

  /**
   * Slack Events API endpoint
   * Handles URL verification and event callbacks
   * Signature is verified by SlackSignatureGuard
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(SlackSignatureGuard)
  async handleEvent(
    @Body() body: SlackRawBody,
    @Headers('x-slack-retry-num') retryNum?: string,
    @Headers('x-slack-retry-reason') retryReason?: string,
  ): Promise<string | { challenge: string }> {
    // Handle URL verification challenge
    if (body?.type === 'url_verification' && body.challenge) {
      this.logger.log('Responding to Slack URL verification challenge');
      return { challenge: body.challenge };
    }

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

    // Only process event callbacks (not url_verification)
    if (payload.type === 'event_callback') {
      // Handle event callbacks asynchronously
      // Return 200 immediately, process in background via Inngest
      setImmediate(() => {
        this.eventsService.handleEvent(payload).catch((error) => {
          this.logger.error('Failed to process Slack event', error);
        });
      });
    }

    return 'ok';
  }
}
