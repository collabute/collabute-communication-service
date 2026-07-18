jest.mock('@paralleldrive/cuid2', () => ({
  createId: () => 'mock_id',
}));

import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DrizzleService } from '../database';
import type { IntegrationNotificationService, TokenEncryptionService } from '../common';
import type { RedisService } from '../redis';
import { SlackOAuthService } from './slack-oauth.service';

describe('SlackOAuthService', () => {
  let service: SlackOAuthService;
  let db: {
    select: jest.Mock;
    update: jest.Mock;
    insert: jest.Mock;
  };
  let insertValues: jest.Mock;
  let updateSet: jest.Mock;

  function mockSelectSequence(results: unknown[][]): void {
    db.select.mockImplementation(() => {
      const result = results.shift() ?? [];
      return {
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue(result),
          }),
        }),
      };
    });
  }

  beforeEach(() => {
    insertValues = jest.fn().mockResolvedValue(undefined);
    updateSet = jest.fn().mockReturnValue({
      where: jest.fn().mockResolvedValue(undefined),
    });

    db = {
      select: jest.fn(),
      update: jest.fn().mockReturnValue({
        set: updateSet,
      }),
      insert: jest.fn().mockReturnValue({
        values: insertValues,
      }),
    };

    const configService = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'SLACK_CLIENT_ID':
            return 'client-id';
          case 'SLACK_CLIENT_SECRET':
            return 'client-secret';
          case 'SLACK_REDIRECT_URI':
            return 'https://api.collabute.com/api/slack/oauth/callback';
          case 'INTERNAL_SERVICE_KEY':
            return 'state-secret';
          case 'FRONTEND_URL':
            return 'https://dev.collabute.ai/';
          default:
            return undefined;
        }
      }),
    } as unknown as ConfigService;
    const drizzle = { db } as unknown as DrizzleService;
    const tokenEncryption = {
      encrypt: jest.fn().mockReturnValue('enc-token'),
    } as unknown as TokenEncryptionService;
    const redis = {
      isAvailable: jest.fn().mockReturnValue(false),
      setIfAbsent: jest.fn().mockResolvedValue(true),
    } as unknown as RedisService;
    const integrationNotifications = {
      notifyConnected: jest.fn(),
      notifyDisconnected: jest.fn(),
    } as unknown as IntegrationNotificationService;

    service = new SlackOAuthService(
      configService,
      drizzle,
      tokenEncryption,
      redis,
      integrationNotifications,
    );
  });

  // Build a valid signed OAuth state for the given org (raw/unsigned state is
  // rejected since the CSRF fix).
  function signedStateFor(organizationId: string, userId?: string): string {
    const url = service.getInstallUrl(organizationId, userId ? { userId } : {});
    return new URL(url).searchParams.get('state') ?? '';
  }

  // configService/tokenEncryption/redis mocks below are declared inside
  // beforeEach (function-scoped), so they aren't visible to individual `it`
  // blocks. This helper rebuilds the same shapes for tests that need their
  // own standalone service instance (e.g. with a custom drizzle/inbox mock).
  function buildCollaboratorMocks(): {
    configService: ConfigService;
    tokenEncryption: TokenEncryptionService;
    redis: RedisService;
  } {
    const configService = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'SLACK_CLIENT_ID':
            return 'client-id';
          case 'SLACK_CLIENT_SECRET':
            return 'client-secret';
          case 'SLACK_REDIRECT_URI':
            return 'https://api.collabute.com/api/slack/oauth/callback';
          case 'INTERNAL_SERVICE_KEY':
            return 'state-secret';
          case 'FRONTEND_URL':
            return 'https://dev.collabute.ai/';
          default:
            return undefined;
        }
      }),
    } as unknown as ConfigService;
    const tokenEncryption = {
      encrypt: jest.fn().mockReturnValue('enc-token'),
    } as unknown as TokenEncryptionService;
    const redis = {
      isAvailable: jest.fn().mockReturnValue(false),
      setIfAbsent: jest.fn().mockResolvedValue(true),
    } as unknown as RedisService;

    return { configService, tokenEncryption, redis };
  }

  afterEach(() => {
    jest.restoreAllMocks();
    delete (global as Record<string, unknown>).fetch;
  });

  it('persists granted bot scopes and channel capabilities for new installs', async () => {
    const state = signedStateFor('org-123', 'user-abc');
    mockSelectSequence([[{ id: 'org-123' }], []]);
    (global as Record<string, unknown>).fetch = jest.fn().mockResolvedValue({
      json: jest.fn().mockResolvedValue({
        ok: true,
        access_token: 'xoxb-token',
        scope: 'groups:read,channels:read',
        team: { id: 'T123', name: 'Collabute' },
        bot_user_id: 'B123',
        authed_user: { id: 'U123' },
      }),
    });

    await service.handleCallback('oauth-code', state);

    // installerUserId must be the Collabute user id carried on the signed
    // OAuth state, not Slack's authed_user.id ('U123').
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: 'T123',
        teamName: 'Collabute',
        accessToken: 'enc-token',
        grantedBotScopes: ['channels:read', 'groups:read'],
        canReadPublicChannels: true,
        canReadPrivateChannels: true,
        capabilitiesSyncedAt: expect.any(Date),
        botUserId: 'B123',
        installerUserId: 'user-abc',
        organizationId: 'org-123',
      }),
    );
  });

  it('uses signed mobile state and returns mobile callback metadata', async () => {
    const url = service.getInstallUrl('org-123', { returnTo: 'mobile' });
    const state = new URL(url).searchParams.get('state');
    expect(state).toBeTruthy();
    expect(state).not.toBe('org-123');
    expect(service.resolveCallbackRedirect('success', undefined, state ?? undefined)).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=slack&status=success',
    );

    mockSelectSequence([[{ id: 'org-123' }], []]);
    (global as Record<string, unknown>).fetch = jest.fn().mockResolvedValue({
      json: jest.fn().mockResolvedValue({
        ok: true,
        access_token: 'xoxb-token',
        scope: 'channels:read',
        team: { id: 'T123', name: 'Collabute' },
      }),
    });

    await expect(service.handleCallback('oauth-code', state ?? '')).resolves.toEqual(
      expect.objectContaining({
        organizationId: 'org-123',
        returnTo: 'mobile',
      }),
    );
  });

  it('uses signed web state and returns callbacks to the frontend', () => {
    const url = service.getInstallUrl('org-123', { returnTo: 'web' });
    const state = new URL(url).searchParams.get('state');

    expect(state).toBeTruthy();
    expect(service.resolveCallbackRedirect('success', undefined, state ?? undefined)).toBe(
      'https://dev.collabute.ai/app/integrations?provider=slack&status=success',
    );
    expect(
      service.resolveCallbackRedirect(
        'error',
        'token=secret&error_description=private',
        state ?? undefined,
      ),
    ).toBe(
      'https://dev.collabute.ai/app/integrations?provider=slack&status=error&error=oauth_failed',
    );
  });

  it('does not trust a return target when state validation fails', () => {
    const url = service.getInstallUrl('org-123', { returnTo: 'mobile' });
    const state = new URL(url).searchParams.get('state');
    const decoded = JSON.parse(Buffer.from(state ?? '', 'base64url').toString('utf8')) as {
      signature: string;
    };
    const tampered = Buffer.from(
      JSON.stringify({ ...decoded, signature: '0'.repeat(decoded.signature.length) }),
    ).toString('base64url');

    expect(service.resolveCallbackRedirect('error', 'invalid_state', tampered)).toBe(
      'collabute://open?integration=slack&status=error&error=invalid_state',
    );
  });

  it('updates existing workspace rows atomically on reinstall', async () => {
    const state = signedStateFor('org-123', 'user-abc');
    mockSelectSequence([[{ id: 'org-123' }], [{ teamId: 'T123', organizationId: 'org-123' }]]);
    (global as Record<string, unknown>).fetch = jest.fn().mockResolvedValue({
      json: jest.fn().mockResolvedValue({
        ok: true,
        access_token: 'xoxb-token',
        scope: 'channels:read',
        team: { id: 'T123', name: 'Collabute' },
        bot_user_id: 'B123',
        authed_user: { id: 'U123' },
      }),
    });

    await service.handleCallback('oauth-code', state);

    // installerUserId must be the Collabute user id carried on the signed
    // OAuth state, not Slack's authed_user.id ('U123').
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        teamName: 'Collabute',
        accessToken: 'enc-token',
        grantedBotScopes: ['channels:read'],
        canReadPublicChannels: true,
        canReadPrivateChannels: false,
        capabilitiesSyncedAt: expect.any(Date),
        botUserId: 'B123',
        installerUserId: 'user-abc',
      }),
    );
  });

  it('rejects workspaces that are already connected to another organization', async () => {
    const state = signedStateFor('org-123');
    mockSelectSequence([[{ id: 'org-123' }], [{ teamId: 'T123', organizationId: 'org-456' }]]);
    (global as Record<string, unknown>).fetch = jest.fn().mockResolvedValue({
      json: jest.fn().mockResolvedValue({
        ok: true,
        access_token: 'xoxb-token',
        scope: 'channels:read',
        team: { id: 'T123', name: 'Collabute' },
      }),
    });

    await expect(service.handleCallback('oauth-code', state)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects an unsigned raw organization id as OAuth state (CSRF)', async () => {
    await expect(service.handleCallback('oauth-code', 'org-123')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('fires a connected notification with the installing user as recipient', async () => {
    const { configService, tokenEncryption, redis } = buildCollaboratorMocks();
    // handleCallback issues two selects: (1) organization lookup — must find
    // 'org_1' — then (2) existing-workspace-by-teamId lookup, which must come
    // back empty so the method takes the insert (new install) branch below,
    // matching the `insert` mock provided here. A single reused select shape
    // would make call (2) resolve to the org row and incorrectly trip the
    // "already connected to another organization" guard.
    const selectResults: unknown[][] = [[{ id: 'org_1', name: 'Acme' }], []];
    const drizzleMock = {
      db: {
        select: jest.fn(() => {
          const result = selectResults.shift() ?? [];
          return {
            from: jest.fn(() => ({
              where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue(result) })),
            })),
          };
        }),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const scopedService = new SlackOAuthService(
      configService as never,
      drizzleMock as never,
      tokenEncryption as never,
      redis as never,
      integrationNotificationsMock as never,
    );

    const state = scopedService['createOAuthState']('org_1', { userId: 'user_1' });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          access_token: 'xoxb-token',
          team: { id: 'T123', name: 'Acme' },
          bot_user_id: 'B123',
          authed_user: { id: 'U123' },
          scope: 'channels:read,chat:write',
        }),
    }) as never;

    await scopedService.handleCallback('code_123', state);

    expect(integrationNotificationsMock.notifyConnected).toHaveBeenCalledWith(
      'user_1',
      'slack',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('delegates a connected notification with no installing user when the OAuth state carries none', async () => {
    const { configService, tokenEncryption, redis } = buildCollaboratorMocks();
    // Same two-call select sequencing as the previous test (see comment
    // above): org lookup first, then an empty existing-workspace lookup.
    const selectResults: unknown[][] = [[{ id: 'org_1', name: 'Acme' }], []];
    const drizzleMock = {
      db: {
        select: jest.fn(() => {
          const result = selectResults.shift() ?? [];
          return {
            from: jest.fn(() => ({
              where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue(result) })),
            })),
          };
        }),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const scopedService = new SlackOAuthService(
      configService as never,
      drizzleMock as never,
      tokenEncryption as never,
      redis as never,
      integrationNotificationsMock as never,
    );

    const state = scopedService['createOAuthState']('org_1', {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          access_token: 'xoxb-token',
          team: { id: 'T123', name: 'Acme' },
          bot_user_id: 'B123',
          authed_user: { id: 'U123' },
          scope: 'channels:read,chat:write',
        }),
    }) as never;

    await scopedService.handleCallback('code_123', state);

    expect(integrationNotificationsMock.notifyConnected).toHaveBeenCalledWith(
      undefined,
      'slack',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('fires a disconnected notification using the workspace installerUserId', async () => {
    const { configService, tokenEncryption, redis } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([{ id: 'ws_1', installerUserId: 'user_1' }]),
            })),
          })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const scopedService = new SlackOAuthService(
      configService as never,
      drizzleMock as never,
      tokenEncryption as never,
      redis as never,
      integrationNotificationsMock as never,
    );

    await scopedService.disconnect('org_1');

    expect(integrationNotificationsMock.notifyDisconnected).toHaveBeenCalledWith(
      'user_1',
      'slack',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('delegates a disconnected notification with no installer when the workspace has none on file', async () => {
    const { configService, tokenEncryption, redis } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([{ id: 'ws_1', installerUserId: null }]),
            })),
          })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const scopedService = new SlackOAuthService(
      configService as never,
      drizzleMock as never,
      tokenEncryption as never,
      redis as never,
      integrationNotificationsMock as never,
    );

    await scopedService.disconnect('org_1');

    expect(integrationNotificationsMock.notifyDisconnected).toHaveBeenCalledWith(
      null,
      'slack',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('delegates a disconnected notification with the raw stored id when it is a legacy Slack user id (the shared helper decides whether to skip)', async () => {
    const { configService, tokenEncryption, redis } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([{ id: 'ws_1', installerUserId: 'U0123ABCDE' }]),
            })),
          })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const scopedService = new SlackOAuthService(
      configService as never,
      drizzleMock as never,
      tokenEncryption as never,
      redis as never,
      integrationNotificationsMock as never,
    );

    await scopedService.disconnect('org_1');

    expect(integrationNotificationsMock.notifyDisconnected).toHaveBeenCalledWith(
      'U0123ABCDE',
      'slack',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });
});
