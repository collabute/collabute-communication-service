import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { ConfigModule } from './config';
import { DatabaseModule } from './database';
import { CommonModule, ClientsModule } from './common';
import { RedisModule } from './redis';
import { InngestModule } from './inngest';
import { SlackModule } from './slack';
import { TeamsModule } from './teams';
import { ImessageModule } from './imessage';
import { NotificationsModule } from './notifications';
import { ContextGraphModule } from './context-graph/context-graph.module';
import { ScheduledJobsModule } from './scheduled-jobs/scheduled-jobs.module';
import { AppController } from './app.controller';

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
    InngestModule,
    SlackModule,
    TeamsModule,
    ImessageModule,
    NotificationsModule,
    ContextGraphModule,
    ScheduleModule.forRoot(),
    ScheduledJobsModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
