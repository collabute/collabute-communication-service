import { buildSlackTokensRevokedNotification } from './slack-tokens-revoked-notification';

describe('buildSlackTokensRevokedNotification', () => {
  it('builds a notification when bot tokens were revoked and an installer is known', () => {
    const result = buildSlackTokensRevokedNotification({
      organizationId: 'org_1',
      installerUserId: 'user_1',
      hasBotTokenRevocation: true,
    });

    expect(result).toEqual(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        metadata: { integration: 'slack' },
      }),
    );
  });

  it('returns null when no bot tokens were revoked', () => {
    const result = buildSlackTokensRevokedNotification({
      organizationId: 'org_1',
      installerUserId: 'user_1',
      hasBotTokenRevocation: false,
    });

    expect(result).toBeNull();
  });

  it('returns null when there is no known installer', () => {
    const result = buildSlackTokensRevokedNotification({
      organizationId: 'org_1',
      installerUserId: null,
      hasBotTokenRevocation: true,
    });

    expect(result).toBeNull();
  });

  it('returns null when the stored installerUserId is a legacy Slack user id', () => {
    const result = buildSlackTokensRevokedNotification({
      organizationId: 'org_1',
      installerUserId: 'U0123ABCDE',
      hasBotTokenRevocation: true,
    });

    expect(result).toBeNull();
  });
});
