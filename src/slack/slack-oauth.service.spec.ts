jest.mock('@paralleldrive/cuid2', () => ({
  createId: () => 'mock_id',
}));

import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DrizzleService } from '../database';
import type { TokenEncryptionService } from '../common';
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

    service = new SlackOAuthService(configService, drizzle, tokenEncryption, redis);
  });

  // Build a valid signed OAuth state for the given org (raw/unsigned state is
  // rejected since the CSRF fix).
  function signedStateFor(organizationId: string): string {
    const url = service.getInstallUrl(organizationId);
    return new URL(url).searchParams.get('state') ?? '';
  }

  afterEach(() => {
    jest.restoreAllMocks();
    delete (global as Record<string, unknown>).fetch;
  });

  it('persists granted bot scopes and channel capabilities for new installs', async () => {
    const state = signedStateFor('org-123');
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
        installerUserId: 'U123',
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

    await expect(service.handleCallback('oauth-code', state ?? '')).resolves.toEqual({
      organizationId: 'org-123',
      returnTo: 'mobile',
    });
  });

  it('preserves the mobile redirect target even when state validation fails', () => {
    const url = service.getInstallUrl('org-123', { returnTo: 'mobile' });
    const state = new URL(url).searchParams.get('state');
    const decoded = JSON.parse(Buffer.from(state ?? '', 'base64url').toString('utf8')) as {
      signature: string;
    };
    const tampered = Buffer.from(
      JSON.stringify({ ...decoded, signature: '0'.repeat(decoded.signature.length) }),
    ).toString('base64url');

    expect(service.resolveCallbackRedirect('error', 'invalid_state', tampered)).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=slack&status=error&error=invalid_state',
    );
  });

  it('updates existing workspace rows atomically on reinstall', async () => {
    const state = signedStateFor('org-123');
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

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        teamName: 'Collabute',
        accessToken: 'enc-token',
        grantedBotScopes: ['channels:read'],
        canReadPublicChannels: true,
        canReadPrivateChannels: false,
        capabilitiesSyncedAt: expect.any(Date),
        botUserId: 'B123',
        installerUserId: 'U123',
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
});
