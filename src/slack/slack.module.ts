import { Module } from '@nestjs/common';
import { SlackController } from './slack.controller';
import { SlackEventsController } from './slack-events.controller';
import { SlackCommandsController } from './slack-commands.controller';
import { SlackInteractiveController } from './slack-interactive.controller';
import { SlackOAuthService } from './slack-oauth.service';
import { SlackApiService } from './slack-api.service';
import { SlackUserMatcherService } from './slack-user-matcher.service';
import { SlackReactionsService } from './slack-reactions.service';
import { SlackEventsService } from './slack-events.service';
import { SlackCommandsService } from './slack-commands.service';
import { SlackInteractiveService } from './slack-interactive.service';
import { SlackModalsService } from './slack-modals.service';
import { SlackRateLimiterService } from './slack-rate-limiter.service';
import { SlackErrorTrackerService } from './slack-error-tracker.service';
// AI
import { AiModule } from '../ai';
// Agent services (Phase 7)
import { SlackAgentService, IntentParserService } from './agent';
// Suggestion services
import { SuggestionController } from './suggestions/suggestion.controller';
import { SuggestionService } from './suggestions/suggestion.service';
import { SuggestionRulesService } from './suggestions/suggestion-rules.service';
import { SuggestionAIService } from './suggestions/suggestion-ai.service';
import { RecipientResolverService } from './suggestions/recipient-resolver.service';

@Module({
  imports: [AiModule],
  controllers: [
    SlackController,
    SlackEventsController,
    SlackCommandsController,
    SlackInteractiveController,
    SuggestionController,
  ],
  providers: [
    SlackRateLimiterService,
    SlackErrorTrackerService,
    SlackOAuthService,
    SlackApiService,
    SlackUserMatcherService,
    SlackReactionsService,
    SlackEventsService,
    SlackCommandsService,
    SlackInteractiveService,
    SlackModalsService,
    // Suggestion services
    SuggestionService,
    SuggestionRulesService,
    SuggestionAIService,
    RecipientResolverService,
    // Agent services (Phase 7)
    SlackAgentService,
    IntentParserService,
  ],
  exports: [
    SlackRateLimiterService,
    SlackErrorTrackerService,
    SlackApiService,
    SlackUserMatcherService,
    SlackReactionsService,
    SlackEventsService,
    SlackCommandsService,
    SlackInteractiveService,
    SlackModalsService,
    // Suggestion services
    SuggestionService,
    SuggestionRulesService,
    // Agent services (Phase 7)
    SlackAgentService,
    IntentParserService,
  ],
})
export class SlackModule {}
