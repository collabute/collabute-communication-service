import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class SlackChatSdkFeatureFlagService {
  constructor(private readonly configService: ConfigService) {}

  isEnabledFor(params: {
    organizationId?: string;
    teamId?: string;
  }): boolean {
    const globallyEnabled =
      this.configService.get<boolean>('SLACK_CHAT_SDK_ENABLED') ?? false;
    if (globallyEnabled) {
      return true;
    }

    const teamIds =
      this.configService.get<string[]>('SLACK_CHAT_SDK_TEAM_IDS') ?? [];
    if (params.teamId && teamIds.includes(params.teamId)) {
      return true;
    }

    const organizationIds =
      this.configService.get<string[]>('SLACK_CHAT_SDK_ORGANIZATION_IDS') ?? [];
    return Boolean(
      params.organizationId && organizationIds.includes(params.organizationId),
    );
  }
}
