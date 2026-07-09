import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientsModule, CommonModule } from '../common';
import { ConfigModule } from '../config';
import { DatabaseModule } from '../database';
import { RedisModule } from '../redis';
import { ImessageInternalController } from './internal';
import { ImessageController } from './imessage.controller';
import { ImessageConversationStateService } from './imessage-conversation-state.service';
import { ImessagePhotonBridge } from './imessage-photon.bridge';
import { ImessageRuntimeService } from './imessage-runtime.service';
import { ImessageService } from './imessage.service';

@Module({
  imports: [
    ConfigModule,
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 100,
      },
    ]),
    DatabaseModule,
    CommonModule,
    ClientsModule,
    RedisModule,
  ],
  controllers: [ImessageController, ImessageInternalController],
  providers: [
    ImessageConversationStateService,
    ImessagePhotonBridge,
    ImessageRuntimeService,
    ImessageService,
  ],
  exports: [
    ImessageConversationStateService,
    ImessagePhotonBridge,
    ImessageRuntimeService,
    ImessageService,
  ],
})
export class ImessageModule {}
