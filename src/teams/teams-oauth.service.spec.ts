import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DrizzleService } from '../database';
import type { InboxClient } from '../common';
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
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      inboxMock as never,
    );

    const state = service['createOAuthState']('org_1', { userId: 'user_1' });
    jest
      .spyOn(service as unknown as { fetchTenantName: (tenantId: string) => Promise<string | null> }, 'fetchTenantName')
      .mockResolvedValue('Acme Corp');

    await service.handleCallback('tenant_123', state);

    expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        metadata: { integration: 'teams' },
      }),
    );
  });

  it('skips the connected notification when no installing user is on the state', async () => {
    const { configServiceMock, redisMock } = buildCollaboratorMocks();
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })) })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      inboxMock as never,
    );

    const state = service['createOAuthState']('org_1', {});
    jest
      .spyOn(service as unknown as { fetchTenantName: (tenantId: string) => Promise<string | null> }, 'fetchTenantName')
      .mockResolvedValue('Acme Corp');

    await service.handleCallback('tenant_123', state);

    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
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
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      inboxMock as never,
    );

    await expect(service.handleCallback('tenant_123', 'org_1')).rejects.toThrow(
      BadRequestException,
    );
    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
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
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      inboxMock as never,
    );

    await service.disconnect('org_1');

    expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        metadata: { integration: 'teams' },
      }),
    );
  });

  it('skips the disconnected notification when the tenant has no installerUserId', async () => {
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
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      inboxMock as never,
    );

    await service.disconnect('org_1');

    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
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
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      redisMock as never,
      inboxMock as never,
    );

    await expect(service.disconnect('org_1')).rejects.toThrow(BadRequestException);
    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
  });
});
