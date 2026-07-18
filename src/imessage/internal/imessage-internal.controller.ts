import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Public } from '../../common';
import { InternalServiceGuard } from '../../common/guards';
import { ImessageService } from '../imessage.service';
import type { ImessageDirectMessageResult } from '../imessage.types';

@Controller('internal/imessage')
@Public()
@UseGuards(InternalServiceGuard)
export class ImessageInternalController {
  constructor(private readonly imessageService: ImessageService) {}

  @Get('status')
  async getStatus(
    @Headers('x-organization-id') organizationId: string,
    @Query('userId') userId?: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    return this.imessageService.getInternalStatus(organizationId, userId);
  }

  @Post('dm')
  async sendDirectMessage(
    @Headers('x-organization-id') organizationId: string,
    @Body()
    body: {
      reason?: 'after_meeting_announcement' | 'follow_up' | 'manual' | 'meeting_prep';
      text?: string;
      userId?: string;
    },
  ): Promise<ImessageDirectMessageResult> {
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    if (!body.userId || typeof body.userId !== 'string') {
      throw new BadRequestException('userId is required');
    }

    if (!body.text || typeof body.text !== 'string' || body.text.trim().length === 0) {
      throw new BadRequestException('text is required');
    }

    return this.imessageService.sendDirectMessageToUser(
      organizationId,
      body.userId,
      body.text.trim(),
      body.reason ?? 'manual',
    );
  }
}
