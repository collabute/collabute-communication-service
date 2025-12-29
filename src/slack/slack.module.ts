import { Module } from '@nestjs/common';
import { SlackController } from './slack.controller';
import { SlackOAuthService } from './slack-oauth.service';
import { SlackApiService } from './slack-api.service';
import { SlackUserMatcherService } from './slack-user-matcher.service';
import { SlackReactionsService } from './slack-reactions.service';

@Module({
  controllers: [SlackController],
  providers: [
    SlackOAuthService,
    SlackApiService,
    SlackUserMatcherService,
    SlackReactionsService,
  ],
  exports: [SlackApiService, SlackUserMatcherService, SlackReactionsService],
})
export class SlackModule {}
