import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Logger,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser, InternalAuthGuard, type RequestUser } from '../../common';
import { SuggestionService } from './suggestion.service';
import {
  SuggestionQuerySchema,
  UpdateSuggestionSchema,
  SnoozeSuggestionSchema,
  type SuggestionQueryInput,
  type UpdateSuggestionInput,
  type SnoozeSuggestionInput,
  type SlackSuggestion,
  type ContextType,
} from './suggestion.types';

interface SuggestionListResponse {
  suggestions: SlackSuggestion[];
  total: number;
  limit: number;
  offset: number;
}

@Controller('slack/suggestions')
@UseGuards(InternalAuthGuard)
export class SuggestionController {
  private readonly logger = new Logger(SuggestionController.name);

  constructor(private readonly suggestionService: SuggestionService) {}

  /**
   * Get pending suggestions for the current user
   */
  @Get()
  async getSuggestions(
    @CurrentUser() user: RequestUser,
    @Query() query: SuggestionQueryInput,
  ): Promise<SuggestionListResponse> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SuggestionQuerySchema.parse(query);
    const { suggestions, total } = await this.suggestionService.getSuggestions(
      user.organizationId,
      user.id,
      validated,
    );

    return {
      suggestions,
      total,
      limit: validated.limit,
      offset: validated.offset,
    };
  }

  /**
   * Get suggestions for a specific context (meeting, task, etc.)
   */
  @Get('context/:contextType/:contextId')
  async getSuggestionsForContext(
    @CurrentUser() user: RequestUser,
    @Param('contextType') contextType: string,
    @Param('contextId') contextId: string,
  ): Promise<SlackSuggestion[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.debug(`Getting suggestions for ${contextType}:${contextId}`);

    return this.suggestionService.getSuggestionsForContext(
      user.organizationId,
      user.id,
      contextType as ContextType,
      contextId,
    );
  }

  /**
   * Get a single suggestion by ID
   */
  @Get(':id')
  async getSuggestion(
    @CurrentUser() user: RequestUser,
    @Param('id') suggestionId: string,
  ): Promise<SlackSuggestion> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.suggestionService.getSuggestion(
      suggestionId,
      user.organizationId,
    );
  }

  /**
   * Approve and send a suggestion
   */
  @Post(':id/send')
  async sendSuggestion(
    @CurrentUser() user: RequestUser,
    @Param('id') suggestionId: string,
  ): Promise<SlackSuggestion> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Sending suggestion ${suggestionId}`);
    return this.suggestionService.sendSuggestion(
      suggestionId,
      user.organizationId,
    );
  }

  /**
   * Skip/dismiss a suggestion
   */
  @Post(':id/skip')
  async skipSuggestion(
    @CurrentUser() user: RequestUser,
    @Param('id') suggestionId: string,
  ): Promise<SlackSuggestion> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    this.logger.log(`Skipping suggestion ${suggestionId}`);
    return this.suggestionService.skipSuggestion(
      suggestionId,
      user.organizationId,
    );
  }

  /**
   * Edit a suggestion before sending
   */
  @Post(':id/edit')
  async editSuggestion(
    @CurrentUser() user: RequestUser,
    @Param('id') suggestionId: string,
    @Body() input: UpdateSuggestionInput,
  ): Promise<SlackSuggestion> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = UpdateSuggestionSchema.parse(input);
    this.logger.log(`Editing suggestion ${suggestionId}`);
    return this.suggestionService.editSuggestion(
      suggestionId,
      user.organizationId,
      validated,
    );
  }

  /**
   * Snooze a suggestion until a future time.
   */
  @Post(':id/snooze')
  async snoozeSuggestion(
    @CurrentUser() user: RequestUser,
    @Param('id') suggestionId: string,
    @Body() input: SnoozeSuggestionInput,
  ): Promise<SlackSuggestion> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = SnoozeSuggestionSchema.parse(input);
    return this.suggestionService.snoozeSuggestion(
      suggestionId,
      user.organizationId,
      validated,
    );
  }
}
