import { BadRequestException } from '@nestjs/common';
import { TeamsInternalController } from './teams-internal.controller';
import { TeamsInternalService } from './teams-internal.service';

describe('Teams internal direct messages', () => {
  const teamsApi = { sendDirectMessage: jest.fn(), getTenantRecord: jest.fn() };
  const service = new TeamsInternalService({ db: {} } as never, teamsApi as never);

  beforeEach(() => jest.clearAllMocks());

  it('messages a tenant member by Microsoft id', async () => {
    teamsApi.sendDirectMessage.mockResolvedValue({ messageId: 'msg_1', conversationId: 'conv_1' });

    await expect(service.sendDirectMessageToAadUser('org_1', 'aad_1', 'Hi Sara')).resolves.toEqual({
      delivered: true,
      conversationId: 'conv_1',
      messageId: 'msg_1',
    });
    expect(teamsApi.sendDirectMessage).toHaveBeenCalledWith('org_1', 'aad_1', 'Hi Sara', undefined);
  });

  it('explains when Teams will not open the chat', async () => {
    teamsApi.sendDirectMessage.mockResolvedValue(null);

    await expect(service.sendDirectMessageToAadUser('org_1', 'aad_1', 'Hi')).resolves.toEqual({
      delivered: false,
      reason: 'send_failed',
      error: 'Teams would not open a chat with them. They may need to add the Collabute app.',
    });
  });

  describe('POST /internal/teams/dm', () => {
    const internal = {
      sendDirectMessageToUser: jest.fn().mockResolvedValue({ delivered: true }),
      sendDirectMessageToAadUser: jest.fn().mockResolvedValue({ delivered: true }),
    };
    const controller = new TeamsInternalController(internal as never, {} as never, {} as never);

    it('routes a Microsoft id to the tenant-member path', async () => {
      await controller.sendDirectMessage('org_1', { aadUserId: 'aad_1', text: ' Hi ' });
      expect(internal.sendDirectMessageToAadUser).toHaveBeenCalledWith(
        'org_1',
        'aad_1',
        'Hi',
        undefined,
      );
      expect(internal.sendDirectMessageToUser).not.toHaveBeenCalled();
    });

    it('requires exactly one recipient', async () => {
      await expect(controller.sendDirectMessage('org_1', { text: 'Hi' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        controller.sendDirectMessage('org_1', { userId: 'u', aadUserId: 'a', text: 'Hi' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
