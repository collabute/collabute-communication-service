import type { RequestUser } from '../common';
import type { TeamsApiService } from './teams-api.service';
import { TeamsController } from './teams.controller';
import type { TeamsOAuthService } from './teams-oauth.service';
import type { TeamsShareService } from './teams-share.service';
import type { TeamsUserMatcherService } from './teams-user-matcher.service';

describe('TeamsController OAuth return target', () => {
  it('passes returnTo=web into signed state creation', () => {
    const oauthService = {
      isConfigured: jest.fn(() => true),
      getInstallUrl: jest.fn(() => 'https://login.microsoftonline.com/authorize'),
    } as unknown as TeamsOAuthService;
    const controller = new TeamsController(
      oauthService,
      {} as TeamsApiService,
      {} as TeamsUserMatcherService,
      {} as TeamsShareService,
    );
    const user = {
      id: 'user_1',
      organizationId: 'org_1',
    } as RequestUser;

    controller.getInstallUrl(user, 'web');

    expect(oauthService.getInstallUrl).toHaveBeenCalledWith('org_1', {
      userId: 'user_1',
      returnTo: 'web',
    });
  });

  it('passes returnTo=mobile into signed state creation', () => {
    const oauthService = {
      isConfigured: jest.fn(() => true),
      getInstallUrl: jest.fn(() => 'https://login.microsoftonline.com/authorize'),
    } as unknown as TeamsOAuthService;
    const controller = new TeamsController(
      oauthService,
      {} as TeamsApiService,
      {} as TeamsUserMatcherService,
      {} as TeamsShareService,
    );
    const user = {
      id: 'user_1',
      organizationId: 'org_1',
    } as RequestUser;

    controller.getInstallUrl(user, 'mobile');

    expect(oauthService.getInstallUrl).toHaveBeenCalledWith('org_1', {
      userId: 'user_1',
      returnTo: 'mobile',
    });
  });

  it('redirects Teams admin-consent errors with state before requiring a tenant', async () => {
    const oauthService = {
      isConfigured: jest.fn(() => true),
      getInstallUrl: jest.fn(),
      handleCallback: jest.fn(),
      resolveCallbackRedirect: jest.fn(
        () =>
          'collabute-mobile://integrations/oauth-complete?provider=teams&status=error&error=consent_denied',
      ),
    } as unknown as jest.Mocked<TeamsOAuthService>;
    const controller = new TeamsController(
      oauthService,
      {} as TeamsApiService,
      {} as TeamsUserMatcherService,
      {} as TeamsShareService,
    );
    const res = { redirect: jest.fn() };

    await controller.handleCallback(
      { error: 'access_denied', error_description: 'user declined', state: 'mobile-state' },
      res as never,
    );

    expect(oauthService.handleCallback).not.toHaveBeenCalled();
    expect(oauthService.resolveCallbackRedirect).toHaveBeenCalledWith(
      'error',
      'user declined',
      'mobile-state',
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'collabute-mobile://integrations/oauth-complete?provider=teams&status=error&error=consent_denied',
    );
  });
});
