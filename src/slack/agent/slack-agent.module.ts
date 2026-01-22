import { Module } from '@nestjs/common';
import { ClientsModule } from '../../common';
import { RedisModule } from '../../redis';
import { SlackAgentService } from './slack-agent.service';

@Module({
  imports: [ClientsModule, RedisModule],
  providers: [SlackAgentService],
  exports: [SlackAgentService],
})
export class SlackAgentModule {}
