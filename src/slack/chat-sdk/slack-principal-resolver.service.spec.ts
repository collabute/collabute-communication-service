jest.mock('../../database', () => ({
  DrizzleService: class {},
  members: { organizationId: 'organizationId', userId: 'userId' },
  slackIdentities: {
    id: 'id',
    slackEmail: 'slackEmail',
    slackUserId: 'slackUserId',
    slackUsername: 'slackUsername',
    userId: 'userId',
    workspaceId: 'workspaceId',
  },
  slackWorkspaces: {
    id: 'id',
    organizationId: 'organizationId',
    teamId: 'teamId',
    teamName: 'teamName',
  },
  users: {
    email: 'email',
    id: 'id',
    name: 'name',
  },
}));

import { SlackPrincipalResolverService } from './slack-principal-resolver.service';

describe('SlackPrincipalResolverService', () => {
  const createSelectChain = (results: unknown[][]) => {
    const limit = jest
      .fn()
      .mockImplementation(() => Promise.resolve(results.shift() ?? []));
    const chain: {
      innerJoin: jest.Mock;
      limit: jest.Mock;
      where: jest.Mock;
    } = {
      innerJoin: jest.fn(() => chain),
      limit,
      where: jest.fn(() => chain),
    };
    const from = jest.fn(() => chain);
    const select = jest.fn(() => ({ from }));

    return { limit, select };
  };

  it('returns an existing Slack identity match without calling Slack', async () => {
    const { select } = createSelectChain([
      [
        {
          organizationId: 'org-1',
          teamId: 'T123',
          teamName: 'Collabute',
          workspaceId: 'workspace-1',
        },
      ],
      [
        {
          email: 'alex@example.com',
          platformUserId: 'user-1',
          slackEmail: 'alex@example.com',
          slackUsername: 'alex',
          userName: 'Alex',
        },
      ],
    ]);
    const drizzle = {
      db: {
        insert: jest.fn(),
        select,
        update: jest.fn(),
      },
    };
    const slackApi = {
      getUserInfo: jest.fn(),
    };

    const service = new SlackPrincipalResolverService(
      drizzle as never,
      slackApi as never,
    );
    const result = await service.resolvePrincipal('T123', 'U123');

    expect(result).toEqual({
      ok: true,
      principal: {
        email: 'alex@example.com',
        organizationId: 'org-1',
        platformUserId: 'user-1',
        slackDisplayName: 'Alex',
        slackUserId: 'U123',
        slackUsername: 'alex',
        teamId: 'T123',
        teamName: 'Collabute',
        workspaceId: 'workspace-1',
      },
    });
    expect(slackApi.getUserInfo).not.toHaveBeenCalled();
  });

  it('falls back to Slack email lookup and upserts a new identity', async () => {
    const { select } = createSelectChain([
      [
        {
          organizationId: 'org-1',
          teamId: 'T123',
          teamName: 'Collabute',
          workspaceId: 'workspace-1',
        },
      ],
      [],
      [
        {
          email: 'alex@example.com',
          name: 'Alex',
          platformUserId: 'user-1',
        },
      ],
      [],
    ]);

    const insertValues = jest.fn().mockResolvedValue(undefined);
    const drizzle = {
      db: {
        insert: jest.fn(() => ({ values: insertValues })),
        select,
        update: jest.fn(),
      },
    };
    const slackApi = {
      getUserInfo: jest.fn().mockResolvedValue({
        email: 'alex@example.com',
        name: 'alex',
        realName: 'Alex',
      }),
    };

    const service = new SlackPrincipalResolverService(
      drizzle as never,
      slackApi as never,
    );
    const result = await service.resolvePrincipal('T123', 'U123');

    expect(result).toEqual({
      ok: true,
      principal: {
        email: 'alex@example.com',
        organizationId: 'org-1',
        platformUserId: 'user-1',
        slackDisplayName: 'Alex',
        slackUserId: 'U123',
        slackUsername: 'alex',
        teamId: 'T123',
        teamName: 'Collabute',
        workspaceId: 'workspace-1',
      },
    });
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        slackEmail: 'alex@example.com',
        slackUserId: 'U123',
        slackUsername: 'alex',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      }),
    );
  });

  it('fails closed when no matching Collabute member can be found', async () => {
    const { select } = createSelectChain([
      [
        {
          organizationId: 'org-1',
          teamId: 'T123',
          teamName: 'Collabute',
          workspaceId: 'workspace-1',
        },
      ],
      [],
      [],
    ]);
    const drizzle = {
      db: {
        insert: jest.fn(),
        select,
        update: jest.fn(),
      },
    };
    const slackApi = {
      getUserInfo: jest.fn().mockResolvedValue({
        email: 'alex@example.com',
        name: 'alex',
        realName: 'Alex',
      }),
    };

    const service = new SlackPrincipalResolverService(
      drizzle as never,
      slackApi as never,
    );
    const result = await service.resolvePrincipal('T123', 'U123');

    expect(result).toEqual({
      message:
        "I couldn't find a matching Collabute member for your Slack account in this organization. Ask an admin to sync Slack users or make sure the emails match.",
      ok: false,
      reason: 'user_not_linked',
      workspace: {
        organizationId: 'org-1',
        teamId: 'T123',
        teamName: 'Collabute',
        workspaceId: 'workspace-1',
      },
    });
  });
});
