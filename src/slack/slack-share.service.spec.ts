import { SlackShareService } from './slack-share.service';

describe('SlackShareService', () => {
  const organizationId = 'org_123';
  const userId = 'user_123';

  const meetingClient = {
    getMeetingSummary: jest.fn(),
  };

  const slackApi = {
    sendMessage: jest.fn(),
    sendDirectMessage: jest.fn(),
    getChannelInfo: jest.fn(),
    getUserInfo: jest.fn(),
    listChannels: jest.fn(),
  };

  let service: SlackShareService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SlackShareService(meetingClient as never, slackApi as never);
  });

  it('returns INVALID_RECIPIENT when selected Slack user does not exist', async () => {
    slackApi.getUserInfo.mockResolvedValue(null);

    const result = await service.shareMeeting(organizationId, userId, {
      meetingId: 'meeting_1',
      recipientType: 'user',
      recipientId: 'U_NOT_FOUND',
      source: 'manual',
    });

    expect(result).toEqual(
      expect.objectContaining({
        success: false,
        errorCode: 'INVALID_RECIPIENT',
      }),
    );
    expect(meetingClient.getMeetingSummary).not.toHaveBeenCalled();
  });

  it('returns RECIPIENT_ACCESS_DENIED when bot is not in target channel', async () => {
    slackApi.getChannelInfo.mockResolvedValue({
      id: 'C1',
      name: 'engineering',
      isMember: false,
    });

    const result = await service.shareMeeting(organizationId, userId, {
      meetingId: 'meeting_1',
      recipientType: 'channel',
      recipientId: 'C1',
      source: 'manual',
    });

    expect(result).toEqual(
      expect.objectContaining({
        success: false,
        errorCode: 'RECIPIENT_ACCESS_DENIED',
      }),
    );
    expect(meetingClient.getMeetingSummary).not.toHaveBeenCalled();
  });

  it('returns MEETING_NOT_FOUND when summary service cannot find meeting', async () => {
    slackApi.getUserInfo.mockResolvedValue({
      id: 'U123',
      name: 'alex',
      realName: 'Alex',
      isDeleted: false,
      isBot: false,
    });
    meetingClient.getMeetingSummary.mockResolvedValue({
      meeting: null,
      error: 'Not found',
    });

    const result = await service.shareMeeting(organizationId, userId, {
      meetingId: 'meeting_404',
      recipientType: 'user',
      recipientId: 'U123',
      source: 'manual',
    });

    expect(result).toEqual(
      expect.objectContaining({
        success: false,
        errorCode: 'MEETING_NOT_FOUND',
      }),
    );
  });

  it('returns success with messageId for DM send', async () => {
    slackApi.getUserInfo.mockResolvedValue({
      id: 'U123',
      name: 'alex',
      realName: 'Alex',
      isDeleted: false,
      isBot: false,
    });
    meetingClient.getMeetingSummary.mockResolvedValue({
      meeting: {
        title: 'Weekly Sync',
        summary: 'We aligned on milestones.',
        decisions: ['Ship beta this sprint'],
        actionItems: [{ text: 'Publish rollout note', assignee: 'Alex' }],
      },
    });
    slackApi.sendDirectMessage.mockResolvedValue({
      channelId: 'D123',
      messageTs: '174000.123',
    });

    const result = await service.shareMeeting(organizationId, userId, {
      meetingId: 'meeting_ok',
      recipientType: 'user',
      recipientId: 'U123',
      source: 'manual',
    });

    expect(result).toEqual({
      success: true,
      messageId: '174000.123',
    });
    expect(slackApi.sendDirectMessage).toHaveBeenCalled();
  });
});
