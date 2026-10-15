import { MeetingShareRecorder } from './meeting-share-recorder.service';

describe('MeetingShareRecorder', () => {
  const share = {
    organizationId: 'org_1',
    meetingId: 'meeting_1',
    sharedByUserId: 'user_1',
    channel: 'teams' as const,
    targetLabel: '  Launch  ',
    externalRef: 'conv_1:msg_1',
    url: null,
  };

  function recorder(values: jest.Mock) {
    const drizzle = { db: { insert: jest.fn().mockReturnValue({ values }) } };
    return new MeetingShareRecorder(drizzle as never);
  }

  it('writes a trimmed share row', async () => {
    const values = jest.fn().mockResolvedValue(undefined);
    await recorder(values).record(share);
    expect(values).toHaveBeenCalledWith({ ...share, targetLabel: 'Launch' });
  });

  it('never throws, because the message has already been sent', async () => {
    const values = jest.fn().mockRejectedValue(new Error('violates foreign key constraint'));
    await expect(recorder(values).record(share)).resolves.toBeUndefined();
  });
});
