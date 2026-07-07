import { Injectable, Logger } from '@nestjs/common';
import { InboxClient, IntegrationSource } from './clients/inbox.client';

const INTEGRATION_LABELS: Record<IntegrationSource, string> = {
  slack: 'Slack',
  teams: 'Microsoft Teams',
};

// Workspaces/tenants connected before `installerUserId` columns were switched
// to store the Collabute user id may still carry a raw provider user id on
// file until reconnected. Slack user ids look like "U0123ABCDE" — all
// uppercase letters/digits starting with "U" — while Collabute ids (cuid2)
// are lowercase. Guard against sending the gateway a notification addressed
// to a provider id, which fails FK validation.
const SLACK_USER_ID_PATTERN = /^U[A-Z0-9]+$/;

function looksLikeSlackUserId(value: string): boolean {
  return SLACK_USER_ID_PATTERN.test(value);
}

export interface IntegrationNotificationOptions {
  organizationId: string;
  description: string;
}

/**
 * Shared connect/disconnect notification helper for Slack + Teams
 * integrations. Centralizes the "is there a usable installing user"
 * guard (including the legacy-Slack-id check) and the title/category
 * boilerplate that would otherwise be copy-pasted at every OAuth
 * connect/disconnect and webhook bot-removal call site.
 */
@Injectable()
export class IntegrationNotificationService {
  private readonly logger = new Logger(IntegrationNotificationService.name);

  constructor(private readonly inbox: InboxClient) {}

  notifyConnected(
    userId: string | null | undefined,
    source: IntegrationSource,
    options: IntegrationNotificationOptions,
  ): void {
    const label = INTEGRATION_LABELS[source];

    if (!userId) {
      this.logger.warn(
        `Skipped ${label} connected notification for org ${options.organizationId}: no installing user on OAuth state`,
      );
      return;
    }

    void this.inbox.createIntegrationNotification({
      userId,
      organizationId: options.organizationId,
      type: 'INTEGRATION_CONNECTED',
      title: `${label} connected`,
      description: options.description,
      metadata: { integration: source },
    });
  }

  notifyDisconnected(
    userId: string | null | undefined,
    source: IntegrationSource,
    options: IntegrationNotificationOptions,
  ): void {
    const label = INTEGRATION_LABELS[source];

    if (!userId) {
      this.logger.warn(
        `Skipped ${label} disconnected notification for org ${options.organizationId}: no installer on file`,
      );
      return;
    }

    if (source === 'slack' && looksLikeSlackUserId(userId)) {
      this.logger.warn(
        `Skipped Slack disconnected notification for org ${options.organizationId}: stored installerUserId is a legacy Slack user id, not a Collabute user id (resolves on reconnect)`,
      );
      return;
    }

    void this.inbox.createIntegrationNotification({
      userId,
      organizationId: options.organizationId,
      type: 'INTEGRATION_DISCONNECTED',
      title: `${label} disconnected`,
      description: options.description,
      metadata: { integration: source },
    });
  }
}
