import { Module } from '@nestjs/common';
import { CronLockService } from './cron-lock.service';
import { ScheduledJobsService } from './scheduled-jobs.service';

@Module({
  providers: [CronLockService, ScheduledJobsService],
})
export class ScheduledJobsModule {}
