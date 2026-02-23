import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PostHog } from 'posthog-node';

@Injectable()
export class PosthogAnalyticsService implements OnModuleDestroy {
  private readonly logger = new Logger(PosthogAnalyticsService.name);
  private readonly client: PostHog | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('POSTHOG_PROJECT_API_KEY', '');
    const host = this.configService.get<string>(
      'POSTHOG_HOST',
      'https://us.i.posthog.com',
    );

    if (!apiKey) {
      this.client = null;
      this.logger.warn(
        'POSTHOG_PROJECT_API_KEY not configured - custom analytics disabled',
      );
      return;
    }

    this.client = new PostHog(apiKey, { host });
  }

  capture(input: {
    event: string;
    distinctId?: string;
    traceId?: string;
    groups?: Record<string, string>;
    properties?: Record<string, unknown>;
  }): void {
    if (!this.client) return;

    this.client.capture({
      event: input.event,
      distinctId: input.distinctId || 'system',
      groups: input.groups,
      properties: {
        traceId: input.traceId,
        ...input.properties,
      },
    });
  }

  async flush(): Promise<void> {
    if (!this.client) return;
    await this.client.flush();
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) return;
    await this.client.shutdown();
  }
}
