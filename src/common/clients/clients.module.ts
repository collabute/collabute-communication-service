import { Global, Module } from '@nestjs/common';
import { InboxClient } from './inbox.client';
import { InternalServiceClient } from './internal-service-client';
import { MeetingServiceClient } from './meeting-service.client';
import { TaskServiceClient } from './task-service.client';

@Global()
@Module({
  providers: [InternalServiceClient, MeetingServiceClient, TaskServiceClient, InboxClient],
  exports: [InternalServiceClient, MeetingServiceClient, TaskServiceClient, InboxClient],
})
export class ClientsModule {}
