import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PostHog } from 'posthog-node';
import type { PosthogFeatureFlagKey } from '../analytics/posthog-feature-flag-keys';

const ORGANIZATION_GROUP_TYPE = 'organization';
const CACHE_TTL_MS = 60_000;

interface CacheEntry {
  enabled: boolean;
  expiresAt: number;
}

@Injectable()
export class PosthogFeatureFlagService implements OnModuleDestroy {
  private readonly logger = new Logger(PosthogFeatureFlagService.name);
  private readonly client: PostHog | null;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('POSTHOG_PROJECT_API_KEY', '');
    const host = this.configService.get<string>('POSTHOG_HOST', 'https://us.i.posthog.com');
    const personalApiKey = this.configService.get<string>('POSTHOG_PERSONAL_API_KEY', '');

    if (!apiKey) {
      this.client = null;
      this.logger.warn('POSTHOG_PROJECT_API_KEY not configured - feature flags disabled');
      return;
    }

    this.client = new PostHog(apiKey, {
      host,
      personalApiKey: personalApiKey || undefined,
      featureFlagsPollingInterval: personalApiKey ? 30_000 : undefined,
    });
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async isEnabledForOrganization(
    flagKey: PosthogFeatureFlagKey,
    organizationId: string | undefined,
  ): Promise<boolean> {
    if (!organizationId || !this.client) {
      return false;
    }

    const cacheKey = `${flagKey}:${organizationId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.enabled;
    }

    try {
      const flags = await this.client.evaluateFlags(`org:${organizationId}`, {
        flagKeys: [flagKey],
        groups: { [ORGANIZATION_GROUP_TYPE]: organizationId },
        onlyEvaluateLocally: false,
      });
      const enabled = flags.isEnabled(flagKey);
      this.cache.set(cacheKey, { enabled, expiresAt: Date.now() + CACHE_TTL_MS });
      return enabled;
    } catch (error) {
      this.logger.warn(`PostHog feature flag evaluation failed for ${flagKey}`, error);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) return;
    await this.client.shutdown();
  }
}
