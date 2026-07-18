import { TeamsEventsService } from './teams-events.service';

describe('TeamsEventsService', () => {
  // `select` is invoked twice on the bot-removed path: (1) the tenant lookup
  // in `handleActivity`, then (2) the "any channels still installed?" check
  // added for scoped bot-removal handling. Sequence the results so each call
  // gets the right shape; `update` always resolves to undefined.
  function buildDrizzleMock(selectResults: unknown[][]): {
    db: { select: jest.Mock; update: jest.Mock };
  } {
    const queue = [...selectResults];
    return {
      db: {
        select: jest.fn(() => {
          const result = queue.shift() ?? [];
          return {
            from: jest.fn(() => ({
              where: jest.fn(() => ({
                limit: jest.fn().mockResolvedValue(result),
              })),
            })),
          };
        }),
        update: jest.fn(() => ({
          set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
        })),
      },
    };
  }

  it('fires a disconnected notification when the bot is removed from a team and no other teams remain installed', async () => {
    const drizzleMock = buildDrizzleMock([
      [
        {
          id: 'tenant_row_1',
          organizationId: 'org_1',
          installerUserId: 'user_1',
          serviceUrl: 'https://smba.example.com',
        },
      ],
      [], // no remaining app-installed channels anywhere in the tenant
    ]);
    const teamsApiMock = { listChannels: jest.fn() };
    const monitorMock = {};
    const filterMock = {};
    const bufferMock = {};
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      monitorMock as never,
      filterMock as never,
      bufferMock as never,
      integrationNotificationsMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersRemoved: [{ id: 'bot_123' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    expect(drizzleMock.db.update).toHaveBeenCalled();
    expect(integrationNotificationsMock.notifyDisconnected).toHaveBeenCalledWith(
      'user_1',
      'teams',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('skips the disconnected notification when other teams in the tenant remain installed', async () => {
    const drizzleMock = buildDrizzleMock([
      [
        {
          id: 'tenant_row_1',
          organizationId: 'org_1',
          installerUserId: 'user_1',
          serviceUrl: 'https://smba.example.com',
        },
      ],
      [{ id: 'channel_row_1' }], // another team's channel is still app-installed
    ]);
    const teamsApiMock = { listChannels: jest.fn() };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      {} as never,
      {} as never,
      {} as never,
      integrationNotificationsMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersRemoved: [{ id: 'bot_123' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    // The removed team's channels are still marked not-installed even though
    // the tenant-wide notification is suppressed.
    expect(drizzleMock.db.update).toHaveBeenCalled();
    expect(integrationNotificationsMock.notifyDisconnected).not.toHaveBeenCalled();
  });

  it('delegates a disconnected notification with no installer when the tenant has none on file', async () => {
    const drizzleMock = buildDrizzleMock([
      [
        {
          id: 'tenant_row_1',
          organizationId: 'org_1',
          installerUserId: null,
          serviceUrl: 'https://smba.example.com',
        },
      ],
      [],
    ]);
    const teamsApiMock = { listChannels: jest.fn() };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      {} as never,
      {} as never,
      {} as never,
      integrationNotificationsMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersRemoved: [{ id: 'bot_123' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    expect(integrationNotificationsMock.notifyDisconnected).toHaveBeenCalledWith(
      null,
      'teams',
      expect.objectContaining({ organizationId: 'org_1' }),
    );
  });

  it('does not fire a notification when a member other than the bot is removed', async () => {
    const drizzleMock = buildDrizzleMock([
      [
        {
          id: 'tenant_row_1',
          organizationId: 'org_1',
          installerUserId: 'user_1',
          serviceUrl: 'https://smba.example.com',
        },
      ],
    ]);
    const teamsApiMock = { listChannels: jest.fn() };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      {} as never,
      {} as never,
      {} as never,
      integrationNotificationsMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersRemoved: [{ id: 'some_other_user' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    expect(drizzleMock.db.update).not.toHaveBeenCalled();
    expect(integrationNotificationsMock.notifyDisconnected).not.toHaveBeenCalled();
  });

  it('does not fire a notification for bot-added activity', async () => {
    const drizzleMock = buildDrizzleMock([
      [
        {
          id: 'tenant_row_1',
          organizationId: 'org_1',
          installerUserId: 'user_1',
          serviceUrl: 'https://smba.example.com',
        },
      ],
    ]);
    const teamsApiMock = { listChannels: jest.fn().mockResolvedValue([]) };
    const integrationNotificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      {} as never,
      {} as never,
      {} as never,
      integrationNotificationsMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersAdded: [{ id: 'bot_123' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    expect(integrationNotificationsMock.notifyDisconnected).not.toHaveBeenCalled();
  });
});
