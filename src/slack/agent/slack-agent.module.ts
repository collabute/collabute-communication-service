import { Module } from '@nestjs/common';
import { AiModule } from '../../ai';
import { SlackAgentService } from './slack-agent.service';
import { IntentParserService } from './intent-parser.service';

@Module({
  imports: [AiModule],
  providers: [SlackAgentService, IntentParserService],
  exports: [SlackAgentService, IntentParserService],
})
export class SlackAgentModule {}
