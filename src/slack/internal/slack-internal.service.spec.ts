import { Test, TestingModule } from '@nestjs/testing';
import { SlackInternalService } from './slack-internal.service';
import { SlackApiService } from '../slack-api.service';
import { DrizzleService } from '../../database';
import type { SlackUser, SlackChannel, SlackChannelInfo, SlackMessage } from '../slack.types';

describe('SlackInternalService', () => {
  let service: SlackInternalService;
  let slackApi: jest.Mocked<SlackApiService>;

  const organizationId = 'org-123';

  const mockChannel: SlackChannel = {
    id: 'C123',
    name: 'general',
    isPrivate: false,
    isMember: true,
  };

  const mockChannelInfo: SlackChannelInfo = {
    ...mockChannel,
    topic: 'General discussions',
    purpose: 'Team chat',
    memberCount: 50,
  };

  const mockUser: SlackUser = {
    id: 'U123',
    name: 'john',
    realName: 'John Doe',
    email: 'john@example.com',
    isBot: false,
    isDeleted: false,
    profile: {
      displayName: 'John',
      realName: 'John Doe',
    },
  };

  const mockMessage: SlackMessage = {
    ts: '1234567890.123456',
    text: 'Hello world',
    userId: 'U123',
    channelId: 'C123',
    timestamp: '2024-01-15T10:00:00Z',
  };

  beforeEach(async () => {
    const mockSlackApi = {
      getWorkspaceConnectionStatus: jest.fn(),
      getChannelInfo: jest.fn(),
      getConversationMessages: jest.fn(),
      searchMessages: jest.fn(),
      listChannels: jest.fn(),
      listUsers: jest.fn(),
      getUserInfo: jest.fn(),
      getThreadReplies: jest.fn(),
      sendMessage: jest.fn(),
      postMessage: jest.fn(),
      getPermalink: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SlackInternalService,
        { provide: SlackApiService, useValue: mockSlackApi },
        { provide: DrizzleService, useValue: { db: {} } },
      ],
    }).compile();

    service = module.get<SlackInternalService>(SlackInternalService);
    slackApi = module.get(SlackApiService);
  });

  describe('getConnectionStatus', () => {
    it('returns disconnected when no workspace is connected', async () => {
      slackApi.getWorkspaceConnectionStatus.mockResolvedValue(null);

      const result = await service.getConnectionStatus(organizationId);

      expect(result).toEqual({ isConnected: false });
    });

    it('returns connected status with full-access capabilities', async () => {
      slackApi.getWorkspaceConnectionStatus.mockResolvedValue({
        workspaceId: 'T123',
        workspaceName: 'Collabute',
        installedAt: new Date('2026-03-27T00:00:00.000Z'),
        capabilities: {
          canReadPublicChannels: true,
          canReadPrivateChannels: true,
        },
        warnings: [],
      });

      const result = await service.getConnectionStatus(organizationId);

      expect(result).toEqual({
        isConnected: true,
        workspaceName: 'Collabute',
        capabilities: {
          canReadPublicChannels: true,
          canReadPrivateChannels: true,
        },
        warnings: [],
      });
    });

    it('returns connected status with a public-only warning', async () => {
      slackApi.getWorkspaceConnectionStatus.mockResolvedValue({
        workspaceId: 'T123',
        workspaceName: 'Collabute',
        installedAt: new Date('2026-03-27T00:00:00.000Z'),
        capabilities: {
          canReadPublicChannels: true,
          canReadPrivateChannels: false,
        },
        warnings: ['Private channel access unavailable; public channels only.'],
      });

      const result = await service.getConnectionStatus(organizationId);

      expect(result).toEqual({
        isConnected: true,
        workspaceName: 'Collabute',
        capabilities: {
          canReadPublicChannels: true,
          canReadPrivateChannels: false,
        },
        warnings: ['Private channel access unavailable; public channels only.'],
      });
    });

    it('returns connected status with unknown capabilities when verification fails', async () => {
      slackApi.getWorkspaceConnectionStatus.mockResolvedValue({
        workspaceId: 'T123',
        workspaceName: 'Collabute',
        installedAt: new Date('2026-03-27T00:00:00.000Z'),
        capabilities: null,
        warnings: ['Slack connected, but channel access could not be verified right now.'],
      });

      const result = await service.getConnectionStatus(organizationId);

      expect(result).toEqual({
        isConnected: true,
        workspaceName: 'Collabute',
        capabilities: null,
        warnings: ['Slack connected, but channel access could not be verified right now.'],
      });
    });
  });

  describe('getConversations', () => {
    it('returns messages with channel info', async () => {
      slackApi.getChannelInfo.mockResolvedValue(mockChannelInfo);
      slackApi.getConversationMessages.mockResolvedValue({
        messages: [mockMessage],
        hasMore: false,
      });
      slackApi.getUserInfo.mockResolvedValue(mockUser);

      const result = await service.getConversations(organizationId, 'C123', 20);

      expect(result.type).toBe('slack_conversations');
      expect(result.channelId).toBe('C123');
      expect(result.channelName).toBe('general');
      expect(result.messages).toHaveLength(1);
      expect(result.hasMore).toBe(false);
      expect(result.error).toBeUndefined();
    });

    it('enriches messages with user names', async () => {
      const messageWithoutName: SlackMessage = {
        ...mockMessage,
        userName: undefined,
      };

      slackApi.getChannelInfo.mockResolvedValue(mockChannelInfo);
      slackApi.getConversationMessages.mockResolvedValue({
        messages: [messageWithoutName],
        hasMore: false,
      });
      slackApi.getUserInfo.mockResolvedValue(mockUser);

      const result = await service.getConversations(organizationId, 'C123', 20);

      expect(result.messages[0].userName).toBe('John');
      expect(slackApi.getUserInfo).toHaveBeenCalledWith(organizationId, 'U123');
    });

    it('returns error when API call fails', async () => {
      slackApi.getChannelInfo.mockRejectedValue(new Error('No Slack workspace connected'));

      const result = await service.getConversations(organizationId, 'C123', 20);

      expect(result.type).toBe('slack_conversations');
      expect(result.messages).toEqual([]);
      expect(result.hasMore).toBe(false);
      expect(result.error).toBe('Slack is not connected. Please connect Slack in Settings.');
    });

    it('returns friendly error for channel_not_found', async () => {
      slackApi.getChannelInfo.mockRejectedValue(new Error('channel_not_found'));

      const result = await service.getConversations(organizationId, 'invalid', 20);

      expect(result.error).toBe('Channel not found or bot does not have access.');
    });
  });

  describe('searchMessages', () => {
    it('returns search results', async () => {
      slackApi.searchMessages.mockResolvedValue({
        messages: [mockMessage],
        total: 1,
      });

      const result = await service.searchMessages(organizationId, 'hello');

      expect(result.type).toBe('slack_search');
      expect(result.query).toBe('hello');
      expect(result.messages).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.error).toBeUndefined();
    });

    it('passes options to API', async () => {
      slackApi.searchMessages.mockResolvedValue({
        messages: [],
        total: 0,
      });

      await service.searchMessages(organizationId, 'test', {
        channelId: 'C123',
        limit: 10,
      });

      expect(slackApi.searchMessages).toHaveBeenCalledWith(
        organizationId,
        'test',
        expect.objectContaining({
          channelId: 'C123',
          limit: 10,
        }),
      );
    });

    it('returns error when search fails', async () => {
      slackApi.searchMessages.mockRejectedValue(new Error('Search failed'));

      const result = await service.searchMessages(organizationId, 'test');

      expect(result.type).toBe('slack_search');
      expect(result.messages).toEqual([]);
      expect(result.total).toBe(0);
      expect(result.error).toBe('Search failed');
    });
  });

  describe('listChannels', () => {
    const publicChannel: SlackChannel = { ...mockChannel, isPrivate: false };
    const privateChannel: SlackChannel = {
      ...mockChannel,
      id: 'C456',
      name: 'secret',
      isPrivate: true,
    };
    const nonMemberChannel: SlackChannel = {
      ...mockChannel,
      id: 'C789',
      name: 'all-collabute',
      isPrivate: false,
      isMember: false,
    };

    it('returns only readable channels when includePrivate is true', async () => {
      slackApi.listChannels.mockResolvedValue([publicChannel, privateChannel, nonMemberChannel]);

      const result = await service.listChannels(organizationId, true);

      expect(result.type).toBe('slack_channels');
      expect(result.channels).toEqual([publicChannel, privateChannel]);
      expect(result.channelCount).toBe(3);
      expect(result.readableChannelCount).toBe(2);
      expect(result.skippedChannelCount).toBe(1);
      expect(result.error).toBeUndefined();
    });

    it('filters private channels when includePrivate is false', async () => {
      slackApi.listChannels.mockResolvedValue([publicChannel]);

      const result = await service.listChannels(organizationId, false);

      expect(result.channels).toHaveLength(1);
      expect(result.channels[0].name).toBe('general');
      expect(slackApi.listChannels).toHaveBeenCalledWith(organizationId, false);
    });

    it('returns an actionable error when no channels are readable', async () => {
      slackApi.listChannels.mockResolvedValue([nonMemberChannel]);

      const result = await service.listChannels(organizationId, true);

      expect(result.channels).toEqual([]);
      expect(result.channelCount).toBe(1);
      expect(result.readableChannelCount).toBe(0);
      expect(result.skippedChannelCount).toBe(1);
      expect(result.error).toBe(
        'No readable Slack channels found. Invite the bot to a channel first.',
      );
    });

    it('returns error when listing fails', async () => {
      slackApi.listChannels.mockRejectedValue(new Error('API error'));

      const result = await service.listChannels(organizationId);

      expect(result.channels).toEqual([]);
      expect(result.error).toBe('API error');
    });
  });

  describe('getChannelInfo', () => {
    it('returns channel details', async () => {
      slackApi.getChannelInfo.mockResolvedValue(mockChannelInfo);

      const result = await service.getChannelInfo(organizationId, 'C123');

      expect(result.type).toBe('slack_channel_info');
      expect(result.channel).toEqual(mockChannelInfo);
      expect(result.error).toBeUndefined();
    });

    it('returns null channel when not found', async () => {
      slackApi.getChannelInfo.mockResolvedValue(null);

      const result = await service.getChannelInfo(organizationId, 'invalid');

      expect(result.channel).toBeNull();
      expect(result.error).toBe('Channel not found');
    });

    it('returns error when API fails', async () => {
      slackApi.getChannelInfo.mockRejectedValue(new Error('not_in_channel'));

      const result = await service.getChannelInfo(organizationId, 'C123');

      expect(result.channel).toBeNull();
      expect(result.error).toBe('Bot is not a member of this channel.');
    });
  });

  describe('listUsers', () => {
    it('returns user list', async () => {
      slackApi.listUsers.mockResolvedValue([mockUser]);

      const result = await service.listUsers(organizationId);

      expect(result.type).toBe('slack_users');
      expect(result.users).toHaveLength(1);
      expect(result.error).toBeUndefined();
    });

    it('limits results', async () => {
      const manyUsers = Array.from({ length: 50 }, (_, i) => ({
        ...mockUser,
        id: `U${i}`,
      }));
      slackApi.listUsers.mockResolvedValue(manyUsers);

      const result = await service.listUsers(organizationId, 10);

      expect(result.users).toHaveLength(10);
    });

    it('returns error when listing fails', async () => {
      slackApi.listUsers.mockRejectedValue(new Error('missing_scope: users:read'));

      const result = await service.listUsers(organizationId);

      expect(result.users).toEqual([]);
      expect(result.error).toBe('Missing required Slack permissions. Please reconnect Slack.');
    });
  });

  describe('getUserInfo', () => {
    it('returns user details', async () => {
      slackApi.getUserInfo.mockResolvedValue(mockUser);

      const result = await service.getUserInfo(organizationId, 'U123');

      expect(result.type).toBe('slack_user_info');
      expect(result.user).toEqual(mockUser);
      expect(result.error).toBeUndefined();
    });

    it('returns null when user not found', async () => {
      slackApi.getUserInfo.mockResolvedValue(null);

      const result = await service.getUserInfo(organizationId, 'invalid');

      expect(result.user).toBeNull();
      expect(result.error).toBe('User not found');
    });

    it('returns friendly error for user_not_found', async () => {
      slackApi.getUserInfo.mockRejectedValue(new Error('user_not_found'));

      const result = await service.getUserInfo(organizationId, 'invalid');

      expect(result.error).toBe('User not found.');
    });
  });

  describe('getThreadReplies', () => {
    it('returns thread replies', async () => {
      slackApi.getThreadReplies.mockResolvedValue([mockMessage]);
      slackApi.getUserInfo.mockResolvedValue(mockUser);

      const result = await service.getThreadReplies(organizationId, 'C123', '1234567890.123456');

      expect(result.type).toBe('slack_thread_replies');
      expect(result.channelId).toBe('C123');
      expect(result.threadTs).toBe('1234567890.123456');
      expect(result.messages).toHaveLength(1);
      expect(result.error).toBeUndefined();
    });

    it('enriches replies with user names', async () => {
      const replyWithoutName: SlackMessage = {
        ...mockMessage,
        userName: undefined,
      };
      slackApi.getThreadReplies.mockResolvedValue([replyWithoutName]);
      slackApi.getUserInfo.mockResolvedValue(mockUser);

      const result = await service.getThreadReplies(organizationId, 'C123', '1234567890.123456');

      expect(result.messages[0].userName).toBe('John');
    });

    it('returns error when fetching replies fails', async () => {
      slackApi.getThreadReplies.mockRejectedValue(new Error('Thread not found'));

      const result = await service.getThreadReplies(organizationId, 'C123', 'invalid');

      expect(result.messages).toEqual([]);
      expect(result.error).toBe('Thread not found');
    });
  });

  describe('sendMessage', () => {
    it('sends message successfully', async () => {
      slackApi.postMessage.mockResolvedValue({ channelId: 'C123', messageTs: '1234567890.123456' });
      slackApi.getPermalink.mockResolvedValue(
        'https://acme.slack.com/archives/C123/p1234567890123456',
      );

      const result = await service.sendMessage(organizationId, 'C123', 'Hello!');

      expect(result).toEqual({
        type: 'slack_send_message',
        success: true,
        channelId: 'C123',
        messageTs: '1234567890.123456',
        permalink: 'https://acme.slack.com/archives/C123/p1234567890123456',
      });
    });

    it('reports the DM conversation when sent to a user', async () => {
      slackApi.postMessage.mockResolvedValue({ channelId: 'D0DM00001', messageTs: '1.2' });
      slackApi.getPermalink.mockResolvedValue('https://acme.slack.com/archives/D0DM00001/p12');

      const result = await service.sendMessage(organizationId, 'U0MAYA0001', 'Hi Maya');

      expect(slackApi.getPermalink).toHaveBeenCalledWith(organizationId, 'D0DM00001', '1.2');
      expect(result).toMatchObject({
        channelId: 'D0DM00001',
        permalink: 'https://acme.slack.com/archives/D0DM00001/p12',
      });
    });

    it('sends message to thread', async () => {
      slackApi.postMessage.mockResolvedValue({ channelId: 'C123', messageTs: '1234567890.123457' });

      await service.sendMessage(organizationId, 'C123', 'Reply!', '1234567890.123456');

      expect(slackApi.postMessage).toHaveBeenCalledWith(organizationId, 'C123', 'Reply!', {
        threadTs: '1234567890.123456',
      });
    });

    it('returns error when sending fails', async () => {
      slackApi.postMessage.mockRejectedValue(new Error('channel_not_found'));

      const result = await service.sendMessage(organizationId, 'invalid', 'Hello!');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Channel not found or bot does not have access.');
    });

    it('handles null message timestamp', async () => {
      slackApi.postMessage.mockResolvedValue(null);

      const result = await service.sendMessage(organizationId, 'C123', 'Hello!');

      expect(result.success).toBe(true);
      expect(result.messageTs).toBeUndefined();
      expect(slackApi.getPermalink).not.toHaveBeenCalled();
    });
  });

  describe('error message formatting', () => {
    it('handles unknown errors', async () => {
      slackApi.getChannelInfo.mockRejectedValue('string error');

      const result = await service.getChannelInfo(organizationId, 'C123');

      expect(result.error).toBe('An unexpected error occurred');
    });

    it('handles non-Error objects', async () => {
      slackApi.getChannelInfo.mockRejectedValue({ code: 500 });

      const result = await service.getChannelInfo(organizationId, 'C123');

      expect(result.error).toBe('An unexpected error occurred');
    });
  });
});
