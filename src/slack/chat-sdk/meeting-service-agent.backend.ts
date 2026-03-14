import { Injectable } from '@nestjs/common';
import { MeetingServiceClient } from '../../common';
import { SlackMeetingStreamMapperService } from './slack-meeting-stream-mapper.service';
import type {
  SlackAgentBackend,
  SlackAgentBackendEvent,
  SlackAgentBackendRequest,
} from './slack-chat-sdk.types';

@Injectable()
export class MeetingServiceAgentBackend implements SlackAgentBackend {
  constructor(
    private readonly meetingClient: MeetingServiceClient,
    private readonly mapper: SlackMeetingStreamMapperService,
  ) {}

  async *streamConversation(
    request: SlackAgentBackendRequest,
  ): AsyncGenerator<SlackAgentBackendEvent> {
    const stream = this.meetingClient.streamAgentChat(
      {
        organizationId: request.principal.organizationId,
        userEmail: request.principal.email ?? undefined,
        userId: request.principal.platformUserId,
      },
      request.message,
      request.history,
      request.conversationId,
    );

    for await (const event of stream) {
      const mapped = this.mapper.mapEvent(event);
      if (mapped) {
        yield mapped;
      }
    }
  }
}
