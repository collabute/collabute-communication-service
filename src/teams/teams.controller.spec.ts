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
});
