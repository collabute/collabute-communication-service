import { TeamsShareService } from './teams-share.service';

describe('TeamsShareService', () => {
  const organizationId = 'org_123';
  const userId = 'user_123';

  const meetingClient = { getMeetingSummary: jest.fn() };
  const teamsApi = {
    getUserInfo: jest.fn(),
    sendDirectMessage: jest.fn(),
    sendChannelMessage: jest.fn(),
    getTenantRecord: jest.fn(),
  };
  const shares = { record: jest.fn() };

  let service: TeamsShareService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TeamsShareService(
      { db: {} } as never,
      meetingClient as never,
      teamsApi as never,
      shares as never,
    );
    teamsApi.getUserInfo.mockResolvedValue({ id: 'aad_1', displayName: 'Sara Chen' });
    meetingClient.getMeetingSummary.mockResolvedValue({
      meeting: { title: 'Weekly Sync', summary: 'We aligned on milestones.' },
    });
  });

  it('records a direct share with the conversation and the person', async () => {
    teamsApi.sendDirectMessage.mockResolvedValue({ messageId: 'msg_1', conversationId: 'conv_1' });

    const result = await service.shareMeeting(organizationId, userId, {
      meetingId: 'meeting_ok',
      recipientType: 'user',
      recipientId: 'aad_1',
      source: 'manual',
    });

    expect(result).toEqual({ success: true, messageId: 'msg_1' });
    expect(shares.record).toHaveBeenCalledWith({
      organizationId,
      meetingId: 'meeting_ok',
      sharedByUserId: userId,
      channel: 'teams',
      targetLabel: 'Sara Chen',
      externalRef: 'conv_1:msg_1',
      url: null,
    });
  });

  it('does not record a share that failed to send', async () => {
    teamsApi.sendDirectMessage.mockRejectedValue(new Error('Forbidden'));

    const result = await service.shareMeeting(organizationId, userId, {
      meetingId: 'meeting_ok',
      recipientType: 'user',
      recipientId: 'aad_1',
      source: 'manual',
    });

    expect(result).toEqual(
      expect.objectContaining({ success: false, errorCode: 'TEAMS_SEND_FAILED' }),
    );
    expect(shares.record).not.toHaveBeenCalled();
  });
});
