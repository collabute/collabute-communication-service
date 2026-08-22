import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DrizzleService } from '../database';
import type { RedisService } from '../redis';
import { TeamsOAuthService } from './teams-oauth.service';

describe('TeamsOAuthService', () => {
  function buildCollaboratorMocks(): {
    configServiceMock: ConfigService;
    redisMock: RedisService;
  } {
    const configServiceMock = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'TEAMS_APP_ID':
            return 'app-id';
          case 'TEAMS_REDIRECT_URI':
            return 'https://api.collabute.com/api/teams/oauth/callback';
          case 'INTERNAL_SERVICE_KEY':
            return 'state-secret';
          case 'FRONTEND_URL':
            return 'https://dev.collabute.ai/';
          default:
            return undefined;
        }
      }),
    } as unknown as ConfigService;

    const redisMock = {
      isAvailable: jest.fn().mockReturnValue(false),
      setIfAbsent: jest.fn().mockResolvedValue(true),
    } as unknown as RedisService;

    return { configServiceMock, redisMock };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses signed mobile state and returns the native oauth-complete URI', () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const service = new TeamsOAuthService(
      configServiceMock,
      {} as DrizzleService,
      redisMock,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
    );
    const installUrl = new URL(
      service.getInstallUrl('org_1', { userId: 'user_1', returnTo: 'mobile' }),
    );
    const state = installUrl.searchParams.get('state');

    expect(state).toBeTruthy();
    expect(state).not.toBe('org_1');
    expect(service.resolveCallbackRedirect('success', undefined, state!)).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=teams&status=success',
    );
    expect(
      service.resolveCallbackRedirect(
        'error',
        'token=secret&error_description=private',
        state!,
      ),
    ).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=teams&status=error&error=oauth_failed',
    );
    expect(service.resolveCallbackRedirect('error', 'consent_denied', state!)).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=teams&status=error&error=consent_denied',
    );
  });

  it('preserves a signed web return target and redirects success to the frontend', () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const service = new TeamsOAuthService(
      configServiceMock,
      {} as DrizzleService,
      redisMock,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
    );
    const installUrl = new URL(
      service.getInstallUrl('org_1', { userId: 'user_1', returnTo: 'web' }),
    );
    const state = installUrl.searchParams.get('state');

    expect(state).toBeTruthy();
    expect(service.resolveCallbackRedirect('success', undefined, state!)).toBe(
      'https://dev.collabute.ai/app/integrations?provider=teams&status=success',
    );
  });

  it('returns safe web callback errors', () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const service = new TeamsOAuthService(
      configServiceMock,
      {} as DrizzleService,
      redisMock,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
    );
    const installUrl = new URL(service.getInstallUrl('org_1', { returnTo: 'web' }));

    expect(
      service.resolveCallbackRedirect(
        'error',
        'token=secret&error_description=private',
        installUrl.searchParams.get('state')!,
      ),
    ).toBe(
      'https://dev.collabute.ai/app/integrations?provider=teams&status=error&error=oauth_failed',
    );
  });

  it('does not trust a web target added without updating the state signature', () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const service = new TeamsOAuthService(
      configServiceMock,
      {} as DrizzleService,
      redisMock,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
    );
    const installUrl = new URL(service.getInstallUrl('org_1'));
    const state = installUrl.searchParams.get('state')!;
    const decoded = JSON.parse(Buffer.from(state, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const tampered = Buffer.from(JSON.stringify({ ...decoded, returnTo: 'web' })).toString(
      'base64url',
    );

    expect(service.resolveCallbackRedirect('error', 'access_denied', tampered)).toBe(
      'collabute://open?integration=teams&status=error&error=access_denied',
    );
  });

  it('fires a connected notification with the installing user as recipient', async () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      integrationNotificationsMock as never,
    );

    const state = service['createOAuthState']('org_1', { userId: 'user_1' });
    jest
      .spyOn(service as unknown as { fetchTenantName: (tenantId: string) => Promise<string | null> }, 'fetchTenantName')
      .mockResolvedValue('Acme Corp');

    await service.handleCallback('tenant_123', state);

    expect(integrationNotificationsMock.notifyConnected).toHaveBeenCalledWith(
      'user_1',
      'teams',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('delegates a connected notification with no installing user when the OAuth state carries none', async () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      integrationNotificationsMock as never,
    );

    const state = service['createOAuthState']('org_1', {});
    jest
      .spyOn(service as unknown as { fetchTenantName: (tenantId: string) => Promise<string | null> }, 'fetchTenantName')
      .mockResolvedValue('Acme Corp');

    await service.handleCallback('tenant_123', state);

    expect(integrationNotificationsMock.notifyConnected).toHaveBeenCalledWith(
      undefined,
      'teams',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('rejects an unsigned raw organization id as OAuth state (CSRF)', async () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      integrationNotificationsMock as never,
    );

    await expect(service.handleCallback('tenant_123', 'org_1')).rejects.toThrow(
      BadRequestException,
    );
    expect(integrationNotificationsMock.notifyConnected).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification using the tenant installerUserId', async () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([{ id: 'tenant_row_1', installerUserId: 'user_1' }]),
            })),
          })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      integrationNotificationsMock as never,
    );

    await service.disconnect('org_1');

    expect(integrationNotificationsMock.notifyDisconnected).toHaveBeenCalledWith(
      'user_1',
      'teams',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('delegates a disconnected notification with no installer when the tenant has none on file', async () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([{ id: 'tenant_row_1', installerUserId: null }]),
            })),
          })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      integrationNotificationsMock as never,
    );

    await service.disconnect('org_1');

    expect(integrationNotificationsMock.notifyDisconnected).toHaveBeenCalledWith(
      null,
      'teams',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('throws when disconnecting an organization with no connected tenant', async () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      integrationNotificationsMock as never,
    );

    await expect(service.disconnect('org_1')).rejects.toThrow(BadRequestException);
    expect(integrationNotificationsMock.notifyDisconnected).not.toHaveBeenCalled();
  });
});
