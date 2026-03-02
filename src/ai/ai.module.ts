import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AiService } from './ai.service';
import { PosthogAnalyticsService } from './posthog-analytics.service';

@Module({
  imports: [ConfigModule],
  providers: [AiService, PosthogAnalyticsService],
  exports: [AiService, PosthogAnalyticsService],
})
export class AiModule {}
