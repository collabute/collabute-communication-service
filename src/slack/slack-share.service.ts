import { Injectable, Logger } from '@nestjs/common';
import { MeetingServiceClient } from '../common';
import { MeetingShareRecorder } from '../meeting-shares/meeting-share-recorder.service';
import { SlackApiService } from './slack-api.service';
import type { ShareMeetingToSlackInput, ShareMeetingToSlackResult } from './slack.types';

@Injectable()
export class SlackShareService {
  private readonly logger = new Logger(SlackShareService.name);

  constructor(
    private readonly meetingClient: MeetingServiceClient,
    private readonly slackApi: SlackApiService,
    private readonly shares: MeetingShareRecorder,
  ) {}

  async shareMeeting(
    organizationId: string,
    userId: string,
    input: ShareMeetingToSlackInput,
  ): Promise<ShareMeetingToSlackResult> {
    const recipient = await this.resolveRecipient(
      organizationId,
      input.recipientType,
      input.recipientId,
    );
    if (!recipient.success) {
      return recipient;
    }

    const meetingResult = await this.meetingClient.getMeetingSummary(
      {
        organizationId,
        userId,
      },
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
      let channelId: string;
      let messageTs: string | null;
      if (input.recipientType === 'channel') {
        channelId = recipient.recipientId;
        messageTs = await this.slackApi.sendMessage(organizationId, channelId, message);
      } else {
        const dmResult = await this.slackApi.sendDirectMessage(
          organizationId,
          recipient.recipientId,
          message,
        );
        channelId = dmResult?.channelId ?? recipient.recipientId;
        messageTs = dmResult?.messageTs ?? null;
      }

      if (input.source === 'manual') {
        await this.recordShare({
          organizationId,
          userId,
          meetingId: input.meetingId,
          targetLabel:
            input.recipientType === 'channel' && recipient.recipientName
              ? `#${recipient.recipientName}`
              : (recipient.recipientName ?? null),
          channelId,
          messageTs,
        });
      }

      return {
        success: true,
        messageId: messageTs ?? undefined,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to send message';
      this.logger.error(
        `Failed sharing meeting ${input.meetingId} to Slack recipient ${recipient.recipientId}: ${errorMessage}`,
      );

      return {
        success: false,
        errorCode: 'SLACK_SEND_FAILED',
        errorMessage,
      };
    }
  }

  private async recordShare(share: {
    organizationId: string;
    userId: string;
    meetingId: string;
    targetLabel: string | null;
    channelId: string;
    messageTs: string | null;
  }): Promise<void> {
    const url = share.messageTs
      ? await this.slackApi.getPermalink(share.organizationId, share.channelId, share.messageTs)
      : null;
    await this.shares.record({
      organizationId: share.organizationId,
      meetingId: share.meetingId,
      sharedByUserId: share.userId,
      channel: 'slack',
      targetLabel: share.targetLabel,
      externalRef: share.messageTs ? `${share.channelId}:${share.messageTs}` : null,
      url,
    });
  }

  private async resolveRecipient(
    organizationId: string,
    recipientType: 'user' | 'channel',
    recipientId: string,
  ): Promise<
    ShareMeetingToSlackResult & {
      recipientId: string;
      recipientName?: string;
    }
  > {
    if (recipientType === 'channel') {
      const channelId =
        recipientId === 'default'
          ? await this.resolveDefaultChannelId(organizationId)
          : recipientId;

      if (!channelId) {
        return {
          success: false,
          errorCode: 'INVALID_RECIPIENT',
          errorMessage: 'No Slack channel is available to share this meeting',
          recipientId: recipientId,
        };
      }

      const channel = await this.slackApi.getChannelInfo(organizationId, channelId);
      if (!channel) {
        return {
          success: false,
          errorCode: 'INVALID_RECIPIENT',
          errorMessage: `Channel ${channelId} was not found in the connected workspace`,
          recipientId: channelId,
        };
      }

      if (!channel.isMember) {
        return {
          success: false,
          errorCode: 'RECIPIENT_ACCESS_DENIED',
          errorMessage: `Bot is not a member of #${channel.name}`,
          recipientId: channelId,
          recipientName: channel.name,
        };
      }

      return {
        success: true,
        recipientId: channel.id,
        recipientName: channel.name,
      };
    }

    if (recipientId === 'default') {
      return {
        success: false,
        errorCode: 'INVALID_RECIPIENT',
        errorMessage: 'A Slack user must be explicitly selected for DM shares',
        recipientId,
      };
    }

    const user = await this.slackApi.getUserInfo(organizationId, recipientId);
    if (!user || user.isDeleted || user.isBot) {
      return {
        success: false,
        errorCode: 'INVALID_RECIPIENT',
        errorMessage: `User ${recipientId} is not available in the connected workspace`,
        recipientId,
      };
    }

    return {
      success: true,
      recipientId: user.id,
      recipientName: user.realName ?? user.name,
    };
  }

  private async resolveDefaultChannelId(organizationId: string): Promise<string | null> {
    const channels = await this.slackApi.listChannels(organizationId);
    if (channels.length === 0) return null;

    const preferredNames = new Set(['general', 'team-updates', 'announcements']);
    const preferred = channels.find(
      (channel) => channel.isMember && preferredNames.has(channel.name),
    );
    if (preferred) return preferred.id;

    const firstMemberChannel = channels.find((channel) => channel.isMember);
    if (firstMemberChannel) return firstMemberChannel.id;

    return channels[0]?.id ?? null;
  }

  private buildMeetingMessage(meeting: {
    title: string;
    summary?: string;
    decisions?: string[];
    actionItems?: Array<{ text: string; assignee?: string }>;
  }): string {
    const lines: string[] = [];

    lines.push(`*${meeting.title}*`);
    if (meeting.summary) {
      lines.push(meeting.summary.trim());
    }

    if (meeting.decisions?.length) {
      lines.push(
        [
          '*Key decisions*',
          ...meeting.decisions.slice(0, 3).map((decision) => `- ${decision}`),
        ].join('\n'),
      );
    }

    if (meeting.actionItems?.length) {
      lines.push(
        [
          '*Action items*',
          ...meeting.actionItems.slice(0, 3).map((action) => {
            const assignee = action.assignee ? ` (${action.assignee})` : '';
            return `- ${action.text}${assignee}`;
          }),
        ].join('\n'),
      );
    }

    return lines.join('\n\n');
  }
}
