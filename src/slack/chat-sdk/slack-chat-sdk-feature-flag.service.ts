import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PosthogFeatureFlagService } from '../../ai/posthog-feature-flag.service';
import { POSTHOG_FEATURE_FLAGS } from '../../analytics/posthog-feature-flag-keys';

@Injectable()
export class SlackChatSdkFeatureFlagService {
  constructor(
    private readonly configService: ConfigService,
    private readonly posthogFlags: PosthogFeatureFlagService,
  ) {}

  async isEnabledFor(params: {
    organizationId?: string;
    teamId?: string;
  }): Promise<boolean> {
    if (this.isForceDisabled() || !params.organizationId) {
      return false;
    }

    return this.posthogFlags.isEnabledForOrganization(
      POSTHOG_FEATURE_FLAGS.SLACK_CHAT_SDK,
      params.organizationId,
    );
  }

  private isForceDisabled(): boolean {
    return this.configService.get<boolean>('SLACK_CHAT_SDK_FORCE_DISABLED') ?? false;
  }
}
