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
// Agent services
import { SlackAgentService } from './agent';
// Internal API services
import { SlackInternalController, SlackInternalService } from './internal';
import { SlackDecisionExtractorService } from '../context-graph/slack-decision-extractor.service';
import { ClientsModule, GatewayMemoryClient } from '../common';
import { RedisModule } from '../redis';
// AI (still needed for SuggestionAIService)
import { AiModule } from '../ai';
// Suggestion services
import { SuggestionController } from './suggestions/suggestion.controller';
import { SuggestionService } from './suggestions/suggestion.service';
import { SuggestionRulesService } from './suggestions/suggestion-rules.service';
import { SuggestionAIService } from './suggestions/suggestion-ai.service';
import { RecipientResolverService } from './suggestions/recipient-resolver.service';
import { SlackShareService } from './slack-share.service';
import { SlackProactiveService } from './slack-proactive.service';
import { SlackProactiveController } from './slack-proactive.controller';
import { SlackChannelMonitorsController } from './slack-channel-monitors.controller';

@Module({
  imports: [ClientsModule, RedisModule, AiModule],
  controllers: [
    SlackController,
    SlackEventsController,
    SlackCommandsController,
    SlackInteractiveController,
    SuggestionController,
    SlackProactiveController,
    SlackChannelMonitorsController,
    // Internal API
    SlackInternalController,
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
    SlackShareService,
    SlackProactiveService,
    // Suggestion services
    SuggestionService,
    SuggestionRulesService,
    SuggestionAIService,
    RecipientResolverService,
    // Agent services
    SlackAgentService,
    // Internal API
    SlackInternalService,
    // Decision extraction (moved from ContextGraphModule to break circular dep)
    SlackDecisionExtractorService,
    // Memory injection client
    GatewayMemoryClient,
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
    SlackShareService,
    SlackProactiveService,
    // Suggestion services
    SuggestionService,
    SuggestionRulesService,
    // Agent services
    SlackAgentService,
    // Decision extraction
    SlackDecisionExtractorService,
  ],
})
export class SlackModule {}
