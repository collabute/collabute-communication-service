import { Module } from '@nestjs/common';
import { AiModule } from '../ai';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { SlackModule } from '../slack';
import { InngestModule } from '../inngest';

@Module({
  imports: [SlackModule, InngestModule, AiModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
