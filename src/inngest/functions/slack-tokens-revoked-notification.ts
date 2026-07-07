import { looksLikeSlackUserId } from '../../slack/slack-installer-id.util';

export interface SlackTokensRevokedNotificationInput {
  organizationId: string;
  installerUserId: string | null;
  hasBotTokenRevocation: boolean;
}

export interface SlackDisconnectedNotification {
  userId: string;
  organizationId: string;
  type: 'INTEGRATION_DISCONNECTED';
  title: string;
  description: string;
  metadata: { integration: 'slack' };
}

/**
 * Pure decision function: should a tokens_revoked event produce a
 * disconnected-notification payload, and for whom? Extracted so this logic
 * is unit-testable without an Inngest function-execution harness (this repo
 * has none for `slack-event.functions.ts`).
 */
export function buildSlackTokensRevokedNotification(
  input: SlackTokensRevokedNotificationInput,
): SlackDisconnectedNotification | null {
  if (!input.hasBotTokenRevocation) return null;
  if (!input.installerUserId) return null;
  // Legacy rows may still hold a raw Slack user id (pre-fix); skip rather
  // than send the gateway a notification for an id it can't resolve.
  if (looksLikeSlackUserId(input.installerUserId)) return null;

  return {
    userId: input.installerUserId,
    organizationId: input.organizationId,
    type: 'INTEGRATION_DISCONNECTED',
    title: 'Slack disconnected',
    description:
      'Your Slack workspace was disconnected from Collabute (Slack reported the connection was revoked). Reconnect it in Settings to keep using it.',
    metadata: { integration: 'slack' },
  };
}
