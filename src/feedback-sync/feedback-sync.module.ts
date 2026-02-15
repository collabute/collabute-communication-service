import { Module } from '@nestjs/common';
import { FeedbackSyncService } from './feedback-sync.service';
import { CommonModule } from '../common/common.module';

@Module({
  imports: [CommonModule],
  providers: [FeedbackSyncService],
  exports: [FeedbackSyncService],
})
export class FeedbackSyncModule {}
