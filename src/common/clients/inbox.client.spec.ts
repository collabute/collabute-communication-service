import { InboxClient } from './inbox.client';

describe('InboxClient', () => {
  const configMock = {
    get: jest.fn((key: string) => {
      if (key === 'API_GATEWAY_URL') return 'https://gateway.collabute.internal';
      if (key === 'INTERNAL_SERVICE_KEY') return 'test-internal-key';
      return undefined;
    }),
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('POSTs to the gateway internal inbox endpoint with the internal key header', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });
    global.fetch = fetchMock as never;

    const client = new InboxClient(configMock as never);
    await client.createIntegrationNotification({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'INTEGRATION_CONNECTED',
      title: 'Slack connected',
      description: 'Your Slack workspace is now connected to Collabute.',
      metadata: { integration: 'slack' },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.collabute.internal/api/inbox/internal/create',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'x-internal-key': 'test-internal-key',
          'Content-Type': 'application/json',
        }),
      }),
    );
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body).toEqual(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        category: 'INTEGRATIONS',
        title: 'Slack connected',
        metadata: { integration: 'slack' },
      }),
    );
  });

  it('never throws when the gateway request fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network down')) as never;

    const client = new InboxClient(configMock as never);

    await expect(
      client.createIntegrationNotification({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        title: 'Slack disconnected',
        description: 'desc',
        metadata: { integration: 'slack' },
      }),
    ).resolves.toBeUndefined();
  });

  it('never throws when the gateway responds with a non-ok status', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('internal error'),
    }) as never;

    const client = new InboxClient(configMock as never);

    await expect(
      client.createIntegrationNotification({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        title: 'Slack disconnected',
        description: 'desc',
        metadata: { integration: 'slack' },
      }),
    ).resolves.toBeUndefined();
  });
});
