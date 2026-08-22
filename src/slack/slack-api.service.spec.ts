import type { DrizzleService } from '../database';
import type { TokenEncryptionService } from '../common';
import type { SlackErrorTrackerService } from './slack-error-tracker.service';
import type { SlackRateLimiterService } from './slack-rate-limiter.service';
import { SlackApiService } from './slack-api.service';
import { CHANNEL_ACCESS_UNVERIFIED_WARNING } from './slack-channel-access.util';

describe('SlackApiService', () => {
  let service: SlackApiService;
  let rateLimiter: jest.Mocked<SlackRateLimiterService>;
  let errorTracker: jest.Mocked<SlackErrorTrackerService>;

  const organizationId = 'org-123';
  const workspaceId = 'workspace-123';

  function createWorkspace(overrides?: {
    grantedBotScopes?: string[] | null;
    canReadPublicChannels?: boolean | null;
    canReadPrivateChannels?: boolean | null;
  }) {
    return {
      id: workspaceId,
      teamId: 'T123',
      teamName: 'Collabute',
      accessToken: 'enc-token',
      grantedBotScopes: overrides?.grantedBotScopes ?? null,
      canReadPublicChannels: overrides?.canReadPublicChannels ?? null,
      canReadPrivateChannels: overrides?.canReadPrivateChannels ?? null,
      capabilitiesSyncedAt: null,
      botUserId: 'B123',
      installerUserId: 'U123',
      createdAt: new Date('2026-03-27T00:00:00.000Z'),
      updatedAt: new Date('2026-03-27T00:00:00.000Z'),
      organizationId,
    };
  }

  function createMissingScopeError(): Error & {
    code?: string;
    data?: { error?: string };
  } {
    const error = new Error('An API error occurred: missing_scope') as Error & {
      code?: string;
      data?: { error?: string };
    };
    error.code = 'slack_webapi_platform_error';
    error.data = { error: 'missing_scope' };
    return error;
  }

  function createSlackError(code: string): Error & { data?: { error?: string } } {
    const error = new Error(`An API error occurred: ${code}`) as Error & {
      data?: { error?: string };
    };
    error.data = { error: code };
    return error;
  }

  beforeEach(() => {
    const drizzle = { db: {} } as DrizzleService;
    const tokenEncryption = {
      decrypt: jest.fn().mockReturnValue('xoxb-token'),
    } as unknown as jest.Mocked<TokenEncryptionService>;
    rateLimiter = {
      acquireWithWait: jest.fn().mockResolvedValue(true),
      setRetryAfter: jest.fn(),
      getBucketState: jest.fn().mockReturnValue({
        tokens: 10,
        isRateLimited: false,
        retryAfterMs: null,
      }),
      clearWorkspace: jest.fn(),
    } as unknown as jest.Mocked<SlackRateLimiterService>;
    errorTracker = {
      trackError: jest.fn(),
      isWorkspaceHealthy: jest.fn().mockReturnValue({ healthy: true }),
    } as unknown as jest.Mocked<SlackErrorTrackerService>;

    service = new SlackApiService(drizzle, tokenEncryption, rateLimiter, errorTracker);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete (global as Record<string, unknown>).fetch;
  });

  it('uses one combined conversations.list call for full-access workspaces', async () => {
    const workspace = createWorkspace({
      grantedBotScopes: ['channels:read', 'groups:read'],
      canReadPublicChannels: true,
      canReadPrivateChannels: true,
    });
    const conversationsList = jest.fn().mockResolvedValue({
      ok: true,
      channels: [{ id: 'C123', name: 'general', is_private: false, is_member: true }],
    });

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: { conversations: { list: conversationsList } } as never,
      workspaceId,
    });

    await service.listChannels(organizationId);

    expect(conversationsList).toHaveBeenCalledTimes(1);
    expect(conversationsList).toHaveBeenCalledWith({
      types: 'public_channel,private_channel',
      exclude_archived: true,
    });
  });

  it('goes straight to public channels when private access is disabled', async () => {
    const workspace = createWorkspace({
      grantedBotScopes: ['channels:read'],
      canReadPublicChannels: true,
      canReadPrivateChannels: false,
    });
    const conversationsList = jest.fn().mockResolvedValue({
      ok: true,
      channels: [{ id: 'C123', name: 'general', is_private: false, is_member: true }],
    });

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: { conversations: { list: conversationsList } } as never,
      workspaceId,
    });

    await service.listChannels(organizationId);

    expect(conversationsList).toHaveBeenCalledTimes(1);
    expect(conversationsList).toHaveBeenCalledWith({
      types: 'public_channel',
      exclude_archived: true,
    });
  });

  it('forces public-only listing when includePrivate is false', async () => {
    const workspace = createWorkspace({
      grantedBotScopes: ['channels:read', 'groups:read'],
      canReadPublicChannels: true,
      canReadPrivateChannels: true,
    });
    const conversationsList = jest.fn().mockResolvedValue({
      ok: true,
      channels: [{ id: 'C123', name: 'general', is_private: false, is_member: true }],
    });

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: { conversations: { list: conversationsList } } as never,
      workspaceId,
    });

    await service.listChannels(organizationId, false);

    expect(conversationsList).toHaveBeenCalledTimes(1);
    expect(conversationsList).toHaveBeenCalledWith({
      types: 'public_channel',
      exclude_archived: true,
    });
  });

  it('backfills legacy workspace capabilities from auth.test headers', async () => {
    const workspace = createWorkspace();
    const persistSpy = jest
      .spyOn(service as any, 'persistWorkspaceChannelAccessCapabilities')
      .mockResolvedValue(undefined);
    const conversationsList = jest.fn().mockResolvedValue({
      ok: true,
      channels: [{ id: 'C123', name: 'general', is_private: false, is_member: true }],
    });

    (global as Record<string, unknown>).fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: {
        get: (name: string) => (name === 'x-oauth-scopes' ? 'groups:read,channels:read' : null),
      },
      json: jest.fn().mockResolvedValue({ ok: true }),
    });

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: { conversations: { list: conversationsList } } as never,
      workspaceId,
    });

    await service.listChannels(organizationId);

    expect(persistSpy).toHaveBeenCalledWith(
      workspace,
      {
        canReadPublicChannels: true,
        canReadPrivateChannels: true,
      },
      {
        grantedBotScopes: ['channels:read', 'groups:read'],
        source: 'auth_test_headers',
      },
    );
    expect(conversationsList).toHaveBeenCalledTimes(1);
  });

  it('falls back to a capability probe when auth.test headers are unavailable', async () => {
    const workspace = createWorkspace();
    const persistSpy = jest
      .spyOn(service as any, 'persistWorkspaceChannelAccessCapabilities')
      .mockResolvedValue(undefined);
    const conversationsList = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        channels: [{ id: 'G123', name: 'private-team', is_private: true, is_member: true }],
      })
      .mockResolvedValueOnce({
        ok: true,
        channels: [{ id: 'C123', name: 'general', is_private: false, is_member: true }],
      });

    (global as Record<string, unknown>).fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: jest.fn().mockResolvedValue({ ok: true }),
    });

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: { conversations: { list: conversationsList } } as never,
      workspaceId,
    });

    await service.listChannels(organizationId);

    expect(persistSpy).toHaveBeenCalledWith(
      workspace,
      {
        canReadPublicChannels: true,
        canReadPrivateChannels: true,
      },
      { source: 'channel_probe' },
    );
    expect(conversationsList).toHaveBeenCalledTimes(2);
    expect(conversationsList).toHaveBeenNthCalledWith(1, {
      types: 'public_channel,private_channel',
      exclude_archived: true,
      limit: 1,
    });
    expect(conversationsList).toHaveBeenNthCalledWith(2, {
      types: 'public_channel,private_channel',
      exclude_archived: true,
    });
  });

  it('persists false/false capabilities and stops after classifying both channel scopes as missing', async () => {
    const workspace = createWorkspace();
    const persistSpy = jest
      .spyOn(service as any, 'persistWorkspaceChannelAccessCapabilities')
      .mockResolvedValue(undefined);
    const conversationsList = jest
      .fn()
      .mockRejectedValueOnce(createMissingScopeError())
      .mockRejectedValueOnce(createMissingScopeError());

    (global as Record<string, unknown>).fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: jest.fn().mockResolvedValue({ ok: true }),
    });

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: { conversations: { list: conversationsList } } as never,
      workspaceId,
    });

    await expect(service.listChannels(organizationId)).rejects.toThrow('missing_scope');

    expect(persistSpy).toHaveBeenCalledWith(
      workspace,
      {
        canReadPublicChannels: false,
        canReadPrivateChannels: false,
      },
      { source: 'channel_probe' },
    );
    expect(conversationsList).toHaveBeenCalledTimes(2);
  });

  it('returns unknown capabilities in status when the legacy sync fails unexpectedly', async () => {
    const workspace = createWorkspace();

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest
      .spyOn(service as any, 'syncLegacyWorkspaceChannelAccessCapabilities')
      .mockRejectedValue(new Error('token_expired'));

    await expect(service.getWorkspaceConnectionStatus(organizationId)).resolves.toEqual({
      workspaceId: 'T123',
      workspaceName: 'Collabute',
      installedAt: new Date('2026-03-27T00:00:00.000Z'),
      capabilities: null,
      warnings: [CHANNEL_ACCESS_UNVERIFIED_WARNING],
    });
  });

  it('wraps capability sync failures in the standard listChannels error shape', async () => {
    const workspace = createWorkspace();

    jest.spyOn(service as any, 'getWorkspaceByOrganizationId').mockResolvedValue(workspace);
    jest
      .spyOn(service as any, 'ensureWorkspaceChannelAccessCapabilities')
      .mockRejectedValue(new Error('token_expired'));

    await expect(service.listChannels(organizationId)).rejects.toThrow(
      'Failed to list Slack channels: token_expired',
    );
  });

  it('falls back to readable channel history when Slack rejects bot-token search', async () => {
    const search = jest.fn().mockRejectedValue(createSlackError('not_allowed_token_type'));
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: { search: { messages: search } } as never,
      workspaceId,
    });
    jest
      .spyOn(service, 'listChannels')
      .mockResolvedValue([{ id: 'C123', name: 'general', isPrivate: false, isMember: true }]);
    jest.spyOn(service, 'getConversationMessages').mockResolvedValue({
      messages: [
        {
          ts: '1',
          text: 'Sadi owns the mobile launch',
          channelId: 'C123',
          timestamp: '2026-07-09T12:00:00.000Z',
        },
        {
          ts: '2',
          text: 'Unrelated update',
          channelId: 'C123',
          timestamp: '2026-07-09T13:00:00.000Z',
        },
      ],
      hasMore: false,
    });

    await expect(service.searchMessages(organizationId, 'Sadi', { limit: 10 })).resolves.toEqual({
      messages: [
        expect.objectContaining({
          text: 'Sadi owns the mobile launch',
          channelId: 'C123',
          channelName: 'general',
        }),
      ],
      total: 1,
    });
  });

  it('does not turn invalid Slack credentials into an empty successful search', async () => {
    jest.spyOn(service, 'getClientForOrg').mockResolvedValue({
      client: {
        search: { messages: jest.fn().mockRejectedValue(createSlackError('invalid_auth')) },
      } as never,
      workspaceId,
    });

    await expect(service.searchMessages(organizationId, 'Sadi')).rejects.toThrow('invalid_auth');
  });
});
