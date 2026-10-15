import { Module } from '@nestjs/common';
import { ClientsModule } from '../common';
import { RedisModule } from '../redis';
import { MeetingSharesModule } from '../meeting-shares/meeting-shares.module';
import { AiModule } from '../ai';
import { TeamsController } from './teams.controller';
import { TeamsWebhookController } from './teams-webhook.controller';
import { TeamsChannelMonitorsController } from './teams-channel-monitors.controller';
import { TeamsProactiveController } from './teams-proactive.controller';
import { TeamsApiService } from './teams-api.service';
import { TeamsOAuthService } from './teams-oauth.service';
import { TeamsUserMatcherService } from './teams-user-matcher.service';
import { TeamsEventsService } from './teams-events.service';
import { TeamsShareService } from './teams-share.service';
import { TeamsProactiveService } from './teams-proactive.service';
import { TeamsChannelMonitorService } from './teams-channel-monitor.service';
import { TeamsMessageFilterService } from './teams-message-filter.service';
import { TeamsMessageBufferService } from './teams-message-buffer.service';
import { TeamsSuggestionController } from './suggestions/teams-suggestion.controller';
import { TeamsSuggestionService } from './suggestions/teams-suggestion.service';
import { TeamsInternalController, TeamsInternalService } from './internal';
import { TeamsChatSdkFeatureFlagService } from './chat-sdk/teams-chat-sdk-feature-flag.service';
import { TeamsChatSdkRuntimeService } from './chat-sdk/teams-chat-sdk-runtime.service';
import { TeamsChatSdkAgentService } from './chat-sdk/teams-chat-sdk-agent.service';
import { TeamsChatSdkCommandService } from './chat-sdk/teams-chat-sdk-command.service';
import { TeamsConversationStateService } from './chat-sdk/teams-conversation-state.service';
import { TeamsPrincipalResolverService } from './chat-sdk/teams-principal-resolver.service';

@Module({
  imports: [ClientsModule, RedisModule, AiModule, MeetingSharesModule],
  controllers: [
    TeamsController,
    TeamsWebhookController,
    TeamsChannelMonitorsController,
    TeamsProactiveController,
    TeamsSuggestionController,
    TeamsInternalController,
  ],
  providers: [
    TeamsApiService,
    TeamsOAuthService,
    TeamsUserMatcherService,
    TeamsEventsService,
    TeamsShareService,
    TeamsProactiveService,
    TeamsChannelMonitorService,
    TeamsMessageFilterService,
    TeamsMessageBufferService,
    TeamsSuggestionService,
    TeamsInternalService,
    TeamsChatSdkFeatureFlagService,
    TeamsChatSdkRuntimeService,
    TeamsChatSdkAgentService,
    TeamsChatSdkCommandService,
    TeamsConversationStateService,
    TeamsPrincipalResolverService,
  ],
  exports: [
    TeamsApiService,
    TeamsUserMatcherService,
    TeamsEventsService,
    TeamsShareService,
    TeamsProactiveService,
    TeamsSuggestionService,
  ],
})
export class TeamsModule {}
