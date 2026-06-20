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
import { Permission, RequirePermissions } from '../common/guards/permissions.guard';
import { TeamsProactiveService } from './teams-proactive.service';
import {
  TeamsProactiveRunSchema,
  UpdateTeamsProactiveConfigSchema,
  type TeamsProactiveConfig,
  type TeamsProactiveRunInput,
  type TeamsProactiveRunResult,
  type UpdateTeamsProactiveConfigInput,
} from './teams.types';

@Controller('teams/proactive')
@UseGuards(InternalAuthGuard)
export class TeamsProactiveController {
  constructor(private readonly proactiveService: TeamsProactiveService) {}

  @Get('config')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getConfig(@CurrentUser() user: RequestUser): Promise<TeamsProactiveConfig> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }
    return this.proactiveService.getConfig(user.organizationId);
  }

  @Patch('config')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async updateConfig(
    @CurrentUser() user: RequestUser,
    @Body() input: UpdateTeamsProactiveConfigInput,
  ): Promise<TeamsProactiveConfig> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = UpdateTeamsProactiveConfigSchema.parse(input);
    return this.proactiveService.updateConfig(user.organizationId, validated);
  }

  @Post('run')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async run(
    @CurrentUser() user: RequestUser,
    @Body() input: TeamsProactiveRunInput,
  ): Promise<TeamsProactiveRunResult> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = TeamsProactiveRunSchema.parse(input);
    return this.proactiveService.run(user.organizationId, user.id, validated);
  }
}
