import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser, InternalAuthGuard, type RequestUser } from '../../common';
import { Permission, RequirePermissions } from '../../common/guards/permissions.guard';
import {
  ListSuggestionsQuerySchema,
  SendSuggestionSchema,
  type ListSuggestionsQueryInput,
  type SendSuggestionInput,
  type TeamsSuggestionDto,
} from '../teams.types';
import { TeamsSuggestionService } from './teams-suggestion.service';

@Controller('teams/suggestions')
@UseGuards(InternalAuthGuard)
export class TeamsSuggestionController {
  constructor(private readonly suggestionService: TeamsSuggestionService) {}

  @Get()
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async list(
    @CurrentUser() user: RequestUser,
    @Query() query: ListSuggestionsQueryInput,
  ): Promise<TeamsSuggestionDto[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = ListSuggestionsQuerySchema.parse(query);
    return this.suggestionService.list(user.organizationId, user.id, validated);
  }

  @Post(':id/send')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async send(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() input: SendSuggestionInput,
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SendSuggestionSchema.parse(input ?? {});
    return this.suggestionService.send(
      user.organizationId,
      user.id,
      id,
      validated.messageOverride,
    );
  }

  @Post(':id/dismiss')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async dismiss(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
  ): Promise<{ success: boolean }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const success = await this.suggestionService.updateStatus(
      user.organizationId,
      id,
      'dismissed',
    );
    return { success };
  }
}
