jest.mock('@paralleldrive/cuid2', () => ({
  createId: () => 'mock_id',
}));

import { SlackController } from './slack.controller';
import type { SlackApiService } from './slack-api.service';
import type { SlackOAuthService } from './slack-oauth.service';
import type { SlackReactionsService } from './slack-reactions.service';
import type { SlackUserMatcherService } from './slack-user-matcher.service';
import type { SlackShareService } from './slack-share.service';
import type { RequestUser } from '../common';
import { Reflector } from '@nestjs/core';
import {
  Permission,
  PERMISSIONS_KEY,
} from '../common/guards/permissions.guard';

describe('SlackController', () => {
  let controller: SlackController;
  let apiService: jest.Mocked<SlackApiService>;
  let oauthService: jest.Mocked<SlackOAuthService>;

  function createUser(organizationId?: string): RequestUser {
    return {
      id: 'user-123',
      organizationId,
    } as RequestUser;
  }

  beforeEach(() => {
    oauthService = {
      isConfigured: jest.fn(),
      getInstallUrl: jest.fn(),
      handleCallback: jest.fn(),
      disconnect: jest.fn(),
      resolveCallbackRedirect: jest.fn(),
    } as unknown as jest.Mocked<SlackOAuthService>;
    apiService = {
      getWorkspaceConnectionStatus: jest.fn(),
      listChannels: jest.fn(),
      clearCache: jest.fn(),
      sendMessage: jest.fn(),
      sendDirectMessage: jest.fn(),
    } as unknown as jest.Mocked<SlackApiService>;
    const matcherService = {
      syncAndMatchUsers: jest.fn(),
      matchParticipantsToSlack: jest.fn(),
    } as unknown as jest.Mocked<SlackUserMatcherService>;
    const reactionsService = {} as jest.Mocked<SlackReactionsService>;
    const shareService = {
      shareMeeting: jest.fn(),
    } as unknown as jest.Mocked<SlackShareService>;
    controller = new SlackController(
      oauthService,
      apiService,
      matcherService,
      reactionsService,
      shareService,
    );
  });

  it('passes returnTo=web into signed state creation', () => {
    oauthService.isConfigured.mockReturnValue(true);
    oauthService.getInstallUrl.mockReturnValue('https://slack.com/oauth/v2/authorize');

    controller.getInstallUrl(createUser('org-123'), 'web');

    expect(oauthService.getInstallUrl).toHaveBeenCalledWith('org-123', {
      userId: 'user-123',
      returnTo: 'web',
    });
  });

  it('requires integration:view to list channels', () => {
    const reflector = new Reflector();

    expect(
      reflector.get(PERMISSIONS_KEY, SlackController.prototype.listChannels),
    ).toEqual([Permission.INTEGRATION_VIEW]);
  });

  it('returns disconnected when the user has no organization', async () => {
    await expect(controller.getStatus(createUser())).resolves.toEqual({
      connected: false,
      workspaceName: null,
      workspaceId: null,
      installedAt: null,
    });
  });

  it('returns disconnected when no Slack workspace is connected', async () => {
    apiService.getWorkspaceConnectionStatus.mockResolvedValue(null);

    await expect(controller.getStatus(createUser('org-123'))).resolves.toEqual({
      connected: false,
      workspaceName: null,
      workspaceId: null,
      installedAt: null,
    });
  });

  it('returns connected status with full-access capabilities', async () => {
    apiService.getWorkspaceConnectionStatus.mockResolvedValue({
      workspaceId: 'T123',
      workspaceName: 'Collabute',
      installedAt: new Date('2026-03-27T00:00:00.000Z'),
      capabilities: {
        canReadPublicChannels: true,
        canReadPrivateChannels: true,
      },
      warnings: [],
    });

    await expect(controller.getStatus(createUser('org-123'))).resolves.toEqual({
      connected: true,
      workspaceName: 'Collabute',
      workspaceId: 'T123',
      installedAt: '2026-03-27T00:00:00.000Z',
      capabilities: {
        canReadPublicChannels: true,
        canReadPrivateChannels: true,
      },
      warnings: [],
    });
  });

  it('returns connected status with public-only warning when private access is unavailable', async () => {
    apiService.getWorkspaceConnectionStatus.mockResolvedValue({
      workspaceId: 'T123',
      workspaceName: 'Collabute',
      installedAt: new Date('2026-03-27T00:00:00.000Z'),
      capabilities: {
        canReadPublicChannels: true,
        canReadPrivateChannels: false,
      },
      warnings: ['Private channel access unavailable; public channels only.'],
    });

    await expect(controller.getStatus(createUser('org-123'))).resolves.toEqual({
      connected: true,
      workspaceName: 'Collabute',
      workspaceId: 'T123',
      installedAt: '2026-03-27T00:00:00.000Z',
      capabilities: {
        canReadPublicChannels: true,
        canReadPrivateChannels: false,
      },
      warnings: ['Private channel access unavailable; public channels only.'],
    });
  });

  it('returns connected status with unknown capabilities when verification fails', async () => {
    apiService.getWorkspaceConnectionStatus.mockResolvedValue({
      workspaceId: 'T123',
      workspaceName: 'Collabute',
      installedAt: new Date('2026-03-27T00:00:00.000Z'),
      capabilities: null,
      warnings: ['Slack connected, but channel access could not be verified right now.'],
    });

    await expect(controller.getStatus(createUser('org-123'))).resolves.toEqual({
      connected: true,
      workspaceName: 'Collabute',
      workspaceId: 'T123',
      installedAt: '2026-03-27T00:00:00.000Z',
      capabilities: null,
      warnings: ['Slack connected, but channel access could not be verified right now.'],
    });
  });

  it('redirects Slack OAuth errors with state before requiring a code', async () => {
    const res = { redirect: jest.fn() };
    oauthService.resolveCallbackRedirect.mockReturnValue(
      'collabute-mobile://integrations/oauth-complete?provider=slack&status=error&error=access_denied',
    );

    await controller.handleCallback(
      { error: 'access_denied', state: 'mobile-state' },
      res as never,
    );

    expect(oauthService.handleCallback).not.toHaveBeenCalled();
    expect(oauthService.resolveCallbackRedirect).toHaveBeenCalledWith(
      'error',
      'access_denied',
      'mobile-state',
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'collabute-mobile://integrations/oauth-complete?provider=slack&status=error&error=access_denied',
    );
  });
});
