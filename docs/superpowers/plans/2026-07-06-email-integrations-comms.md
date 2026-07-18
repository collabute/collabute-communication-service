# Email Integrations (Communication Service) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send Collabute-branded emails when an org connects or disconnects Slack or Microsoft Teams, including proactive detection of Slack token revocation and Teams bot removal (not just manual disconnects).

**Architecture:** This service currently has zero path to gateway's inbox/email system — no existing HTTP client, nothing. This plan adds one new `InboxClient` that POSTs to gateway's existing internal endpoint (`POST /api/inbox/internal/create` on `collabute-gateway`, which runs `InboxService.create()` — the same preference-gated pipeline this whole project has used since Phase 1). Slack and Teams are org-wide integrations (unlike gateway's per-user Google/Microsoft/Notion), so the notification recipient is whichever Collabute user originally installed the integration (`installerUserId`, already stored on both `slackWorkspaces` and `teamsTenants`) — if that column is null (very old installs, or admin-consent flows that never captured it), the notification is skipped with a warning log rather than guessing a recipient.

**Tech Stack:** NestJS, Drizzle ORM (shared Postgres with gateway), Inngest (existing `slack-event.functions.ts` webhook handlers, extended — no new Inngest functions), Jest.

## Global Constraints

- Every call to the new `InboxClient` must be fire-and-forget from the caller's perspective and must never throw into the Slack/Teams OAuth or webhook control flow — an email/notification failure must never block a legitimate connect/disconnect operation or webhook processing.
- Use `API_GATEWAY_URL` (already declared in `src/config/config.types.ts:70`, `EnvSchema.API_GATEWAY_URL: optionalUrlString`) to reach gateway — do NOT use `GATEWAY_URL` (used by `src/common/clients/gateway-memory.client.ts`, but that variable is not declared in this repo's `EnvSchema` at all; a prior phase in this project hit exactly this gap in a different service and had to fix it after the fact — this plan avoids repeating that mistake by using the correctly-declared variable from the start).
- Authenticate to gateway's internal endpoint with the `x-internal-key` header, matching `gateway-memory.client.ts:99` and gateway's own `inbox.controller.ts` (`@Headers('x-internal-key')`), using `INTERNAL_SERVICE_KEY` from this repo's config (already declared, `EnvSchema.INTERNAL_SERVICE_KEY`).
- No new Postgres tables or migrations in this repo for this plan — comm-service already has everything it needs (`installerUserId` on both `slackWorkspaces` and `teamsTenants`).
- If `installerUserId` is null at a notification call site, log a warning and skip sending — do not add a fallback org-owner lookup this phase (that would require pulling gateway's `member`/`user` tables into this repo's Drizzle schema, which is meaningfully more scope than this phase needs; the overwhelming majority of real workspaces/tenants have a real installer on file).
- Test files must be `*.spec.ts`.

---

### Task 1: Add InboxClient

**Files:**
- Create: `src/common/clients/inbox.client.ts`
- Create: `src/common/clients/inbox.client.spec.ts`

**Interfaces:**
- Consumes: `ConfigService` (`@nestjs/config`), `API_GATEWAY_URL` + `INTERNAL_SERVICE_KEY` env vars.
- Produces: `InboxClient.createIntegrationNotification(input: IntegrationNotificationInput): Promise<void>` where:
  ```ts
  interface IntegrationNotificationInput {
    userId: string;
    organizationId: string;
    type: 'INTEGRATION_CONNECTED' | 'INTEGRATION_DISCONNECTED';
    title: string;
    description: string;
    metadata: { integration: 'slack' | 'teams' };
  }
  ```
  This method never rejects — Tasks 2-5 call it directly without wrapping in their own try/catch. `INTEGRATION_CONNECTED`/`INTEGRATION_DISCONNECTED` and the `INTEGRATIONS` category referenced here are added to gateway's `UserNotificationType`/`NOTIFICATION_CATEGORIES` enums by the sibling gateway-side plan (`collabute-gateway/docs/superpowers/plans/2026-07-06-email-integrations-gateway.md`, Task 1) — if that hasn't merged yet when this task runs, gateway's `createNotificationSchema` Zod validator (`src/product/inbox/inbox.types.ts:49-74` in the gateway repo) will reject the request with the new type names until it has. This is expected and not a bug in this repo's code; note it in your task report rather than treating it as a blocker.

- [ ] **Step 1: Write the failing test**

Create `src/common/clients/inbox.client.spec.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/common/clients/inbox.client.spec.ts`
Expected: FAIL with "Cannot find module './inbox.client'"

- [ ] **Step 3: Write the implementation**

Create `src/common/clients/inbox.client.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type IntegrationNotificationType = 'INTEGRATION_CONNECTED' | 'INTEGRATION_DISCONNECTED';
export type IntegrationSource = 'slack' | 'teams';

export interface IntegrationNotificationInput {
  userId: string;
  organizationId: string;
  type: IntegrationNotificationType;
  title: string;
  description: string;
  metadata: { integration: IntegrationSource };
}

const TIMEOUT_MS = 5000;

/**
 * Client for gateway's internal inbox/notification-create endpoint.
 * Graceful fallback: logs and returns on any failure, never throws — a
 * notification failure must never block Slack/Teams OAuth or webhook flows.
 */
@Injectable()
export class InboxClient {
  private readonly logger = new Logger(InboxClient.name);
  private readonly gatewayUrl: string;
  private readonly internalKey: string;

  constructor(private readonly config: ConfigService) {
    this.gatewayUrl = this.config.get<string>('API_GATEWAY_URL') ?? 'http://localhost:8080';
    this.internalKey = this.config.get<string>('INTERNAL_SERVICE_KEY') ?? '';
  }

  async createIntegrationNotification(input: IntegrationNotificationInput): Promise<void> {
    const url = `${this.gatewayUrl}/api/inbox/internal/create`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-key': this.internalKey,
        },
        body: JSON.stringify({
          userId: input.userId,
          organizationId: input.organizationId,
          type: input.type,
          category: 'INTEGRATIONS',
          title: input.title,
          description: input.description,
          metadata: input.metadata,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorBody = await response.text().catch(() => 'Unknown error');
        this.logger.warn(`Gateway inbox create failed: ${response.status} - ${errorBody}`);
      }
    } catch (error) {
      this.logger.warn(
        `Failed to send ${input.type} notification for user ${input.userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- src/common/clients/inbox.client.spec.ts`
Expected: PASS (3/3)

- [ ] **Step 5: Export it from the common barrel and check module registration**

Check `src/common/index.ts` (or equivalent barrel file) for how `GatewayMemoryClient`/`TokenEncryptionService` are exported and add `InboxClient` alongside them the same way. Check whichever module currently provides `GatewayMemoryClient` (likely a `CommonModule` or similar) and add `InboxClient` to that same module's `providers`/`exports` arrays, following the exact existing pattern for `GatewayMemoryClient` in that module file.

- [ ] **Step 6: Commit**

```bash
git add src/common/clients/inbox.client.ts src/common/clients/inbox.client.spec.ts src/common/index.ts
git commit -m "feat(common): add InboxClient for gateway notification/email dispatch"
```

(Adjust the `git add` paths in this and every later commit step in this plan to match whatever module-registration file you actually edited in Step 5, if its path differs from `src/common/index.ts`.)

---

### Task 2: Wire Slack connect/disconnect notifications

**Files:**
- Modify: `src/slack/slack-oauth.service.ts:47-69` (constructor), `:122-204` (`handleCallback`), `:241-274` (`disconnect`)
- Modify: `src/slack/slack.module.ts` (or wherever `SlackOAuthService` is provided — check first)
- Test: `src/slack/slack-oauth.service.spec.ts`

**Interfaces:**
- Consumes: `InboxClient.createIntegrationNotification()` (Task 1).
- Recipient resolution: `handleCallback` already returns `parsedState: SlackOAuthState` containing `userId?: string` (the installer, threaded through from `SlackController.getInstallUrl()`'s `{ userId: user.id }` at `slack.controller.ts:106`) — use that directly, no new query needed. `disconnect(organizationId)` has no userId parameter at all; its existing `select` (`slack-oauth.service.ts:242-246`) already fetches the full `workspace` row before the cascade of deletes — extend that select to also grab `installerUserId` and use it as the recipient.

- [ ] **Step 1: Write the failing tests**

Open `src/slack/slack-oauth.service.spec.ts` first and read its existing constructor mock shape (it currently takes `configService`, `drizzle`, `tokenEncryption`, `redis`). Add:

```ts
  it('fires a connected notification with the installing user as recipient', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ id: 'org_1', name: 'Acme' }]) })) })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new SlackOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      tokenEncryptionMock as never,
      redisMock as never,
      inboxMock as never,
    );

    const state = service['createOAuthState']('org_1', { userId: 'user_1' });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          access_token: 'xoxb-token',
          team: { id: 'T123', name: 'Acme' },
          bot_user_id: 'B123',
          authed_user: { id: 'U123' },
          scope: 'channels:read,chat:write',
        }),
    }) as never;

    await service.handleCallback('code_123', state);

    expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        metadata: { integration: 'slack' },
      }),
    );
  });

  it('skips the connected notification when no installing user is on the state', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ id: 'org_1', name: 'Acme' }]) })) })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new SlackOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      tokenEncryptionMock as never,
      redisMock as never,
      inboxMock as never,
    );

    const state = service['createOAuthState']('org_1', {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          access_token: 'xoxb-token',
          team: { id: 'T123', name: 'Acme' },
          bot_user_id: 'B123',
          authed_user: { id: 'U123' },
          scope: 'channels:read,chat:write',
        }),
    }) as never;

    await service.handleCallback('code_123', state);

    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification using the workspace installerUserId', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([{ id: 'ws_1', installerUserId: 'user_1' }]),
            })),
          })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new SlackOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      tokenEncryptionMock as never,
      redisMock as never,
      inboxMock as never,
    );

    await service.disconnect('org_1');

    expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        metadata: { integration: 'slack' },
      }),
    );
  });

  it('skips the disconnected notification when the workspace has no installerUserId', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([{ id: 'ws_1', installerUserId: null }]),
            })),
          })),
        })),
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new SlackOAuthService(
      configServiceMock as never,
      drizzleMock as never,
      tokenEncryptionMock as never,
      redisMock as never,
      inboxMock as never,
    );

    await service.disconnect('org_1');

    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
  });
```

Rename `configServiceMock`/`tokenEncryptionMock`/`redisMock` to match whatever this spec file's existing top-level mock variables are actually named (read the file first — these tests must reuse the file's real fixtures, not invent parallel ones). The two new tests that call `service.disconnect('org_1')` construct a `drizzleMock` whose `select` only returns `{ id, installerUserId }` — check the real `disconnect()` method's existing select (`slack-oauth.service.ts:242-246`, currently `select()` with no column list, i.e. selects the whole row) and either keep your mock consistent with a full-row shape or narrow the real method's select in Step 3 to just the columns it needs (`id`, `installerUserId`) — narrowing is preferable per this project's established "select only fields actually used" convention (flagged in every prior phase's reviews).

Also update every pre-existing `new SlackOAuthService(...)` call site in this spec file to add a 5th constructor argument (a fresh `{ createIntegrationNotification: jest.fn() }` mock).

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `pnpm test -- src/slack/slack-oauth.service.spec.ts`
Expected: FAIL (4 new tests fail; existing tests still pass once you've updated their constructor call sites to type-check — they may fail to compile until you've added the 5th arg everywhere, which is expected at this point)

- [ ] **Step 3: Wire the service**

Add the import to `slack-oauth.service.ts`:

```ts
import { InboxClient } from '../common/clients/inbox.client';
```

(Match the actual relative import path/barrel this repo uses for `InboxClient` — check how `TokenEncryptionService` is imported at the top of this same file, `import { TokenEncryptionService } from '../common';`, and follow that exact convention if `InboxClient` is exported from the same barrel per Task 1 Step 5.)

Change the constructor:

```ts
  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly redis: RedisService,
    private readonly inbox: InboxClient,
  ) {
```

In `handleCallback`, after the workspace insert/update block and before the trailing log line, change:

```ts
    this.logger.log(`Slack workspace ${data.team.name} connected to org ${organizationId}`);
    return parsedState;
  }
```

to:

```ts
    this.logger.log(`Slack workspace ${data.team.name} connected to org ${organizationId}`);

    if (parsedState.userId) {
      void this.inbox.createIntegrationNotification({
        userId: parsedState.userId,
        organizationId,
        type: 'INTEGRATION_CONNECTED',
        title: 'Slack connected',
        description: `Your Slack workspace "${data.team.name}" is now connected to Collabute.`,
        metadata: { integration: 'slack' },
      });
    } else {
      this.logger.warn(
        `Skipped Slack connected notification for org ${organizationId}: no installing user on OAuth state`,
      );
    }

    return parsedState;
  }
```

In `disconnect`, change the initial select from:

```ts
  async disconnect(organizationId: string): Promise<void> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('No Slack workspace connected');
    }
```

to:

```ts
  async disconnect(organizationId: string): Promise<void> {
    const [workspace] = await this.drizzle.db
      .select({ id: slackWorkspaces.id, installerUserId: slackWorkspaces.installerUserId })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('No Slack workspace connected');
    }
```

(This narrows the select per the note in Step 1 — verify nothing later in `disconnect()` reads any other column off `workspace` besides `workspace.id`, which is all it currently uses across the cascade deletes; if it does use another column, keep that column in the select list too instead of dropping it.)

Then change the end of `disconnect`, from:

```ts
    await this.drizzle.db.delete(slackWorkspaces).where(eq(slackWorkspaces.id, workspace.id));

    this.logger.log(`Slack workspace disconnected from org ${organizationId}`);
  }
```

to:

```ts
    await this.drizzle.db.delete(slackWorkspaces).where(eq(slackWorkspaces.id, workspace.id));

    if (workspace.installerUserId) {
      void this.inbox.createIntegrationNotification({
        userId: workspace.installerUserId,
        organizationId,
        type: 'INTEGRATION_DISCONNECTED',
        title: 'Slack disconnected',
        description: 'Your Slack workspace was disconnected from Collabute. Reconnect it in Settings to keep using it.',
        metadata: { integration: 'slack' },
      });
    } else {
      this.logger.warn(
        `Skipped Slack disconnected notification for org ${organizationId}: workspace has no installerUserId`,
      );
    }

    this.logger.log(`Slack workspace disconnected from org ${organizationId}`);
  }
```

Find wherever `SlackOAuthService` is registered as a provider (its module file — check `src/slack/slack.module.ts` or equivalent) and ensure whatever module exports `InboxClient` (from Task 1 Step 5) is imported there.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/slack/slack-oauth.service.spec.ts`
Expected: PASS

- [ ] **Step 5: Verify build**

Run: `pnpm build`
Expected: succeeds

- [ ] **Step 6: Commit**

```bash
git add src/slack/
git commit -m "feat(slack): send connected/disconnected notifications on OAuth callback and manual disconnect"
```

---

### Task 3: Wire Slack tokens_revoked webhook notification

**Files:**
- Modify: `src/inngest/functions/slack-event.functions.ts:644-688` (`handleSlackTokensRevoked`)
- Test: check for an existing spec file covering `slack-event.functions.ts` first (search `src/inngest/functions/*.spec.ts`); if one exists, add to it following its existing test style for this file; if none exists, this task does not need to create a full Inngest-function-harness test file from scratch — instead extract the notification-decision logic into a small pure function that IS unit-tested (Step 1 below), keeping the Inngest handler itself as thin orchestration consistent with how `handleSlackAppUninstalled` in the same file is not itself unit tested.

**Interfaces:**
- Consumes: `InboxClient.createIntegrationNotification()` (Task 1).
- Produces: nothing new consumed by later tasks — this is a leaf wiring task.

**Why only `tokens_revoked`, not also `handleSlackAppUninstalled`:** both events can fire for the same underlying uninstall action, and `InboxService.create()` has no dedupe against semantically-identical notifications (each call inserts a new row with its own id-derived dedupe key inside gateway's email pipeline, not a content-based one) — wiring both risks sending two separate "Slack disconnected" emails for one event. Slack's own documentation states these two events are fired together on a full app uninstall, so `tokens_revoked` alone is expected to cover the common case; `app_uninstalled`-without-`tokens_revoked` (if Slack ever produces that combination) would silently not notify, which is an accepted, deliberate simplification for this phase, not a bug to fix speculatively.

- [ ] **Step 1: Write the failing test for the extracted decision function**

Create `src/inngest/functions/slack-tokens-revoked-notification.ts`:

```ts
export interface SlackTokensRevokedNotificationInput {
  organizationId: string;
  installerUserId: string | null;
  hasBotTokenRevocation: boolean;
}

export interface SlackDisconnectedNotification {
  userId: string;
  organizationId: string;
  type: 'INTEGRATION_DISCONNECTED';
  title: string;
  description: string;
  metadata: { integration: 'slack' };
}

/**
 * Pure decision function: should a tokens_revoked event produce a
 * disconnected-notification payload, and for whom? Extracted so this logic
 * is unit-testable without an Inngest function-execution harness (this repo
 * has none for `slack-event.functions.ts`).
 */
export function buildSlackTokensRevokedNotification(
  input: SlackTokensRevokedNotificationInput,
): SlackDisconnectedNotification | null {
  if (!input.hasBotTokenRevocation) return null;
  if (!input.installerUserId) return null;

  return {
    userId: input.installerUserId,
    organizationId: input.organizationId,
    type: 'INTEGRATION_DISCONNECTED',
    title: 'Slack disconnected',
    description:
      'Your Slack workspace was disconnected from Collabute (Slack reported the connection was revoked). Reconnect it in Settings to keep using it.',
    metadata: { integration: 'slack' },
  };
}
```

Create `src/inngest/functions/slack-tokens-revoked-notification.spec.ts`:

```ts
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
});
```

Wait — this test-then-implement ordering is inverted from strict TDD since the implementation above is trivial and was written inline with the test for clarity in this plan document. Follow the plan's usual order when executing: write the spec file first, run it (it will fail on the missing module), then create `slack-tokens-revoked-notification.ts` with the code shown above, then re-run.

- [ ] **Step 2: Run test to verify it fails, then passes**

Run: `pnpm test -- src/inngest/functions/slack-tokens-revoked-notification.spec.ts`
Expected: FAIL first (module doesn't exist), then create the implementation file shown in Step 1 and re-run — Expected: PASS (3/3)

- [ ] **Step 3: Wire the extracted function into the Inngest handler**

In `src/inngest/functions/slack-event.functions.ts`, add the import:

```ts
import { buildSlackTokensRevokedNotification } from './slack-tokens-revoked-notification';
```

Also add wherever this file gets its `InboxClient` instance from — check how this file currently obtains service instances (it uses `getDb()` for a raw Drizzle handle rather than NestJS DI, since Inngest functions here are plain exported functions, not classes — confirm this by reading the top of the file). If there's no existing pattern for reaching a NestJS-provided service from this file, instantiate `InboxClient` directly with `new InboxClient({ get: (key: string) => process.env[key] } as never)` inline at the top of this file as a module-level singleton, mirroring how `getDb()` already gives this file direct, non-DI access to infrastructure. Check the file's existing imports for how `ConfigService`-shaped access (if any) is done elsewhere in the `src/inngest/functions/` directory before deciding — if a shared pattern already exists for this, use it instead of inventing a new one.

Change the `workspace` select inside `handleSlackTokensRevoked` from:

```ts
      const [workspace] = await db
        .select({
          id: slackWorkspaces.id,
          organizationId: slackWorkspaces.organizationId,
        })
        .from(slackWorkspaces)
        .where(eq(slackWorkspaces.teamId, teamId))
        .limit(1);

      if (workspace) {
        // Note: In production, you might want to:
        // 1. Add an 'isActive' flag to slackWorkspaces
        // 2. Send notification to org admins
        // 3. Queue re-auth flow
        logger.info('Workspace needs reconnection', {
          workspaceId: workspace.id,
          organizationId: workspace.organizationId,
        });
      }
```

to:

```ts
      const [workspace] = await db
        .select({
          id: slackWorkspaces.id,
          organizationId: slackWorkspaces.organizationId,
          installerUserId: slackWorkspaces.installerUserId,
        })
        .from(slackWorkspaces)
        .where(eq(slackWorkspaces.teamId, teamId))
        .limit(1);

      if (workspace) {
        logger.info('Workspace needs reconnection', {
          workspaceId: workspace.id,
          organizationId: workspace.organizationId,
        });

        const notification = buildSlackTokensRevokedNotification({
          organizationId: workspace.organizationId,
          installerUserId: workspace.installerUserId,
          hasBotTokenRevocation: true,
        });

        if (notification) {
          await inboxClient.createIntegrationNotification(notification).catch((error: unknown) => {
            logger.warn('Failed to send Slack tokens_revoked notification', {
              organizationId: workspace.organizationId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        } else {
          logger.warn('Skipped Slack disconnected notification: no installerUserId on file', {
            organizationId: workspace.organizationId,
          });
        }
      }
```

(`hasBotTokenRevocation: true` is always true at this call site since this branch is already gated by `if (tokens.bot && tokens.bot.length > 0)` above it in the surrounding function — the extracted function still takes this as an explicit parameter rather than assuming it, so its own unit tests can exercise the `false` branch without needing to fake Slack's actual event payload shape. Replace `inboxClient` in the snippet above with whatever variable name you land on in this step for the `InboxClient` instance.)

Note `InboxClient.createIntegrationNotification()` (Task 1) already never rejects on its own (it catches internally and logs) — the `.catch()` added here is an extra defensive layer specific to this call site in case the method's contract ever changes; since `InboxClient` already guarantees no rejection, this `.catch()` is technically redundant today. Keep it anyway: it costs nothing and this is the one call site in this whole plan reached from an Inngest function whose `onFailure`/retry semantics you have not otherwise verified interact safely with an unswallowed rejection here — the extra guard is cheap insurance, not evidence the contract is expected to change.

- [ ] **Step 4: Run tests to verify everything still passes**

Run: `pnpm test -- src/inngest/functions/slack-tokens-revoked-notification.spec.ts src/inngest/functions/slack-event.functions.spec.ts` (drop the second path from this command if no such spec file exists, per this task's own file-discovery note above)
Expected: PASS

- [ ] **Step 5: Verify build**

Run: `pnpm build`
Expected: succeeds

- [ ] **Step 6: Commit**

```bash
git add src/inngest/functions/slack-tokens-revoked-notification.ts src/inngest/functions/slack-tokens-revoked-notification.spec.ts src/inngest/functions/slack-event.functions.ts
git commit -m "feat(slack): send disconnected notification on tokens_revoked webhook event"
```

---

### Task 4: Wire Teams connect/disconnect notifications

**Files:**
- Modify: `src/teams/teams-oauth.service.ts:48-64` (constructor), `:80-121` (`handleCallback`), `:155-193` (`disconnect`)
- Modify: `src/teams/teams.module.ts` (or wherever `TeamsOAuthService` is provided — check first)
- Test: `src/teams/teams-oauth.service.spec.ts`

**Interfaces:**
- Consumes: `InboxClient.createIntegrationNotification()` (Task 1).
- Recipient resolution: identical shape to Task 2's Slack wiring — `handleCallback` returns `parsedState: TeamsOAuthState` with `userId?: string` (the installer, from `getInstallUrl(organizationId, { userId })`); `disconnect(organizationId)` has no userId param, but its existing `tenant` select already runs before the cascade deletes — extend it to also select `installerUserId`.

This task is structurally identical to Task 2 (Slack) — same connect/disconnect shape, same recipient-resolution strategy, same "skip and log if no installer" fallback. Read Task 2 in full before starting this one; only the specifics below differ.

- [ ] **Step 1: Write the failing tests**

Open `src/teams/teams-oauth.service.spec.ts` first and read its existing constructor mock shape (currently `configService`, `drizzle`, `redis` — no `tokenEncryption`, unlike Slack's OAuth service). Add tests mirroring Task 2's four Slack tests exactly, adapted to Teams' shapes:

```ts
  it('fires a connected notification with the installing user as recipient', async () => {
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
    jest.spyOn(service as never, 'fetchTenantName').mockResolvedValue('Acme Corp');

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
    jest.spyOn(service as never, 'fetchTenantName').mockResolvedValue('Acme Corp');

    await service.handleCallback('tenant_123', state);

    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification using the tenant installerUserId', async () => {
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
```

Rename `configServiceMock`/`redisMock` to match this spec file's real existing fixture names. Update every pre-existing `new TeamsOAuthService(...)` call site to add a 4th argument mock.

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `pnpm test -- src/teams/teams-oauth.service.spec.ts`
Expected: FAIL

- [ ] **Step 3: Wire the service**

Add the import (matching this repo's actual `InboxClient` export path from Task 1 Step 5):

```ts
import { InboxClient } from '../common/clients/inbox.client';
```

Change the constructor:

```ts
  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly redis: RedisService,
    private readonly inbox: InboxClient,
  ) {
```

In `handleCallback`, change:

```ts
    this.logger.log(`Teams tenant ${tenantId} connected to org ${organizationId}`);
    return parsedState;
  }
```

to:

```ts
    this.logger.log(`Teams tenant ${tenantId} connected to org ${organizationId}`);

    if (userId) {
      void this.inbox.createIntegrationNotification({
        userId,
        organizationId,
        type: 'INTEGRATION_CONNECTED',
        title: 'Microsoft Teams connected',
        description: `Your Microsoft Teams tenant${tenantName ? ` "${tenantName}"` : ''} is now connected to Collabute.`,
        metadata: { integration: 'teams' },
      });
    } else {
      this.logger.warn(
        `Skipped Teams connected notification for org ${organizationId}: no installing user on OAuth state`,
      );
    }

    return parsedState;
  }
```

(`userId` and `tenantName` are already in scope at this point in the existing method — confirm both names against the actual local variables in this method before finalizing; `userId` comes from the earlier `const { organizationId, userId } = parsedState;` destructure, `tenantName` from the earlier `const tenantName = await this.fetchTenantName(tenantId);` call, both already present.)

In `disconnect`, change the initial select from:

```ts
  async disconnect(organizationId: string): Promise<void> {
    const [tenant] = await this.drizzle.db
      .select()
      .from(teamsTenants)
      .where(eq(teamsTenants.organizationId, organizationId))
      .limit(1);

    if (!tenant) {
      throw new BadRequestException('No Microsoft Teams tenant connected');
    }
```

to:

```ts
  async disconnect(organizationId: string): Promise<void> {
    const [tenant] = await this.drizzle.db
      .select({ id: teamsTenants.id, installerUserId: teamsTenants.installerUserId })
      .from(teamsTenants)
      .where(eq(teamsTenants.organizationId, organizationId))
      .limit(1);

    if (!tenant) {
      throw new BadRequestException('No Microsoft Teams tenant connected');
    }
```

(Same narrowing note as Task 2 — verify nothing later in this method reads any column off `tenant` besides `tenant.id` before dropping other columns from the select; if something else is read, keep it.)

Then change the end of `disconnect`, from:

```ts
    await this.drizzle.db.delete(teamsTenants).where(eq(teamsTenants.id, tenant.id));

    this.logger.log(`Teams tenant disconnected from org ${organizationId}`);
  }
```

to:

```ts
    await this.drizzle.db.delete(teamsTenants).where(eq(teamsTenants.id, tenant.id));

    if (tenant.installerUserId) {
      void this.inbox.createIntegrationNotification({
        userId: tenant.installerUserId,
        organizationId,
        type: 'INTEGRATION_DISCONNECTED',
        title: 'Microsoft Teams disconnected',
        description: 'Your Microsoft Teams tenant was disconnected from Collabute. Reconnect it in Settings to keep using it.',
        metadata: { integration: 'teams' },
      });
    } else {
      this.logger.warn(
        `Skipped Teams disconnected notification for org ${organizationId}: tenant has no installerUserId`,
      );
    }

    this.logger.log(`Teams tenant disconnected from org ${organizationId}`);
  }
```

Find wherever `TeamsOAuthService` is registered (its module file) and ensure the module exporting `InboxClient` is imported there.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/teams/teams-oauth.service.spec.ts`
Expected: PASS

- [ ] **Step 5: Verify build**

Run: `pnpm build`
Expected: succeeds

- [ ] **Step 6: Commit**

```bash
git add src/teams/
git commit -m "feat(teams): send connected/disconnected notifications on OAuth callback and manual disconnect"
```

---

### Task 5: Wire Teams bot-removal detection

**Files:**
- Modify: `src/teams/teams-events.service.ts:1-28` (constructor/imports), `:85-137` (`handleConversationUpdate`)
- Modify: `src/teams/teams.module.ts` (or wherever `TeamsEventsService` is provided)
- Test: `src/teams/teams-events.service.spec.ts` (check if one exists first; if not, this is the one exception in this plan where a full spec file should be created, since `handleConversationUpdate`'s existing bot-added logic is exactly the kind of branching logic this project's established review standards expect to see covered — mirror whatever mocking convention `teams-oauth.service.spec.ts` already uses for `DrizzleService`)

**Interfaces:**
- Consumes: `InboxClient.createIntegrationNotification()` (Task 1), `IntegrationNotificationType`/`IntegrationSource` types (Task 1).

**What this detects:** the Bot Framework `conversationUpdate` activity already carries `membersRemoved?: Array<{ id?: string; aadObjectId?: string }>` (confirmed present in `src/teams/teams.types.ts:280`) parallel to the existing `membersAdded` the bot-added branch already checks. This wiring detects the bot's own id in `membersRemoved` and fires the disconnected notification — but, deliberately, does NOT delete any tenant data (unlike Slack's `handleSlackAppUninstalled`), since a Teams admin-consent grant is tenant-wide while the bot is removed per-team; losing the bot from one team does not necessarily mean the whole tenant integration should be torn down. This mirrors Slack's `tokens_revoked` handler's conservative "notify, don't delete" behavior, not its `app_uninstalled` handler's destructive one.

**Recipient resolution:** `handleConversationUpdate` already has `organizationId` in scope (passed in from `handleActivity`) but no direct user id for "who should be notified." Reuse the same `teamsTenants.installerUserId` column Task 4 already reads — this method needs its own lookup since it's a different call path with only `tenantRecordId`/`organizationId` in scope, not the already-loaded tenant row from `handleActivity`'s earlier select (`handleActivity` selects the FULL tenant row at `teams-events.service.ts:37-41` already — check whether that select can just be widened to include `installerUserId` and threaded through instead of a second query; prefer that over a redundant second `select` if the existing call chain makes it easy, since `handleActivity` already has the full `tenant` object available at the point it calls `handleConversationUpdate(tenant.id, tenant.organizationId, activity)` — the cleanest fix is changing that call to also pass `tenant.installerUserId`).

- [ ] **Step 1: Write the failing test**

Create (or add to, if it already exists after your Step 0 check) `src/teams/teams-events.service.spec.ts`. If creating fresh, read `teams-oauth.service.spec.ts` first for this repo's `DrizzleService`/`TeamsApiService` mocking conventions and match them. Add:

```ts
  it('fires a disconnected notification when the bot is removed from a team', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([
                {
                  id: 'tenant_row_1',
                  organizationId: 'org_1',
                  installerUserId: 'user_1',
                  serviceUrl: 'https://smba.example.com',
                },
              ]),
            })),
          })),
        })),
        update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
      },
    };
    const teamsApiMock = { listChannels: jest.fn() };
    const monitorMock = {};
    const filterMock = {};
    const bufferMock = {};
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      monitorMock as never,
      filterMock as never,
      bufferMock as never,
      inboxMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersRemoved: [{ id: 'bot_123' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    expect(inboxMock.createIntegrationNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        metadata: { integration: 'teams' },
      }),
    );
  });

  it('does not fire a notification when a member other than the bot is removed', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([
                {
                  id: 'tenant_row_1',
                  organizationId: 'org_1',
                  installerUserId: 'user_1',
                  serviceUrl: 'https://smba.example.com',
                },
              ]),
            })),
          })),
        })),
        update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
      },
    };
    const teamsApiMock = { listChannels: jest.fn() };
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      {} as never,
      {} as never,
      {} as never,
      inboxMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersRemoved: [{ id: 'some_other_user' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
  });

  it('does not fire a notification for bot-added activity', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([
                {
                  id: 'tenant_row_1',
                  organizationId: 'org_1',
                  installerUserId: 'user_1',
                  serviceUrl: 'https://smba.example.com',
                },
              ]),
            })),
          })),
        })),
        update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
      },
    };
    const teamsApiMock = { listChannels: jest.fn().mockResolvedValue([]) };
    const inboxMock = { createIntegrationNotification: jest.fn().mockResolvedValue(undefined) };

    const service = new TeamsEventsService(
      drizzleMock as never,
      teamsApiMock as never,
      {} as never,
      {} as never,
      {} as never,
      inboxMock as never,
    );

    await service.handleActivity({
      type: 'conversationUpdate',
      serviceUrl: 'https://smba.example.com',
      recipient: { id: 'bot_123' },
      membersAdded: [{ id: 'bot_123' }],
      channelData: { tenant: { id: 'tenant_abc' }, team: { id: 'team_1', name: 'Engineering' } },
    } as never);

    expect(inboxMock.createIntegrationNotification).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `pnpm test -- src/teams/teams-events.service.spec.ts`
Expected: FAIL (constructor takes one fewer argument than the test expects, and bot-removal detection doesn't exist yet)

- [ ] **Step 3: Wire the service**

Add the import to `teams-events.service.ts`:

```ts
import { InboxClient } from '../common/clients/inbox.client';
```

Change the constructor:

```ts
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly teamsApi: TeamsApiService,
    private readonly monitorService: TeamsChannelMonitorService,
    private readonly filterService: TeamsMessageFilterService,
    private readonly bufferService: TeamsMessageBufferService,
    private readonly inbox: InboxClient,
  ) {}
```

Change the `handleActivity` method's tenant select to also fetch `installerUserId`, and thread it into `handleConversationUpdate`. From:

```ts
    const [tenant] = await this.drizzle.db
      .select()
      .from(teamsTenants)
      .where(eq(teamsTenants.tenantId, tenantId))
      .limit(1);

    if (!tenant) {
      this.logger.warn(`Activity from unknown tenant ${tenantId} (type=${activity.type})`);
      return;
    }

    await this.captureServiceUrl(tenant.id, tenant.serviceUrl, activity);

    switch (activity.type) {
      case 'conversationUpdate':
        await this.handleConversationUpdate(tenant.id, tenant.organizationId, activity);
        break;
```

to:

```ts
    const [tenant] = await this.drizzle.db
      .select()
      .from(teamsTenants)
      .where(eq(teamsTenants.tenantId, tenantId))
      .limit(1);

    if (!tenant) {
      this.logger.warn(`Activity from unknown tenant ${tenantId} (type=${activity.type})`);
      return;
    }

    await this.captureServiceUrl(tenant.id, tenant.serviceUrl, activity);

    switch (activity.type) {
      case 'conversationUpdate':
        await this.handleConversationUpdate(
          tenant.id,
          tenant.organizationId,
          tenant.installerUserId,
          activity,
        );
        break;
```

(The existing `select()` here already fetches the whole row — `installerUserId` is already on it, no select change needed for `handleActivity` itself.)

Change `handleConversationUpdate`'s signature and add the removal branch. From:

```ts
  private async handleConversationUpdate(
    tenantRecordId: string,
    organizationId: string,
    activity: BotActivity,
  ): Promise<void> {
    const botId = activity.recipient?.id;
    const botAdded = activity.membersAdded?.some((member) => member.id === botId);
    if (!botAdded) {
      return;
    }

    const team = activity.channelData?.team;
```

to:

```ts
  private async handleConversationUpdate(
    tenantRecordId: string,
    organizationId: string,
    installerUserId: string | null,
    activity: BotActivity,
  ): Promise<void> {
    const botId = activity.recipient?.id;

    const botRemoved = activity.membersRemoved?.some((member) => member.id === botId);
    if (botRemoved) {
      this.logger.warn(`Bot removed from a team for org ${organizationId}`);

      if (installerUserId) {
        void this.inbox.createIntegrationNotification({
          userId: installerUserId,
          organizationId,
          type: 'INTEGRATION_DISCONNECTED',
          title: 'Microsoft Teams disconnected',
          description:
            'Collabute was removed from a Microsoft Teams team. If this was unintentional, reconnect it in Settings.',
          metadata: { integration: 'teams' },
        });
      } else {
        this.logger.warn(
          `Skipped Teams bot-removed notification for org ${organizationId}: tenant has no installerUserId`,
        );
      }
      return;
    }

    const botAdded = activity.membersAdded?.some((member) => member.id === botId);
    if (!botAdded) {
      return;
    }

    const team = activity.channelData?.team;
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/teams/teams-events.service.spec.ts`
Expected: PASS (or, if this file already existed with unrelated pre-existing tests, PASS on all of them plus the 3 new ones — do not let pre-existing failures in this file block this task; if any pre-existing test in this file was already failing before this task started, note that in your report rather than attempting to fix unrelated pre-existing failures)

- [ ] **Step 5: Verify build**

Run: `pnpm build`
Expected: succeeds

- [ ] **Step 6: Run the full test suite**

Run: `pnpm test`
Expected: no new failures beyond whatever this repo's pre-existing baseline is (check `pnpm test`'s output before this plan's Task 1 started, if you have it available from earlier in this session, and compare against that count — this repo has not been touched in any prior phase of this project, so there is no cross-phase baseline to inherit; establish your own baseline by running the full suite once before Task 1 if you haven't already, and compare against it here).

- [ ] **Step 7: Commit**

```bash
git add src/teams/
git commit -m "feat(teams): send disconnected notification when the bot is removed from a team"
```
