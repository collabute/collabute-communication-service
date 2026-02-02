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
// Channel monitor + filtering
import { SlackChannelMonitorController } from './slack-channel-monitor.controller';
import { SlackChannelMonitorService } from './slack-channel-monitor.service';
import { SlackMessageFilterService } from './slack-message-filter.service';
import { SlackMessageBufferService } from './slack-message-buffer.service';
// Agent services
import { SlackAgentService } from './agent';
// Internal API services
import {
  SlackInternalController,
  SlackInternalService,
} from './internal';
import { SlackDecisionExtractorService } from '../context-graph/slack-decision-extractor.service';
import { ClientsModule } from '../common';
import { RedisModule } from '../redis';
// AI (still needed for SuggestionAIService)
import { AiModule } from '../ai';
// Suggestion services
import { SuggestionController } from './suggestions/suggestion.controller';
import { SuggestionService } from './suggestions/suggestion.service';
import { SuggestionRulesService } from './suggestions/suggestion-rules.service';
import { SuggestionAIService } from './suggestions/suggestion-ai.service';
import { RecipientResolverService } from './suggestions/recipient-resolver.service';

@Module({
  imports: [ClientsModule, RedisModule, AiModule],
  controllers: [
    SlackController,
    SlackEventsController,
    SlackCommandsController,
    SlackInteractiveController,
    SuggestionController,
    SlackChannelMonitorController,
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
    // Suggestion services
    SuggestionService,
    SuggestionRulesService,
    SuggestionAIService,
    RecipientResolverService,
    // Channel monitor + filtering
    SlackChannelMonitorService,
    SlackMessageFilterService,
    SlackMessageBufferService,
    // Agent services
    SlackAgentService,
    // Internal API
    SlackInternalService,
    // Decision extraction (moved from ContextGraphModule to break circular dep)
    SlackDecisionExtractorService,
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
    // Channel monitor + filtering
    SlackChannelMonitorService,
    SlackMessageFilterService,
    SlackMessageBufferService,
    // Agent services
    SlackAgentService,
    // Decision extraction
    SlackDecisionExtractorService,
  ],
})
export class SlackModule {}
