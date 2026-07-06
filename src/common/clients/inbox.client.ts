import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type IntegrationNotificationType = 'INTEGRATION_CONNECTED' | 'INTEGRATION_DISCONNECTED';
export type IntegrationSource = 'slack' | 'teams';

export interface IntegrationNotificationInput {
  userId: string;
  organizationId: string;
  type: IntegrationNotificationType;
  title: string;
  description: string;
  metadata: { integration: IntegrationSource };
}

const TIMEOUT_MS = 5000;

/**
 * Client for gateway's internal inbox/notification-create endpoint.
 * Graceful fallback: logs and returns on any failure, never throws — a
 * notification failure must never block Slack/Teams OAuth or webhook flows.
 */
@Injectable()
export class InboxClient {
  private readonly logger = new Logger(InboxClient.name);
  private readonly gatewayUrl: string;
  private readonly internalKey: string;

  constructor(private readonly config: ConfigService) {
    this.gatewayUrl = this.config.get<string>('API_GATEWAY_URL') ?? 'http://localhost:8080';
    this.internalKey = this.config.get<string>('INTERNAL_SERVICE_KEY') ?? '';
  }

  async createIntegrationNotification(input: IntegrationNotificationInput): Promise<void> {
    const url = `${this.gatewayUrl}/api/inbox/internal/create`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-key': this.internalKey,
        },
        body: JSON.stringify({
          userId: input.userId,
          organizationId: input.organizationId,
          type: input.type,
          category: 'INTEGRATIONS',
          title: input.title,
          description: input.description,
          metadata: input.metadata,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorBody = await response.text().catch(() => 'Unknown error');
        this.logger.warn(`Gateway inbox create failed: ${response.status} - ${errorBody}`);
      }
    } catch (error) {
      this.logger.warn(
        `Failed to send ${input.type} notification for user ${input.userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
