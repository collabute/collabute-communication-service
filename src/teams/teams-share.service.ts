import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { MeetingServiceClient } from '../common';
import { DrizzleService, teamsChannels } from '../database';
import { MeetingShareRecorder } from '../meeting-shares/meeting-share-recorder.service';
import { TeamsApiService } from './teams-api.service';
import { escapeTeamsText } from './teams-markdown.util';
import type { ShareMeetingToTeamsInput, ShareMeetingToTeamsResult } from './teams.types';

@Injectable()
export class TeamsShareService {
  private readonly logger = new Logger(TeamsShareService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly meetingClient: MeetingServiceClient,
    private readonly teamsApi: TeamsApiService,
    private readonly shares: MeetingShareRecorder,
  ) {}

  async shareMeeting(
    organizationId: string,
    userId: string,
    input: ShareMeetingToTeamsInput,
  ): Promise<ShareMeetingToTeamsResult> {
    const recipient = await this.resolveRecipient(organizationId, input);
    if (!recipient.success) {
      return recipient;
    }

    const meetingResult = await this.meetingClient.getMeetingSummary(
      { organizationId, userId },
      input.meetingId,
    );

    if (!meetingResult.meeting) {
      return {
        success: false,
        errorCode: 'MEETING_NOT_FOUND',
        errorMessage: meetingResult.error ?? 'Meeting summary not found',
      };
    }

    const message =
      input.messageOverride?.trim() || this.buildMeetingMessage(meetingResult.meeting);

    if (!message.trim()) {
      return {
        success: false,
        errorCode: 'EMPTY_MESSAGE',
        errorMessage: 'Share message is empty',
      };
    }

    try {
      let conversationId: string;
      let messageId: string | null;
      if (input.recipientType === 'channel') {
        conversationId = recipient.recipientId;
        messageId = await this.teamsApi.sendChannelMessage(organizationId, conversationId, message);
      } else {
        const dmResult = await this.teamsApi.sendDirectMessage(
          organizationId,
          recipient.recipientId,
          message,
        );
        conversationId = dmResult?.conversationId ?? recipient.recipientId;
        messageId = dmResult?.messageId ?? null;
      }

      if (input.source === 'manual') {
        await this.shares.record({
          organizationId,
          meetingId: input.meetingId,
          sharedByUserId: userId,
          channel: 'teams',
          targetLabel: recipient.recipientName ?? null,
          externalRef: messageId ? `${conversationId}:${messageId}` : null,
          // Teams gives the bot no web link for the message.
          url: null,
        });
      }

      return {
        success: true,
        messageId: messageId ?? undefined,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to send message';
      this.logger.error(
        `Failed sharing meeting ${input.meetingId} to Teams recipient ${recipient.recipientId}: ${errorMessage}`,
      );

      return {
        success: false,
        errorCode: 'TEAMS_SEND_FAILED',
        errorMessage,
      };
    }
  }

  private async resolveRecipient(
    organizationId: string,
    input: ShareMeetingToTeamsInput,
  ): Promise<
    ShareMeetingToTeamsResult & {
      recipientId: string;
      recipientName?: string;
    }
  > {
    const { recipientType, recipientId } = input;

    if (recipientType === 'channel') {
      if (recipientId === 'default') {
        const fallback = await this.resolveDefaultChannel(organizationId);
        if (!fallback) {
          return {
            success: false,
            errorCode: 'INVALID_RECIPIENT',
            errorMessage: 'No Teams channel is available to share this meeting',
            recipientId,
          };
        }
        return { success: true, recipientId: fallback.id, recipientName: fallback.name };
      }

      // Only channels where the app is installed can receive bot messages.
      const tenant = await this.teamsApi.getTenantRecord(organizationId);
      if (!tenant) {
        return {
          success: false,
          errorCode: 'NOT_CONNECTED',
          errorMessage: 'Microsoft Teams is not connected',
          recipientId,
        };
      }

      const [channel] = await this.drizzle.db
        .select()
        .from(teamsChannels)
        .where(
          and(
            eq(teamsChannels.tenantRecordId, tenant.id),
            eq(teamsChannels.channelId, recipientId),
          ),
        )
        .limit(1);

      if (!channel) {
        return {
          success: false,
          errorCode: 'INVALID_RECIPIENT',
          errorMessage: `Channel ${recipientId} was not found in the connected tenant`,
          recipientId,
        };
      }

      if (!channel.appInstalled) {
        return {
          success: false,
          errorCode: 'RECIPIENT_ACCESS_DENIED',
          errorMessage: `The Collabute app is not installed in team "${channel.teamName ?? channel.teamId}"`,
          recipientId,
          recipientName: channel.channelName,
        };
      }

      return {
        success: true,
        recipientId: channel.channelId,
        recipientName: channel.channelName,
      };
    }

    if (recipientId === 'default') {
      return {
        success: false,
        errorCode: 'INVALID_RECIPIENT',
        errorMessage: 'A Teams user must be explicitly selected for direct shares',
        recipientId,
      };
    }

    const user = await this.teamsApi.getUserInfo(organizationId, recipientId);
    if (!user) {
      return {
        success: false,
        errorCode: 'INVALID_RECIPIENT',
        errorMessage: `User ${recipientId} is not available in the connected tenant`,
        recipientId,
      };
    }

    return {
      success: true,
      recipientId: user.id,
      recipientName: user.displayName,
    };
  }

  private async resolveDefaultChannel(
    organizationId: string,
  ): Promise<{ id: string; name: string } | null> {
    const tenant = await this.teamsApi.getTenantRecord(organizationId);
    if (!tenant) return null;

    const channels = await this.drizzle.db
      .select()
      .from(teamsChannels)
      .where(
        and(eq(teamsChannels.tenantRecordId, tenant.id), eq(teamsChannels.appInstalled, true)),
      );

    if (channels.length === 0) return null;

    const preferredNames = new Set(['general', 'team-updates', 'announcements']);
    const preferred = channels.find((channel) =>
      preferredNames.has(channel.channelName.toLowerCase()),
    );
    const chosen = preferred ?? channels[0];
    return { id: chosen.channelId, name: chosen.channelName };
  }

  private buildMeetingMessage(meeting: {
    title: string;
    summary?: string;
    decisions?: string[];
    actionItems?: Array<{ text: string; assignee?: string }>;
  }): string {
    const lines: string[] = [];

    lines.push(`**${escapeTeamsText(meeting.title)}**`);
    if (meeting.summary) {
      lines.push(escapeTeamsText(meeting.summary.trim()));
    }

    if (meeting.decisions?.length) {
      lines.push(
        [
          '**Key decisions**',
          ...meeting.decisions.slice(0, 3).map((decision) => `- ${escapeTeamsText(decision)}`),
        ].join('\n'),
      );
    }

    if (meeting.actionItems?.length) {
      lines.push(
        [
          '**Action items**',
          ...meeting.actionItems.slice(0, 3).map((action) => {
            const assignee = action.assignee ? ` (${escapeTeamsText(action.assignee)})` : '';
            return `- ${escapeTeamsText(action.text)}${assignee}`;
          }),
        ].join('\n'),
      );
    }

    return lines.join('\n\n');
  }
}
