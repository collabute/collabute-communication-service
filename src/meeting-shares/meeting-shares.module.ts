import { Module } from '@nestjs/common';
import { MeetingShareRecorder } from './meeting-share-recorder.service';

@Module({
  providers: [MeetingShareRecorder],
  exports: [MeetingShareRecorder],
})
export class MeetingSharesModule {}
