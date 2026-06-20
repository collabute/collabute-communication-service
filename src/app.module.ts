import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { ConfigModule } from './config';
import { DatabaseModule } from './database';
import { CommonModule, ClientsModule } from './common';
import { RedisModule } from './redis';
import { InngestModule } from './inngest';
import { SlackModule } from './slack';
import { TeamsModule } from './teams';
import { NotificationsModule } from './notifications';
import { ContextGraphModule } from './context-graph/context-graph.module';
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
    NotificationsModule,
    ContextGraphModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
