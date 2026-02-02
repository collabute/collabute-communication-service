import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ArrayMaxSize,
} from 'class-validator';
import {
  CurrentUser,
  InternalAuthGuard,
  type RequestUser,
} from '../common';
import { SlackChannelMonitorService } from './slack-channel-monitor.service';

class CreateMonitorDto {
  @IsString()
  @IsNotEmpty()
  channelId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  channelName?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50)
  filterKeywords?: string[];

  @IsOptional()
  @IsBoolean()
  monitorThreads?: boolean;
}

class UpdateMonitorDto {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50)
  filterKeywords?: string[];

  @IsOptional()
  @IsBoolean()
  monitorThreads?: boolean;
}

@Controller('slack/channel-monitors')
@UseGuards(InternalAuthGuard)
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
export class SlackChannelMonitorController {
  private readonly logger = new Logger(SlackChannelMonitorController.name);

  constructor(private readonly monitorService: SlackChannelMonitorService) {}

  @Get()
  async list(@CurrentUser() user: RequestUser) {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }
    return this.monitorService.listByOrganization(user.organizationId);
  }

  @Post()
  async create(
    @CurrentUser() user: RequestUser,
    @Body() input: CreateMonitorDto,
  ) {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(
      `Creating channel monitor: org=${user.organizationId}, channel=${input.channelId}`,
    );
    return this.monitorService.create(user.organizationId, input);
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() input: UpdateMonitorDto,
  ) {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const updated = await this.monitorService.update(
      id,
      user.organizationId,
      input,
    );

    if (!updated) {
      throw new NotFoundException('Channel monitor not found');
    }

    return updated;
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
  ) {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const deleted = await this.monitorService.remove(id, user.organizationId);
    if (!deleted) {
      throw new NotFoundException('Channel monitor not found');
    }

    return { message: 'Channel monitor removed' };
  }
}
