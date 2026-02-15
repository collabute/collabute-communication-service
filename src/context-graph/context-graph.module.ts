import { Global, Module } from '@nestjs/common';
import { ContextPublisherService } from './context-publisher.service';

@Global()
@Module({
  providers: [ContextPublisherService],
  exports: [ContextPublisherService],
})
export class ContextGraphModule {}
