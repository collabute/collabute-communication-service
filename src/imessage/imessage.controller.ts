import { BadRequestException, Body, Controller, Get, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, InternalAuthGuard, type RequestUser } from '../common';
import { Permission, RequirePermissions } from '../common/guards/permissions.guard';
import { ImessageService } from './imessage.service';
import {
  UpdateImessageSettingsSchema,
  type ImessageSetupCodeResult,
  type ImessageStatus,
  type UpdateImessageSettingsInput,
} from './imessage.types';

@Controller('imessage')
@UseGuards(InternalAuthGuard)
export class ImessageController {
  constructor(private readonly imessageService: ImessageService) {}

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getStatus(@CurrentUser() user: RequestUser): Promise<ImessageStatus> {
    return this.imessageService.getStatusForUser(user);
  }

  @Post('setup-code')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async createSetupCode(@CurrentUser() user: RequestUser): Promise<ImessageSetupCodeResult> {
    return this.imessageService.createSetupCode(user);
  }

  @Patch('settings')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async updateSettings(
    @CurrentUser() user: RequestUser,
    @Body() body: UpdateImessageSettingsInput,
  ): Promise<ImessageStatus> {
    const validated = UpdateImessageSettingsSchema.parse(body);
    if (Object.keys(validated).length === 0) {
      throw new BadRequestException('At least one setting is required');
    }

    return this.imessageService.updateSettings(user, validated);
  }

  @Post('disable')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disable(@CurrentUser() user: RequestUser): Promise<ImessageStatus> {
    return this.imessageService.disableForUser(user);
  }
}
