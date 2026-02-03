import {
  Controller,
  Post,
  Body,
  Logger,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { Public, SlackSignatureGuard } from '../common';
import { SlackInteractiveService } from './slack-interactive.service';
import {
  SlackInteractivePayloadSchema,
  type ViewSubmissionResponse,
} from './types/interactive.types';

// Slack sends interactive payloads as form-urlencoded with a 'payload' field
interface InteractiveRequestBody {
  payload: string;
}

@Controller('slack/interactive')
@Public()
export class SlackInteractiveController {
  private readonly logger = new Logger(SlackInteractiveController.name);

  constructor(private readonly interactiveService: SlackInteractiveService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(SlackSignatureGuard)
  async handleInteractive(
    @Body() body: InteractiveRequestBody,
  ): Promise<ViewSubmissionResponse | string> {
    // Parse the JSON payload
    let payload: unknown;
    try {
      payload = JSON.parse(body.payload);
    } catch {
      this.logger.error('Failed to parse interactive payload');
      return '';
    }

    // Validate the payload
    const parsed = SlackInteractivePayloadSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.error('Invalid interactive payload', parsed.error);
      return '';
    }

    this.logger.log(
      `Interactive: ${parsed.data.type} from ${parsed.data.user.username}`,
    );

    try {
      const response = await this.interactiveService.handleInteraction(
        parsed.data,
      );

      // Return the response if it's a view submission response
      if (response) {
        return response;
      }

      // Return empty for non-submission interactions
      return '';
    } catch (error) {
      this.logger.error('Failed to handle interactive payload', error);
      return '';
    }
  }
}
