import type { InboxClient } from './clients/inbox.client';
import { IntegrationNotificationService } from './integration-notification';

describe('IntegrationNotificationService', () => {
  function build(): { service: IntegrationNotificationService; inboxMock: InboxClient } {
    const inboxMock = {
      createIntegrationNotification: jest.fn().mockResolvedValue(undefined),
    } as unknown as InboxClient;
    const service = new IntegrationNotificationService(inboxMock);
    return { service, inboxMock };
  }

  describe('notifyConnected', () => {
    it('sends a Slack-labeled connected notification', () => {
      const { service, inboxMock } = build();

      service.notifyConnected('user_1', 'slack', {
        organizationId: 'org_1',
        description: 'Your Slack workspace "Acme" is now connected to Collabute.',
      });

      expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        title: 'Slack connected',
        description: 'Your Slack workspace "Acme" is now connected to Collabute.',
        metadata: { integration: 'slack' },
      });
    });

    it('sends a Microsoft Teams-labeled connected notification', () => {
      const { service, inboxMock } = build();

      service.notifyConnected('user_1', 'teams', {
        organizationId: 'org_1',
        description: 'Your Microsoft Teams tenant "Acme" is now connected to Collabute.',
      });

      expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Microsoft Teams connected',
          metadata: { integration: 'teams' },
        }),
      );
    });

    it('skips the notification when there is no installing user', () => {
      const { service, inboxMock } = build();

      service.notifyConnected(undefined, 'slack', {
        organizationId: 'org_1',
        description: 'irrelevant',
      });

      expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
    });
  });

  describe('notifyDisconnected', () => {
    it('sends a disconnected notification when the installer id is known', () => {
      const { service, inboxMock } = build();

      service.notifyDisconnected('user_1', 'slack', {
        organizationId: 'org_1',
        description: 'Your Slack workspace was disconnected from Collabute.',
      });

      expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        title: 'Slack disconnected',
        description: 'Your Slack workspace was disconnected from Collabute.',
        metadata: { integration: 'slack' },
      });
    });

    it('skips the notification when there is no installer on file', () => {
      const { service, inboxMock } = build();

      service.notifyDisconnected(null, 'teams', {
        organizationId: 'org_1',
        description: 'irrelevant',
      });

      expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
    });

    it('skips the notification when the stored id is a legacy Slack user id', () => {
      const { service, inboxMock } = build();

      service.notifyDisconnected('U0123ABCDE', 'slack', {
        organizationId: 'org_1',
        description: 'irrelevant',
      });

      expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
    });

    it('does not apply the legacy-Slack-id guard to Teams', () => {
      const { service, inboxMock } = build();

      // Shape happens to match the Slack-id pattern, but Teams installer ids
      // are never Slack ids, so the guard is Slack-only.
      service.notifyDisconnected('U0123ABCDE', 'teams', {
        organizationId: 'org_1',
        description: 'irrelevant',
      });

      expect(inboxMock.createIntegrationNotification).toHaveBeenCalled();
    });
  });
});
