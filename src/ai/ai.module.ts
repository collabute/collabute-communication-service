import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AiService } from './ai.service';
import { PosthogAnalyticsService } from './posthog-analytics.service';
import { PosthogFeatureFlagService } from './posthog-feature-flag.service';

@Module({
  imports: [ConfigModule],
  providers: [AiService, PosthogAnalyticsService, PosthogFeatureFlagService],
  exports: [AiService, PosthogAnalyticsService, PosthogFeatureFlagService],
})
export class AiModule {}
