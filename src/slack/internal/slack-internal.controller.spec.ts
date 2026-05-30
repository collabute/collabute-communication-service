import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SlackInternalController } from './slack-internal.controller';
import { SlackInternalService } from './slack-internal.service';
import { InternalServiceGuard } from '../../common/guards';
import { SlackDecisionExtractorService } from '../../context-graph/slack-decision-extractor.service';
import { SlackProactiveService } from '../slack-proactive.service';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import type {
  SlackConversationsResult,
  SlackSearchMessagesResult,
  SlackChannelsResult,
  SlackChannelInfoResult,
  SlackUsersResult,
  SlackUserInfoResult,
  SlackThreadRepliesResult,
  SlackSendMessageResult,
  SlackStatusResult,
} from './slack-internal.service';

describe('SlackInternalController', () => {
  let controller: SlackInternalController;
  let slackInternal: jest.Mocked<SlackInternalService>;
  let slackProactive: {
    run: jest.Mock;
    runOwnerNudgeReminderScan: jest.Mock;
    runNoResponseFollowUpScan: jest.Mock;
    createBlockerTicketSuggestion: jest.Mock;
  };

  const organizationId = 'org-123';

  const mockConversationsResult: SlackConversationsResult = {
    type: 'slack_conversations',
    channelId: 'C123',
    channelName: 'general',
    messages: [],
    hasMore: false,
  };

  const mockSearchResult: SlackSearchMessagesResult = {
    type: 'slack_search',
    query: 'test',
    messages: [],
    total: 0,
  };

  const mockChannelsResult: SlackChannelsResult = {
    type: 'slack_channels',
    channels: [],
  };

  const mockChannelInfoResult: SlackChannelInfoResult = {
    type: 'slack_channel_info',
    channel: {
      id: 'C123',
      name: 'general',
      isPrivate: false,
      isMember: true,
    },
  };

  const mockUsersResult: SlackUsersResult = {
    type: 'slack_users',
    users: [],
  };

  const mockUserInfoResult: SlackUserInfoResult = {
    type: 'slack_user_info',
    user: {
      id: 'U123',
      name: 'john',
      realName: 'John Doe',
      isBot: false,
      isDeleted: false,
    },
  };

  const mockThreadRepliesResult: SlackThreadRepliesResult = {
    type: 'slack_thread_replies',
    channelId: 'C123',
    threadTs: '1234567890.123456',
    messages: [],
  };

  const mockSendMessageResult: SlackSendMessageResult = {
    type: 'slack_send_message',
    success: true,
    channelId: 'C123',
    messageTs: '1234567890.123457',
  };

  const mockStatusResult: SlackStatusResult = {
    isConnected: true,
    workspaceName: 'Collabute',
    capabilities: {
      canReadPublicChannels: true,
      canReadPrivateChannels: true,
    },
    warnings: [],
  };

  it('bypasses the global user-context guard and relies on service-key auth', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, SlackInternalController)).toBe(true);
  });

  beforeEach(async () => {
    const mockSlackInternalService = {
      getConnectionStatus: jest.fn(),
      getConversations: jest.fn(),
      searchMessages: jest.fn(),
      listChannels: jest.fn(),
      getChannelInfo: jest.fn(),
      listUsers: jest.fn(),
      getUserInfo: jest.fn(),
      getThreadReplies: jest.fn(),
      sendMessage: jest.fn(),
    };

    slackProactive = {
      run: jest.fn(),
      runOwnerNudgeReminderScan: jest.fn(),
      runNoResponseFollowUpScan: jest.fn(),
      createBlockerTicketSuggestion: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SlackInternalController],
      providers: [
        { provide: SlackInternalService, useValue: mockSlackInternalService },
        { provide: SlackDecisionExtractorService, useValue: { extractFromThread: jest.fn() } },
        {
          provide: SlackProactiveService,
          useValue: slackProactive,
        },
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    })
      .overrideGuard(InternalServiceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<SlackInternalController>(SlackInternalController);
    slackInternal = module.get(SlackInternalService);
  });

  describe('getStatus', () => {
    it('returns internal Slack status', async () => {
      slackInternal.getConnectionStatus.mockResolvedValue(mockStatusResult);

      const result = await controller.getStatus(organizationId);

      expect(result).toEqual(mockStatusResult);
      expect(slackInternal.getConnectionStatus).toHaveBeenCalledWith(organizationId);
    });
  });

  describe('getConversations', () => {
    it('returns conversations with default limit', async () => {
      slackInternal.getConversations.mockResolvedValue(mockConversationsResult);

      const result = await controller.getConversations(organizationId, 'C123', undefined);

      expect(result).toEqual(mockConversationsResult);
      expect(slackInternal.getConversations).toHaveBeenCalledWith(organizationId, 'C123', 20);
    });

    it('returns conversations with custom limit', async () => {
      slackInternal.getConversations.mockResolvedValue(mockConversationsResult);

      await controller.getConversations(organizationId, 'C123', '50');

      expect(slackInternal.getConversations).toHaveBeenCalledWith(organizationId, 'C123', 50);
    });

    it('throws BadRequestException when channelId is missing', async () => {
      await expect(controller.getConversations(organizationId, '', undefined)).rejects.toThrow(
        BadRequestException,
      );
      await expect(controller.getConversations(organizationId, '', undefined)).rejects.toThrow(
        'channelId is required',
      );
    });

    it('throws BadRequestException when limit is invalid', async () => {
      await expect(controller.getConversations(organizationId, 'C123', 'abc')).rejects.toThrow(
        BadRequestException,
      );
      await expect(controller.getConversations(organizationId, 'C123', 'abc')).rejects.toThrow(
        'limit must be between 1 and 100',
      );
    });

    it('throws BadRequestException when limit is out of range', async () => {
      await expect(controller.getConversations(organizationId, 'C123', '0')).rejects.toThrow(
        'limit must be between 1 and 100',
      );

      await expect(controller.getConversations(organizationId, 'C123', '101')).rejects.toThrow(
        'limit must be between 1 and 100',
      );
    });
  });

  describe('searchMessages', () => {
    it('returns search results with default limit', async () => {
      slackInternal.searchMessages.mockResolvedValue(mockSearchResult);

      const result = await controller.searchMessages(
        organizationId,
        'test query',
        undefined,
        undefined,
      );

      expect(result).toEqual(mockSearchResult);
      expect(slackInternal.searchMessages).toHaveBeenCalledWith(organizationId, 'test query', {
        channelId: undefined,
        limit: 20,
      });
    });

    it('returns search results with channel filter', async () => {
      slackInternal.searchMessages.mockResolvedValue(mockSearchResult);

      await controller.searchMessages(organizationId, 'test', 'C123', '10');

      expect(slackInternal.searchMessages).toHaveBeenCalledWith(organizationId, 'test', {
        channelId: 'C123',
        limit: 10,
      });
    });

    it('trims query whitespace', async () => {
      slackInternal.searchMessages.mockResolvedValue(mockSearchResult);

      await controller.searchMessages(organizationId, '  test query  ', undefined, undefined);

      expect(slackInternal.searchMessages).toHaveBeenCalledWith(
        organizationId,
        'test query',
        expect.any(Object),
      );
    });

    it('throws BadRequestException when query is missing', async () => {
      await expect(
        controller.searchMessages(organizationId, '', undefined, undefined),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.searchMessages(organizationId, '', undefined, undefined),
      ).rejects.toThrow('query is required');
    });

    it('throws BadRequestException when query is whitespace only', async () => {
      await expect(
        controller.searchMessages(organizationId, '   ', undefined, undefined),
      ).rejects.toThrow('query is required');
    });

    it('throws BadRequestException when limit is invalid', async () => {
      await expect(
        controller.searchMessages(organizationId, 'test', undefined, '-1'),
      ).rejects.toThrow('limit must be between 1 and 100');
    });
  });

  describe('listChannels', () => {
    it('returns channels with private included by default', async () => {
      slackInternal.listChannels.mockResolvedValue(mockChannelsResult);

      const result = await controller.listChannels(organizationId, undefined);

      expect(result).toEqual(mockChannelsResult);
      expect(slackInternal.listChannels).toHaveBeenCalledWith(organizationId, true);
    });

    it('excludes private channels when includePrivate is false', async () => {
      slackInternal.listChannels.mockResolvedValue(mockChannelsResult);

      await controller.listChannels(organizationId, 'false');

      expect(slackInternal.listChannels).toHaveBeenCalledWith(organizationId, false);
    });

    it('includes private channels for any other value', async () => {
      slackInternal.listChannels.mockResolvedValue(mockChannelsResult);

      await controller.listChannels(organizationId, 'true');

      expect(slackInternal.listChannels).toHaveBeenCalledWith(organizationId, true);
    });
  });

  describe('getChannelInfo', () => {
    it('returns channel info', async () => {
      slackInternal.getChannelInfo.mockResolvedValue(mockChannelInfoResult);

      const result = await controller.getChannelInfo(organizationId, 'C123');

      expect(result).toEqual(mockChannelInfoResult);
      expect(slackInternal.getChannelInfo).toHaveBeenCalledWith(organizationId, 'C123');
    });

    it('throws BadRequestException when channelId is missing', async () => {
      await expect(controller.getChannelInfo(organizationId, '')).rejects.toThrow(
        BadRequestException,
      );
      await expect(controller.getChannelInfo(organizationId, '')).rejects.toThrow(
        'channelId is required',
      );
    });
  });

  describe('listUsers', () => {
    it('returns users with default limit', async () => {
      slackInternal.listUsers.mockResolvedValue(mockUsersResult);

      const result = await controller.listUsers(organizationId, undefined);

      expect(result).toEqual(mockUsersResult);
      expect(slackInternal.listUsers).toHaveBeenCalledWith(organizationId, 100);
    });

    it('returns users with custom limit', async () => {
      slackInternal.listUsers.mockResolvedValue(mockUsersResult);

      await controller.listUsers(organizationId, '50');

      expect(slackInternal.listUsers).toHaveBeenCalledWith(organizationId, 50);
    });

    it('throws BadRequestException when limit is invalid', async () => {
      await expect(controller.listUsers(organizationId, 'abc')).rejects.toThrow(
        BadRequestException,
      );
      await expect(controller.listUsers(organizationId, 'abc')).rejects.toThrow(
        'limit must be between 1 and 500',
      );
    });

    it('throws BadRequestException when limit is out of range', async () => {
      await expect(controller.listUsers(organizationId, '0')).rejects.toThrow(
        'limit must be between 1 and 500',
      );

      await expect(controller.listUsers(organizationId, '501')).rejects.toThrow(
        'limit must be between 1 and 500',
      );
    });
  });

  describe('getUserInfo', () => {
    it('returns user info', async () => {
      slackInternal.getUserInfo.mockResolvedValue(mockUserInfoResult);

      const result = await controller.getUserInfo(organizationId, 'U123');

      expect(result).toEqual(mockUserInfoResult);
      expect(slackInternal.getUserInfo).toHaveBeenCalledWith(organizationId, 'U123');
    });

    it('throws BadRequestException when userId is missing', async () => {
      await expect(controller.getUserInfo(organizationId, '')).rejects.toThrow(BadRequestException);
      await expect(controller.getUserInfo(organizationId, '')).rejects.toThrow(
        'userId is required',
      );
    });
  });

  describe('getThreadReplies', () => {
    it('returns thread replies with default limit', async () => {
      slackInternal.getThreadReplies.mockResolvedValue(mockThreadRepliesResult);

      const result = await controller.getThreadReplies(
        organizationId,
        'C123',
        '1234567890.123456',
        undefined,
      );

      expect(result).toEqual(mockThreadRepliesResult);
      expect(slackInternal.getThreadReplies).toHaveBeenCalledWith(
        organizationId,
        'C123',
        '1234567890.123456',
        50,
      );
    });

    it('returns thread replies with custom limit', async () => {
      slackInternal.getThreadReplies.mockResolvedValue(mockThreadRepliesResult);

      await controller.getThreadReplies(organizationId, 'C123', '1234567890.123456', '100');

      expect(slackInternal.getThreadReplies).toHaveBeenCalledWith(
        organizationId,
        'C123',
        '1234567890.123456',
        100,
      );
    });

    it('throws BadRequestException when channelId is missing', async () => {
      await expect(
        controller.getThreadReplies(organizationId, '', '1234567890.123456', undefined),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when threadTs is missing', async () => {
      await expect(
        controller.getThreadReplies(organizationId, 'C123', '', undefined),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when limit is invalid', async () => {
      await expect(
        controller.getThreadReplies(organizationId, 'C123', '1234567890.123456', 'abc'),
      ).rejects.toThrow('limit must be between 1 and 200');
    });

    it('throws BadRequestException when limit is out of range', async () => {
      await expect(
        controller.getThreadReplies(organizationId, 'C123', '1234567890.123456', '0'),
      ).rejects.toThrow('limit must be between 1 and 200');

      await expect(
        controller.getThreadReplies(organizationId, 'C123', '1234567890.123456', '201'),
      ).rejects.toThrow('limit must be between 1 and 200');
    });
  });

  describe('sendMessage', () => {
    it('sends message successfully', async () => {
      slackInternal.sendMessage.mockResolvedValue(mockSendMessageResult);

      const result = await controller.sendMessage(organizationId, {
        channelId: 'C123',
        text: 'Hello!',
      });

      expect(result).toEqual(mockSendMessageResult);
      expect(slackInternal.sendMessage).toHaveBeenCalledWith(
        organizationId,
        'C123',
        'Hello!',
        undefined,
      );
    });

    it('sends message to thread', async () => {
      slackInternal.sendMessage.mockResolvedValue(mockSendMessageResult);

      await controller.sendMessage(organizationId, {
        channelId: 'C123',
        text: 'Reply!',
        threadTs: '1234567890.123456',
      });

      expect(slackInternal.sendMessage).toHaveBeenCalledWith(
        organizationId,
        'C123',
        'Reply!',
        '1234567890.123456',
      );
    });

    it('trims message text', async () => {
      slackInternal.sendMessage.mockResolvedValue(mockSendMessageResult);

      await controller.sendMessage(organizationId, {
        channelId: 'C123',
        text: '  Hello!  ',
      });

      expect(slackInternal.sendMessage).toHaveBeenCalledWith(
        organizationId,
        'C123',
        'Hello!',
        undefined,
      );
    });

    it('throws BadRequestException when channelId is missing', async () => {
      await expect(
        controller.sendMessage(organizationId, {
          channelId: '',
          text: 'Hello!',
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.sendMessage(organizationId, {
          channelId: '',
          text: 'Hello!',
        }),
      ).rejects.toThrow('channelId is required');
    });

    it('throws BadRequestException when text is missing', async () => {
      await expect(
        controller.sendMessage(organizationId, {
          channelId: 'C123',
          text: '',
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.sendMessage(organizationId, {
          channelId: 'C123',
          text: '',
        }),
      ).rejects.toThrow('text is required');
    });

    it('throws BadRequestException when text is whitespace only', async () => {
      await expect(
        controller.sendMessage(organizationId, {
          channelId: 'C123',
          text: '   ',
        }),
      ).rejects.toThrow('text is required');
    });

    it('throws BadRequestException when text exceeds 4000 characters', async () => {
      const longText = 'a'.repeat(4001);

      await expect(
        controller.sendMessage(organizationId, {
          channelId: 'C123',
          text: longText,
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.sendMessage(organizationId, {
          channelId: 'C123',
          text: longText,
        }),
      ).rejects.toThrow('text must be 4000 characters or less');
    });

    it('accepts text at exactly 4000 characters', async () => {
      slackInternal.sendMessage.mockResolvedValue(mockSendMessageResult);
      const maxText = 'a'.repeat(4000);

      await expect(
        controller.sendMessage(organizationId, {
          channelId: 'C123',
          text: maxText,
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('createBlockerTicketSuggestion', () => {
    it('returns a slack draft with ticket metadata', async () => {
      slackProactive.createBlockerTicketSuggestion.mockResolvedValue({
        slackSuggestionId: 'suggestion_1',
        recipientName: 'engineering',
        recipientType: 'channel',
        message:
          'Logged API dependency blocked as <https://linear.app/acme/issue/PROJ-123|PROJ-123>.',
        whySuggested: 'Ticket was created from a guided blocker escalation.',
      });

      const result = await controller.createBlockerTicketSuggestion(organizationId, {
        userId: 'user_1',
        sessionId: 'session_1',
        ticketKey: 'PROJ-123',
        ticketUrl: 'https://linear.app/acme/issue/PROJ-123',
        ticketTitle: 'Unblock vendor API integration',
        blockerTitle: 'API dependency blocked',
        meetingTitle: 'Sprint planning',
      });

      expect(result.slackSuggestionId).toBe('suggestion_1');
      expect(result.message).toContain('PROJ-123');
      expect(slackProactive.createBlockerTicketSuggestion).toHaveBeenCalledWith({
        organizationId,
        userId: 'user_1',
        sessionId: 'session_1',
        ticketKey: 'PROJ-123',
        ticketUrl: 'https://linear.app/acme/issue/PROJ-123',
        ticketTitle: 'Unblock vendor API integration',
        blockerTitle: 'API dependency blocked',
        meetingTitle: 'Sprint planning',
      });
    });

    it('throws when the proactive service cannot resolve a recipient', async () => {
      slackProactive.createBlockerTicketSuggestion.mockResolvedValue(null);

      await expect(
        controller.createBlockerTicketSuggestion(organizationId, {
          userId: 'user_1',
          sessionId: 'session_1',
          ticketKey: 'PROJ-123',
          ticketUrl: 'https://linear.app/acme/issue/PROJ-123',
          ticketTitle: 'Unblock vendor API integration',
          blockerTitle: 'API dependency blocked',
        }),
      ).rejects.toThrow('Unable to create Slack suggestion for blocker ticket');
    });
  });
});
