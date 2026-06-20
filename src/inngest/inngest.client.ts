import { Inngest, EventSchemas } from 'inngest';
import type {
  NotificationSentEventData,
  SlackReactionEventData,
  SlackAppMentionEventData,
  SlackMessageEventData,
  SlackAppUninstalledEventData,
  SlackTokensRevokedEventData,
  SlackDecisionMarkedEventData,
  SuggestionGenerateEventData,
  SuggestionCreatedEventData,
  SuggestionSentEventData,
  SuggestionSkippedEventData,
  SuggestionReadyNotificationData,
  SlackProactiveTriggerEventData,
  TeamsProactiveTriggerEventData,
} from './inngest.types';

// Define event schemas for type safety
type CommunicationEvents = {
  'communication/notification.sent': {
    data: NotificationSentEventData;
  };
  'slack/reaction.added': {
    data: SlackReactionEventData;
  };
  'slack/reaction.removed': {
    data: SlackReactionEventData;
  };
  'slack/app.mention': {
    data: SlackAppMentionEventData;
  };
  'slack/message.received': {
    data: SlackMessageEventData;
  };
  'slack/app.uninstalled': {
    data: SlackAppUninstalledEventData;
  };
  'slack/tokens.revoked': {
    data: SlackTokensRevokedEventData;
  };
  'slack/decision.marked': {
    data: SlackDecisionMarkedEventData;
  };
  // Suggestion events
  'suggestion/generate': {
    data: SuggestionGenerateEventData;
  };
  'suggestion/created': {
    data: SuggestionCreatedEventData;
  };
  'suggestion/sent': {
    data: SuggestionSentEventData;
  };
  'suggestion/skipped': {
    data: SuggestionSkippedEventData;
  };
  // Cross-service notification event (meeting service listens)
  'notification/suggestion.ready': {
    data: SuggestionReadyNotificationData;
  };
  'slack/proactive.trigger': {
    data: SlackProactiveTriggerEventData;
  };
  'teams/proactive.trigger': {
    data: TeamsProactiveTriggerEventData;
  };
};

export const inngest = new Inngest({
  id: 'collabute-communication-service',
  schemas: new EventSchemas().fromRecord<CommunicationEvents>(),
});

export type InngestClient = typeof inngest;
