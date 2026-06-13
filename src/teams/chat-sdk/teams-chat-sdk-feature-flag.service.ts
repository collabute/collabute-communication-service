import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { PosthogFeatureFlagService } from '../../ai/posthog-feature-flag.service';
import { POSTHOG_FEATURE_FLAGS } from '../../analytics/posthog-feature-flag-keys';
import { DrizzleService, teamsTenants } from '../../database';

@Injectable()
export class TeamsChatSdkFeatureFlagService {
  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly posthogFlags: PosthogFeatureFlagService,
  ) {}

  async isEnabledForOrganization(organizationId: string | undefined): Promise<boolean> {
    if (this.isForceDisabled() || !organizationId) {
      return false;
    }

    return this.posthogFlags.isEnabledForOrganization(
      POSTHOG_FEATURE_FLAGS.TEAMS_CHAT_SDK,
      organizationId,
    );
  }

  async isEnabledForTenant(tenantId: string): Promise<boolean> {
    if (this.isForceDisabled()) {
      return false;
    }

    const [tenant] = await this.drizzle.db
      .select({ organizationId: teamsTenants.organizationId })
      .from(teamsTenants)
      .where(eq(teamsTenants.tenantId, tenantId))
      .limit(1);

    return this.isEnabledForOrganization(tenant?.organizationId);
  }

  private isForceDisabled(): boolean {
    return this.configService.get<boolean>('TEAMS_CHAT_SDK_FORCE_DISABLED') ?? false;
  }
}
