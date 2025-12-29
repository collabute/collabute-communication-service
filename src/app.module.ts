import { Module } from '@nestjs/common';
import { ConfigModule } from './config';
import { DatabaseModule } from './database';
import { CommonModule } from './common';
import { RedisModule } from './redis';
import { InngestModule } from './inngest';
import { SlackModule } from './slack';
import { NotificationsModule } from './notifications';
import { AppController } from './app.controller';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    CommonModule,
    RedisModule,
    InngestModule,
    SlackModule,
    NotificationsModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
