import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser, InternalAuthGuard, type RequestUser } from '../common';
import {
  Permission,
  RequirePermissions,
} from '../common/guards/permissions.guard';
import { SlackProactiveService } from './slack-proactive.service';
import {
  SlackProactiveRunSchema,
  UpdateSlackProactiveConfigSchema,
  type SlackProactiveConfig,
  type SlackProactiveRunInput,
  type SlackProactiveRunResult,
  type UpdateSlackProactiveConfigInput,
} from './slack.types';

@Controller('slack/proactive')
@UseGuards(InternalAuthGuard)
export class SlackProactiveController {
  constructor(private readonly proactiveService: SlackProactiveService) {}

  @Get('config')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getConfig(
    @CurrentUser() user: RequestUser,
  ): Promise<SlackProactiveConfig> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }
    return this.proactiveService.getConfig(user.organizationId);
  }

  @Patch('config')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async updateConfig(
    @CurrentUser() user: RequestUser,
    @Body() input: UpdateSlackProactiveConfigInput,
  ): Promise<SlackProactiveConfig> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = UpdateSlackProactiveConfigSchema.parse(input);
    return this.proactiveService.updateConfig(user.organizationId, validated);
  }

  @Post('run')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async run(
    @CurrentUser() user: RequestUser,
    @Body() input: SlackProactiveRunInput,
  ): Promise<SlackProactiveRunResult> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SlackProactiveRunSchema.parse(input);
    return this.proactiveService.run(user.organizationId, user.id, validated);
  }
}

