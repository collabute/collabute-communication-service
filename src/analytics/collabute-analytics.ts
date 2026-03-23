import { PosthogAnalyticsService } from '../ai';

export const COMMUNICATION_ANALYTICS_EVENTS = {
  WORKFLOW_STARTED: 'Workflow_Started',
  WORKFLOW_COMPLETED: 'Workflow_Completed',
  WORKFLOW_FAILED: 'Workflow_Failed',
  NOTIFICATION_ASSIGNMENT_RECEIVED: 'Notification_Assignment_Received',
  PERSONALIZATION_PREFERENCE_APPLIED: 'Personalization_PreferenceApplied',
} as const;

export type CommunicationAnalyticsEvent =
  (typeof COMMUNICATION_ANALYTICS_EVENTS)[keyof typeof COMMUNICATION_ANALYTICS_EVENTS];

type TrackCommunicationEventInput = {
  event: CommunicationAnalyticsEvent;
  distinctId?: string;
  organizationId?: string | null;
  traceId?: string;
  properties?: Record<string, unknown>;
};

export function trackCommunicationEvent(
  analytics: PosthogAnalyticsService | undefined,
  input: TrackCommunicationEventInput,
): void {
  if (!analytics) {
    return;
  }

  analytics.capture({
    event: input.event,
    distinctId: input.distinctId,
    traceId: input.traceId,
    groups: input.organizationId ? { organization: input.organizationId } : undefined,
    properties: {
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
      ...input.properties,
    },
  });
}
