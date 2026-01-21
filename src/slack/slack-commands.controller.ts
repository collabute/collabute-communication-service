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
import { SlackCommandsService } from './slack-commands.service';
import {
  SlackCommandPayloadSchema,
  type SlackCommandPayload,
  type SlackCommandResponse,
} from './types/commands.types';

@Controller('slack/commands')
@Public()
export class SlackCommandsController {
  private readonly logger = new Logger(SlackCommandsController.name);

  constructor(private readonly commandsService: SlackCommandsService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(SlackSignatureGuard)
  async handleCommand(
    @Body() body: SlackCommandPayload,
  ): Promise<SlackCommandResponse> {
    const parsed = SlackCommandPayloadSchema.safeParse(body);

    if (!parsed.success) {
      this.logger.error('Invalid Slack command payload', parsed.error);
      return {
        response_type: 'ephemeral',
        text: 'Invalid command payload received.',
      };
    }

    const payload = parsed.data;

    this.logger.log(
      `Received command: ${payload.command} "${payload.text}" from ${payload.user_name} in ${payload.channel_name}`,
    );

    try {
      return await this.commandsService.handleCommand(payload);
    } catch (error) {
      this.logger.error('Failed to process command', error);
      return {
        response_type: 'ephemeral',
        text: 'An error occurred processing your command. Please try again.',
      };
    }
  }
}
