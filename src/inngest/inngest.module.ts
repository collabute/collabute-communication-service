import { Global, Module } from '@nestjs/common';
import { InngestController } from './inngest.controller';
import { InngestService } from './inngest.service';

@Global()
@Module({
  controllers: [InngestController],
  providers: [InngestService],
  exports: [InngestService],
})
export class InngestModule {}
