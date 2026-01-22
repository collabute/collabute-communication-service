import { Global, Module } from '@nestjs/common';
import { InternalServiceClient } from './internal-service-client';
import { MeetingServiceClient } from './meeting-service.client';
import { TaskServiceClient } from './task-service.client';

@Global()
@Module({
  providers: [InternalServiceClient, MeetingServiceClient, TaskServiceClient],
  exports: [InternalServiceClient, MeetingServiceClient, TaskServiceClient],
})
export class ClientsModule {}
