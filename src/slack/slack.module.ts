import { Module } from '@nestjs/common';
import { SlackController } from './slack.controller';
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
import { SlackChannelMonitorService } from './slack-channel-monitor.service';
import { SlackMessageFilterService } from './slack-message-filter.service';
import { SlackMessageBufferService } from './slack-message-buffer.service';
// Agent services
import { SlackAgentService } from './agent';
// Internal API services
import { SlackInternalController, SlackInternalService } from './internal';
import { SlackDecisionExtractorService } from '../context-graph/slack-decision-extractor.service';
import { ClientsModule, GatewayMemoryClient } from '../common';
import { RedisModule } from '../redis';
import { MeetingSharesModule } from '../meeting-shares/meeting-shares.module';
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
import { SlackWebhookController } from './chat-sdk/slack-webhook.controller';
import { SlackWebhookRouterService } from './chat-sdk/slack-webhook-router.service';
import { SlackLegacyWebhookService } from './chat-sdk/slack-legacy-webhook.service';
import { SlackChatSdkFeatureFlagService } from './chat-sdk/slack-chat-sdk-feature-flag.service';
import { SlackChatSdkRuntimeService } from './chat-sdk/slack-chat-sdk-runtime.service';
import { SlackChatSdkAgentService } from './chat-sdk/slack-chat-sdk-agent.service';
import { SlackChatSdkCommandService } from './chat-sdk/slack-chat-sdk-command.service';
import { SlackConversationStateService } from './chat-sdk/slack-conversation-state.service';
import { SlackPrincipalResolverService } from './chat-sdk/slack-principal-resolver.service';
import { SlackMeetingStreamMapperService } from './chat-sdk/slack-meeting-stream-mapper.service';
import { MeetingServiceAgentBackend } from './chat-sdk/meeting-service-agent.backend';

@Module({
  imports: [ClientsModule, RedisModule, AiModule, MeetingSharesModule],
  controllers: [
    SlackController,
    SlackWebhookController,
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
    SlackWebhookRouterService,
    SlackLegacyWebhookService,
    SlackChatSdkFeatureFlagService,
    SlackChatSdkRuntimeService,
    SlackChatSdkAgentService,
    SlackChatSdkCommandService,
    SlackConversationStateService,
    SlackPrincipalResolverService,
    SlackMeetingStreamMapperService,
    MeetingServiceAgentBackend,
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
    SlackWebhookRouterService,
    SlackChatSdkFeatureFlagService,
    SlackChatSdkRuntimeService,
    SlackChatSdkAgentService,
    SlackChatSdkCommandService,
    SlackConversationStateService,
    SlackPrincipalResolverService,
    SlackMeetingStreamMapperService,
    MeetingServiceAgentBackend,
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
