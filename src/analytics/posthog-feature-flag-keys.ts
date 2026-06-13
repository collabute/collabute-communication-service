/**
 * Canonical PostHog feature flag keys used by collabute-communication-service.
 * Flags are organization-scoped (aggregation_group_type_index: 0).
 */
export const POSTHOG_FEATURE_FLAGS = {
  TEAMS_CHAT_SDK: 'teams-chat-sdk',
  SLACK_CHAT_SDK: 'slack-chat-sdk',
} as const;

export type PosthogFeatureFlagKey =
  (typeof POSTHOG_FEATURE_FLAGS)[keyof typeof POSTHOG_FEATURE_FLAGS];
