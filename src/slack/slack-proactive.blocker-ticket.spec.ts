jest.mock('../database', () => ({
  DrizzleService: class {},
  meetings: {},
  slackIdentities: {},
  slackMessageThreads: {},
  slackProactiveFollowups: {},
  slackProactiveMarkers: {},
  slackSuggestions: {
    id: 'id',
    message: 'message',
  },
  slackWorkspaces: {},
  tasks: {},
  users: {},
}));

jest.mock('../inngest/inngest.client', () => ({
  inngest: {
    send: jest.fn().mockResolvedValue(undefined),
  },
}));

import { inngest } from '../inngest/inngest.client';
import { SlackProactiveService } from './slack-proactive.service';

describe('SlackProactiveService createBlockerTicketSuggestion', () => {
  it('includes the ticket URL and key in the drafted Slack message', async () => {
    const returning = jest.fn().mockResolvedValue([
      {
        id: 'suggestion_1',
        message:
          '*Blocker escalated — ticket created*\nFrom *Sprint planning*. Logged *API dependency blocked* as <https://linear.app/acme/issue/PROJ-123|PROJ-123>.\nCan someone own the next step on *Unblock vendor API integration*?',
      },
    ]);
    const values = jest.fn().mockReturnValue({ returning });
    const insert = jest.fn().mockReturnValue({ values });
    const limit = jest.fn().mockResolvedValue([]);
    const where = jest.fn().mockReturnValue({ limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });

    const drizzle = {
      db: {
        insert,
        select,
      },
    };
    const slackApi = {
      listChannels: jest.fn().mockResolvedValue([
        { id: 'C123', name: 'engineering', isMember: true },
      ]),
      getChannelInfo: jest.fn().mockResolvedValue({
        id: 'C123',
        name: 'engineering',
        isMember: true,
      }),
    };

    const service = new SlackProactiveService(
      drizzle as never,
      {} as never,
      {} as never,
      slackApi as never,
    );

    const result = await service.createBlockerTicketSuggestion({
      organizationId: 'org_1',
      userId: 'user_1',
      sessionId: 'session_1',
      ticketKey: 'PROJ-123',
      ticketUrl: 'https://linear.app/acme/issue/PROJ-123',
      ticketTitle: 'Unblock vendor API integration',
      blockerTitle: 'API dependency blocked',
      meetingTitle: 'Sprint planning',
    });

    expect(result).toEqual(
      expect.objectContaining({
        slackSuggestionId: 'suggestion_1',
        recipientName: 'engineering',
        recipientType: 'channel',
      }),
    );
    expect(result?.message).toContain('https://linear.app/acme/issue/PROJ-123');
    expect(result?.message).toContain('PROJ-123');
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        contextType: 'blocker',
        contextId: 'session_1',
        status: 'pending',
        metadata: expect.objectContaining({
          ticketUrl: 'https://linear.app/acme/issue/PROJ-123',
          ticketKey: 'PROJ-123',
        }),
      }),
    );
    expect(inngest.send).toHaveBeenCalled();
  });
});
