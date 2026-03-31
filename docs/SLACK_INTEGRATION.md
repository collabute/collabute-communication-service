# Slack Integration Documentation

## Overview

This document tracks the implementation status of the Slack integration for the Collabute Communication Service. The goal is to create a full collaboration hub with bidirectional sync between Slack and Collabute.

### Status Summary

| Phase   | Status      | Description                                                      |
| ------- | ----------- | ---------------------------------------------------------------- |
| Phase 1 | ✅ Complete | Event Infrastructure (webhooks, signature verification, Inngest) |
| Phase 2 | ✅ Complete | Slash Commands (`/collabute tasks`, `task`, `standup`, `help`)   |
| Phase 3 | ✅ Complete | Message Shortcuts (Create Task from message, modals)             |
| Phase 4 | ✅ Complete | Thread Support (bidirectional sync, reply tracking)              |
| Phase 5 | ✅ Complete | Rate Limiting & Polish (retry logic, error tracking)             |
| Phase 6 | ✅ Complete | AI-Powered Suggestions (proactive sharing recommendations)       |
| Phase 7 | ✅ Complete | AI Agent Mode (Slack Agents & AI Apps integration)               |
| Phase 8 | ✅ Complete | Unified AI with Slack Tools (8 Slack tools in Meeting Service)   |

**All planned phases are complete.** The integration now supports:

- Receiving events from Slack (reactions, mentions, thread replies)
- Interactive commands and shortcuts
- Bidirectional thread sync
- Production-grade rate limiting and error handling
- AI-powered proactive sharing suggestions
- AI Agent mode for direct Slack conversations
- Unified AI with 8 Slack tools accessible from homepage and Slack

---

## Implementation Status

### ✅ Phase 1: Event Infrastructure (COMPLETE)

**Objective:** Enable receiving events FROM Slack (not just pushing TO Slack)

#### Files Created

| File                                             | Purpose                                       |
| ------------------------------------------------ | --------------------------------------------- |
| `src/common/guards/slack-signature.guard.ts`     | Verifies X-Slack-Signature using HMAC-SHA256  |
| `src/slack/types/events.types.ts`                | Zod schemas for all Slack event types         |
| `src/slack/slack-events.controller.ts`           | Public endpoint for Slack Events API          |
| `src/slack/slack-events.service.ts`              | Routes events to Inngest for async processing |
| `src/inngest/functions/slack-event.functions.ts` | Inngest handlers for each event type          |
| `src/inngest/inngest.controller.ts`              | Serves Inngest functions at `/api/inngest`    |

#### Files Modified

| File                            | Changes                                            |
| ------------------------------- | -------------------------------------------------- |
| `src/main.ts`                   | Added `rawBody: true` for signature verification   |
| `src/common/guards/index.ts`    | Export SlackSignatureGuard                         |
| `src/slack/slack.module.ts`     | Register SlackEventsController, SlackEventsService |
| `src/inngest/inngest.module.ts` | Register InngestController                         |
| `src/inngest/inngest.client.ts` | Added Slack event type schemas                     |
| `src/inngest/inngest.types.ts`  | Added Slack event data interfaces                  |
| `src/database/schema/slack.ts`  | Added `slack_message_threads` table                |

#### Endpoints Added

| Endpoint                 | Auth            | Purpose                            |
| ------------------------ | --------------- | ---------------------------------- |
| `POST /api/slack/events` | Slack Signature | Receives Slack Events API webhooks |
| `ALL /api/inngest`       | Public          | Serves Inngest function handlers   |

#### Events Supported

| Event              | Handler                      | Status                                         |
| ------------------ | ---------------------------- | ---------------------------------------------- |
| `reaction_added`   | `handleSlackReactionAdded`   | ✅ Dispatches to Inngest                       |
| `reaction_removed` | `handleSlackReactionRemoved` | ✅ Dispatches to Inngest                       |
| `app_mention`      | `handleSlackAppMention`      | ✅ Dispatches to Inngest                       |
| `message`          | `handleSlackMessage`         | ✅ Dispatches to Inngest (thread replies only) |
| `app_uninstalled`  | `handleSlackAppUninstalled`  | ✅ Dispatches to Inngest                       |
| `tokens_revoked`   | `handleSlackTokensRevoked`   | ✅ Dispatches to Inngest                       |

#### Database Schema Added

```sql
CREATE TABLE slack_message_threads (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_ts TEXT NOT NULL,
  thread_ts TEXT,
  last_reply_ts TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  workspace_id TEXT NOT NULL,
  task_id TEXT,
  meeting_id TEXT,
  UNIQUE(channel_id, message_ts, workspace_id)
);
```

---

### ✅ Phase 2: Slash Commands (COMPLETE)

**Objective:** Allow users to interact with Collabute via `/collabute` commands

#### Files Created

| File                                     | Purpose                                  |
| ---------------------------------------- | ---------------------------------------- |
| `src/slack/types/commands.types.ts`      | Zod schemas + Block Kit type definitions |
| `src/slack/slack-commands.controller.ts` | Public endpoint for slash commands       |
| `src/slack/slack-commands.service.ts`    | Command parsing and execution            |

#### Files Modified

| File                        | Changes                                                |
| --------------------------- | ------------------------------------------------------ |
| `src/slack/slack.module.ts` | Register SlackCommandsController, SlackCommandsService |
| `src/slack/types/index.ts`  | Export commands.types                                  |
| `src/slack/index.ts`        | Export SlackCommandsService                            |

#### Endpoints Added

| Endpoint                   | Auth            | Purpose                         |
| -------------------------- | --------------- | ------------------------------- |
| `POST /api/slack/commands` | Slack Signature | Receives slash command payloads |

#### Commands Implemented

| Command                | Description                                                        |
| ---------------------- | ------------------------------------------------------------------ |
| `/collabute tasks`     | List user's active tasks (max 10) with status, priority, due dates |
| `/collabute task <id>` | Show detailed task info with description, assignee                 |
| `/collabute standup`   | Show standup summary (in-progress + pending tasks)                 |
| `/collabute help`      | List all available commands                                        |

#### Features

- User lookup: Slack user → platform user via `slackIdentities` table
- Rich Block Kit formatting with emojis, buttons, date formatting
- Deep links to frontend for task actions
- Graceful error handling for unlinked users

---

## ✅ Phase 3: Message Shortcuts (COMPLETE)

**Objective:** Enable creating tasks and linking content directly from Slack messages

### Files Created

| File                                        | Purpose                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `src/slack/types/interactive.types.ts`      | Zod schemas for interactive payloads (shortcuts, modals, block actions) |
| `src/slack/slack-interactive.controller.ts` | Public endpoint for interactive components                              |
| `src/slack/slack-interactive.service.ts`    | Handle shortcuts, modals, view submissions                              |
| `src/slack/slack-modals.service.ts`         | Build modal views with form inputs                                      |

### Files Modified

| File                             | Changes                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------- |
| `src/slack/slack-api.service.ts` | Added `openModal`, `updateModal`, `getClientForTeam`, `getWorkspaceByTeamId`     |
| `src/slack/slack.module.ts`      | Register SlackInteractiveController, SlackInteractiveService, SlackModalsService |
| `src/slack/types/index.ts`       | Export interactive.types                                                         |
| `src/slack/index.ts`             | Export SlackInteractiveService, SlackModalsService                               |

### Endpoints Added

| Endpoint                      | Auth            | Purpose                                 |
| ----------------------------- | --------------- | --------------------------------------- |
| `POST /api/slack/interactive` | Slack Signature | Receives interactive component payloads |

### Shortcuts Implemented

| Shortcut       | Callback ID               | Action                                  |
| -------------- | ------------------------- | --------------------------------------- |
| Create Task    | `create_task_shortcut`    | Opens modal → creates task from message |
| Add to Meeting | `add_to_meeting_shortcut` | (Placeholder - logs only)               |

### Modal Views

| Modal                | Callback ID            | Fields                                                                                                        |
| -------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| Create Task          | `create_task_modal`    | Title (pre-filled from message), Description, Assignee (dropdown), Due date (datepicker), Priority (dropdown) |
| Task Created Success | `task_created_success` | Confirmation with link to task                                                                                |
| Error                | `error_modal`          | Error message display                                                                                         |

### Features

- Parses form-urlencoded `payload` field from Slack
- Validates all payloads with Zod schemas
- Pre-fills task title from message text (first line, max 50 chars)
- Populates assignee dropdown with organization members
- Creates task in database with proper associations
- Tracks message → task relationship in `slack_message_threads`
- Returns updated modal view on success

---

## ✅ Phase 4: Thread Support (COMPLETE)

**Objective:** Enable bidirectional thread sync between Slack and tasks

### Files Modified

| File                                             | Changes                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `src/slack/slack-api.service.ts`                 | Added `thread_ts` support to `sendMessage` and `sendDirectMessage`             |
| `src/notifications/notifications.service.ts`     | Track `slackChannelId` and `slackMessageTs`, insert to `slack_message_threads` |
| `src/slack/slack.controller.ts`                  | Updated to use new API signatures                                              |
| `src/inngest/db.ts`                              | **NEW** - Standalone database client for Inngest functions                     |
| `src/inngest/functions/slack-event.functions.ts` | Implemented thread reply tracking, reaction sync, app uninstall cleanup        |

### API Changes

#### `sendMessage`

```typescript
// Before
sendMessage(orgId, channelId, text, blocks?)

// After
sendMessage(orgId, channelId, text, options?: {
  blocks?: Record<string, unknown>[];
  threadTs?: string;          // Reply to thread
  replyBroadcast?: boolean;   // Also send to channel
})
```

#### `sendDirectMessage`

```typescript
// Before
sendDirectMessage(orgId, slackUserId, text, blocks?): Promise<string | null>

// After
sendDirectMessage(orgId, slackUserId, text, options?: {
  blocks?: Record<string, unknown>[];
  threadTs?: string;
}): Promise<{ channelId: string; messageTs: string } | null>
```

### Features Implemented

- ✅ Send notifications as thread-capable messages
- ✅ Track thread timestamps in `slack_message_threads` automatically
- ✅ Handle thread replies via Inngest handlers
- ✅ Update `lastReplyTs` on new replies
- ✅ Reaction tracking on tracked messages
- ✅ App uninstall cleanup (deletes all workspace data)
- ✅ Token revocation detection

### Thread Flow

```
1. Notification sent → message tracked in slack_message_threads
2. User replies to thread → Slack sends message event
3. Inngest handler receives event → looks up thread by channel + thread_ts
4. If found → update lastReplyTs
5. (Future) Sync reply as task comment via Task Service API
```

---

## ✅ Phase 5: Rate Limiting & Polish (COMPLETE)

**Objective:** Production hardening and error recovery

### Files Created

| File                                       | Purpose                                         |
| ------------------------------------------ | ----------------------------------------------- |
| `src/slack/slack-rate-limiter.service.ts`  | Token bucket rate limiter per workspace         |
| `src/slack/slack-retry.util.ts`            | Exponential backoff retry utility               |
| `src/slack/slack-error-tracker.service.ts` | Structured error tracking and health monitoring |

### Files Modified

| File                                   | Changes                                             |
| -------------------------------------- | --------------------------------------------------- |
| `src/slack/slack-api.service.ts`       | Integrated rate limiting, retry, and error tracking |
| `src/slack/slack-reactions.service.ts` | Updated for new getClientForOrg return type         |
| `src/slack/slack.module.ts`            | Registered new services                             |
| `src/slack/index.ts`                   | Export new services                                 |

### Features Implemented

#### Rate Limiting

- ✅ Token bucket algorithm per workspace
- ✅ Configurable max tokens (default: 50)
- ✅ Token refill rate (1 token/second)
- ✅ `acquireWithWait()` - wait up to 30s for available token
- ✅ `setRetryAfter()` - respect Slack's Retry-After header
- ✅ Per-workspace isolation

#### Retry Logic

- ✅ Exponential backoff with jitter
- ✅ Configurable max attempts (default: 3)
- ✅ Smart error classification (retryable vs non-retryable)
- ✅ Automatic retry on: `rate_limited`, `service_unavailable`, `internal_error`, network errors
- ✅ No retry on: `invalid_auth`, `token_revoked`, `channel_not_found`, etc.

#### Error Tracking

- ✅ Error categorization: rate_limit, auth, permission, not_found, network, internal, unknown
- ✅ Per-workspace error metrics with 5-minute sliding window
- ✅ Workspace health checks (`isWorkspaceHealthy()`)
- ✅ Recent error history for debugging
- ✅ Structured logging with error metadata

### API Changes

#### New Methods on `SlackApiService`

```typescript
// Get workspace health status
getWorkspaceHealth(workspaceId: string): {
  rateLimitStatus: { tokens: number; isRateLimited: boolean; retryAfterMs: number | null };
  errorHealth: { healthy: boolean; reason?: string };
}

// Clear rate limit state
clearRateLimitState(workspaceId: string): void

// Get rate limit status
getRateLimitStatus(workspaceId: string): { tokens: number; isRateLimited: boolean; retryAfterMs: number | null }
```

#### New Services

```typescript
// Rate Limiter
SlackRateLimiterService {
  acquire(workspaceId: string): Promise<boolean>
  acquireWithWait(workspaceId: string, maxWaitMs?: number): Promise<boolean>
  setRetryAfter(workspaceId: string, seconds: number): void
  getBucketState(workspaceId: string): { tokens: number; isRateLimited: boolean; retryAfterMs: number | null }
  clearWorkspace(workspaceId: string): void
}

// Error Tracker
SlackErrorTrackerService {
  trackError(workspaceId: string, operation: string, error: unknown, metadata?: Record<string, unknown>): SlackErrorEvent
  getWorkspaceMetrics(workspaceId: string): ErrorMetrics | null
  getOverallStats(): { totalErrors: number; errorsByCategory: Record<...>; ... }
  getRecentErrors(limit?: number): SlackErrorEvent[]
  isWorkspaceHealthy(workspaceId: string): { healthy: boolean; reason?: string }
}
```

### Retry Utility

```typescript
import { withRetry, isRetryableError, calculateBackoff } from './slack-retry.util';

// Wrap any async operation with retry
const result = await withRetry(
  () => client.chat.postMessage({ ... }),
  {
    maxAttempts: 3,
    baseDelayMs: 1000,
    maxDelayMs: 30000,
    backoffMultiplier: 2,
    onRetryAfter: (seconds) => { ... },
  }
);
```

---

## Slack App Configuration

### Required Settings (api.slack.com/apps)

#### 1. Event Subscriptions

```
Request URL: https://your-domain/api/slack/events
Subscribe to bot events:
  - reaction_added
  - reaction_removed
  - app_mention
  - message.channels
  - message.groups
  - message.im
  - app_uninstalled
  - tokens_revoked
```

#### 2. Slash Commands

```
Command: /collabute
Request URL: https://your-domain/api/slack/commands
Description: Interact with Collabute
Usage Hint: [tasks | task <id> | standup | help]
```

#### 3. Interactivity ✅

```
Request URL: https://your-domain/api/slack/interactive
Enable interactivity: ON

Message Shortcuts:
  - Name: Create Task
    Callback ID: create_task_shortcut
    Description: Create a Collabute task from this message

  - Name: Add to Meeting
    Callback ID: add_to_meeting_shortcut
    Description: Link this message to meeting notes
```

#### 4. OAuth Scopes

```
Bot Token Scopes:
  - channels:read
  - channels:history
  - chat:write
  - commands
  - groups:history
  - im:history
  - im:write
  - reactions:read
  - reactions:write
  - users:read
  - users:read.email
  - team:read
  - app_mentions:read
```

---

## Environment Variables

```bash
# Required
SLACK_CLIENT_ID=           # OAuth app client ID
SLACK_CLIENT_SECRET=       # OAuth app secret
SLACK_SIGNING_SECRET=      # Request signing secret

# Encryption
TOKEN_ENCRYPTION_KEY=      # Base64-encoded 32-byte key for AES-256-GCM

# URLs
APP_URL=                   # Service URL (for OAuth callback)
FRONTEND_URL=              # Frontend URL (for deep links)

# Inngest
INNGEST_EVENT_KEY=         # Event API key
INNGEST_SIGNING_KEY=       # Webhook signing key

# AI (Optional - falls back to templates if not configured)
AI_GATEWAY_API_KEY=        # API key for AI gateway (e.g., OpenRouter, OpenAI-compatible)
AI_MODEL=                  # Model identifier (default: openai/gpt-4o-mini)
```

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         SLACK                                    │
├─────────────────────────────────────────────────────────────────┤
│  Events API    │  Slash Commands  │  Interactive Components     │
│  (webhooks)    │  (webhooks)      │  (webhooks)                 │
└───────┬────────┴────────┬─────────┴────────┬────────────────────┘
        │                 │                  │
        ▼                 ▼                  ▼
┌─────────────────────────────────────────────────────────────────┐
│              COMMUNICATION SERVICE (NestJS)                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ┌──────────────────┐  ┌──────────────────┐  ┌────────────────┐ │
│  │ SlackSignature   │  │ SlackEvents      │  │ SlackCommands  │ │
│  │ Guard            │  │ Controller       │  │ Controller     │ │
│  │ (verify sig)     │  │ POST /events     │  │ POST /commands │ │
│  └────────┬─────────┘  └────────┬─────────┘  └───────┬────────┘ │
│           │                     │                    │          │
│           ▼                     ▼                    ▼          │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                    SlackEventsService                     │   │
│  │                    SlackCommandsService                   │   │
│  │                    SlackApiService                        │   │
│  └────────────────────────────┬─────────────────────────────┘   │
│                               │                                  │
│           ┌───────────────────┼───────────────────┐             │
│           ▼                   ▼                   ▼             │
│  ┌─────────────┐     ┌─────────────┐     ┌─────────────┐       │
│  │   Inngest   │     │  PostgreSQL │     │  Slack API  │       │
│  │   (async)   │     │  (Drizzle)  │     │  (WebClient)│       │
│  └─────────────┘     └─────────────┘     └─────────────┘       │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## Database Tables (Slack-related)

| Table                   | Purpose                                            | Owner        |
| ----------------------- | -------------------------------------------------- | ------------ |
| `slack_workspaces`      | Workspace credentials, org mapping                 | This service |
| `slack_identities`      | User mapping (Slack ↔ Platform)                    | This service |
| `slack_channels`        | Cached channel list                                | This service |
| `slack_message_threads` | Thread tracking for bidirectional sync             | This service |
| `slack_suggestions`     | AI-powered sharing suggestions                     | This service |
| `suggestion_failures`   | Dead letter queue for failed suggestion processing | This service |
| `task_notifications`    | Notification delivery tracking                     | This service |

---

## Testing

### Manual Testing

1. **Signature Verification**

   ```bash
   # Should return 401 with invalid signature
   curl -X POST http://localhost:3003/api/slack/events \
     -H "Content-Type: application/json" \
     -d '{"type":"url_verification","challenge":"test"}'
   ```

2. **URL Verification**

   ```bash
   # With valid signature, should return challenge
   # Use Slack's Event Subscriptions page to verify
   ```

3. **Slash Commands**
   - Configure `/collabute` in Slack App settings
   - Test each command in a connected workspace

### Integration Testing

- Use ngrok or similar for local development
- Configure Slack App with ngrok URL
- Test full flow: Slack → Service → Database → Response

---

---

## Phase 6: AI-Powered Suggestions (NEW)

**Objective:** Proactive AI suggestions for sharing content to Slack

### Overview

The Slack Suggestions system provides intelligent, context-aware recommendations for sharing content to Slack. Instead of manual "share" buttons, the system anticipates when and what users might want to share based on triggers like meetings ending, tasks being assigned, or action items being extracted.

### Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│              Content Sources (Triggers)                          │
│  Meeting Service → meeting.ended, action_items.extracted        │
│  Task Service → task.created, task.assigned                     │
│  Gateway → chat.response                                        │
└─────────────────────────────────────────────────────────────────┘
                            ↓ Events / API calls
┌─────────────────────────────────────────────────────────────────┐
│         Communication Service (Suggestion Engine)                │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │ Rule Engine (fast pattern matching)                        │ │
│  │  • task.assigned → SUGGEST_DM_ASSIGNEE                    │ │
│  │  • meeting.ended → SUGGEST_SHARE_PARTICIPANTS             │ │
│  │  • action_items.extracted → SUGGEST_POST_CHANNEL          │ │
│  └────────────────────────────────────────────────────────────┘ │
│                            ↓                                     │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │ AI Refinement (LLM call or template fallback)              │ │
│  │  • Analyzes context (who, what, relevance)                │ │
│  │  • Crafts personalized message                            │ │
│  │  • Returns structured suggestion                          │ │
│  └────────────────────────────────────────────────────────────┘ │
│                            ↓                                     │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │ Suggestion Store (slack_suggestions table)                 │ │
│  │  { id, type, context, message, recipients, status }       │ │
│  └────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
                            ↓ API
┌─────────────────────────────────────────────────────────────────┐
│                    Desktop App                                   │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │ Inline Suggestion Cards                                    │ │
│  │ ┌────────────────────────────────────────────────────────┐ │ │
│  │ │ 💬 Share meeting summary with #team-standup?           │ │ │
│  │ │ "Q3 planning wrapped up with 3 decisions"              │ │ │
│  │ │ [Send] [Edit Message] [Skip]                           │ │ │
│  │ └────────────────────────────────────────────────────────┘ │ │
│  └────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

### Files Created

| File                                                  | Purpose                                   |
| ----------------------------------------------------- | ----------------------------------------- |
| `src/slack/suggestions/suggestion.types.ts`           | TypeScript types, Zod schemas, interfaces |
| `src/slack/suggestions/suggestion-rules.ts`           | Rule definitions for 10 trigger scenarios |
| `src/slack/suggestions/suggestion-rules.service.ts`   | Rule engine for evaluating triggers       |
| `src/slack/suggestions/suggestion-ai.service.ts`      | AI refinement with template fallback      |
| `src/slack/suggestions/recipient-resolver.service.ts` | Smart recipient resolution                |
| `src/slack/suggestions/suggestion.service.ts`         | Main orchestrator                         |
| `src/slack/suggestions/suggestion.controller.ts`      | REST API endpoints                        |
| `src/inngest/functions/suggestion.functions.ts`       | Async processing handlers                 |

### Files Modified

| File                                         | Changes                                       |
| -------------------------------------------- | --------------------------------------------- |
| `src/slack/slack.module.ts`                  | Registered suggestion services and controller |
| `src/slack/index.ts`                         | Export suggestion services                    |
| `src/database/schema/slack.ts`               | Added `slack_suggestions` table               |
| `src/inngest/inngest.types.ts`               | Added suggestion event types                  |
| `src/inngest/inngest.client.ts`              | Registered suggestion events                  |
| `src/inngest/functions/index.ts`             | Export suggestion functions                   |
| `src/notifications/notifications.service.ts` | Integrated suggestion triggers                |

### API Endpoints

#### List Suggestions

```http
GET /api/slack/suggestions
Authorization: Bearer <token>

Query Parameters:
  status?:      'pending' | 'sent' | 'skipped' | 'edited' | 'expired'
  contextType?: 'meeting' | 'task' | 'action_item' | 'chat' | 'blocker'
  contextId?:   string
  limit?:       number (1-100, default: 20)
  offset?:      number (default: 0)

Response:
{
  "suggestions": [SlackSuggestion],
  "total": number,
  "limit": number,
  "offset": number
}
```

#### Get Suggestions for Context

```http
GET /api/slack/suggestions/context/:contextType/:contextId
Authorization: Bearer <token>

Response: SlackSuggestion[]
```

#### Get Single Suggestion

```http
GET /api/slack/suggestions/:id
Authorization: Bearer <token>

Response: SlackSuggestion
```

#### Send Suggestion (Approve)

```http
POST /api/slack/suggestions/:id/send
Authorization: Bearer <token>

Response: SlackSuggestion (with status: 'sent')
```

#### Skip Suggestion (Dismiss)

```http
POST /api/slack/suggestions/:id/skip
Authorization: Bearer <token>

Response: SlackSuggestion (with status: 'skipped')
```

#### Edit Suggestion

```http
POST /api/slack/suggestions/:id/edit
Authorization: Bearer <token>
Content-Type: application/json

Body:
{
  "message"?:       string,
  "recipientId"?:   string,
  "recipientName"?: string,
  "recipientType"?: 'user' | 'channel'
}

Response: SlackSuggestion (with status: 'edited')
```

### TypeScript Types

```typescript
// Suggestion object returned by API
interface SlackSuggestion {
  id: string;
  organizationId: string;
  userId: string;
  trigger: SuggestionTrigger;
  contextType: ContextType;
  contextId: string;
  suggestionType: 'dm' | 'channel';
  recipientId: string;
  recipientName: string;
  recipientType: 'user' | 'channel';
  message: string;
  messageBlocks: SlackBlock[] | null;
  status: SuggestionStatus;
  relevanceScore: number;
  aiReasoning?: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
  actedAt: Date | null;
  expiresAt: Date;
}

// Trigger types
type SuggestionTrigger =
  | 'meeting.ended'
  | 'task.created'
  | 'task.assigned'
  | 'action_items.extracted'
  | 'blocker.identified'
  | 'chat.response';

// Context types
type ContextType = 'meeting' | 'task' | 'action_item' | 'chat' | 'blocker';

// Status values
type SuggestionStatus = 'pending' | 'sent' | 'skipped' | 'edited' | 'expired';
```

### Suggestion Rules

| Rule ID                        | Trigger                | Description                                 | Recipient    |
| ------------------------------ | ---------------------- | ------------------------------------------- | ------------ |
| `task-assigned-dm`             | task.assigned          | DM the assignee about their new task        | Assignee     |
| `task-assigned-channel`        | task.assigned          | Announce high-priority task in team channel | Channel      |
| `meeting-summary-participants` | meeting.ended          | Share summary with absent mentioned people  | Participants |
| `meeting-summary-channel`      | meeting.ended          | Post summary to relevant channel            | Channel      |
| `action-items-channel`         | action_items.extracted | Post action items to team channel           | Channel      |
| `action-items-assignees`       | action_items.extracted | Notify assignees of action items            | Assignees    |
| `blocker-manager`              | blocker.identified     | Alert manager about blocker                 | Manager      |
| `blocker-channel`              | blocker.identified     | Post blocker to team channel                | Channel      |
| `chat-response-channel`        | chat.response          | Share AI response to relevant channel       | Channel      |
| `chat-response-dm`             | chat.response          | DM relevant user with answer                | User         |

### Recipient Resolution Strategies

| Strategy       | Description                                 |
| -------------- | ------------------------------------------- |
| `assignee`     | Resolve task assignee to Slack identity     |
| `participants` | Resolve meeting participants (present only) |
| `mentioned`    | Resolve people mentioned but absent         |
| `channel`      | Find relevant channel by name               |
| `manager`      | Resolve user's manager for escalation       |

### Database Schema

```sql
CREATE TABLE slack_suggestions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  user_id TEXT NOT NULL,

  -- Trigger info
  trigger TEXT NOT NULL,
  context_type TEXT NOT NULL,
  context_id TEXT NOT NULL,

  -- Suggestion details
  suggestion_type TEXT NOT NULL,  -- 'dm' | 'channel'
  recipient_id TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  recipient_type TEXT NOT NULL,   -- 'user' | 'channel'

  -- Message content
  message TEXT NOT NULL,
  message_blocks JSONB,

  -- Status tracking
  status TEXT NOT NULL DEFAULT 'pending',
  relevance_score REAL NOT NULL DEFAULT 0.5,
  ai_reasoning TEXT,

  -- Additional context
  metadata JSONB NOT NULL DEFAULT '{}',

  -- Timestamps
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL
);

-- Indexes
CREATE INDEX slack_suggestions_user_status_idx ON slack_suggestions(user_id, status);
CREATE INDEX slack_suggestions_context_idx ON slack_suggestions(context_type, context_id);
CREATE INDEX slack_suggestions_org_idx ON slack_suggestions(organization_id);
CREATE INDEX slack_suggestions_expires_idx ON slack_suggestions(expires_at);
```

### Inngest Events

| Event                 | Description                              |
| --------------------- | ---------------------------------------- |
| `suggestion/generate` | Trigger async suggestion generation      |
| `suggestion/created`  | Suggestion created and ready for display |
| `suggestion/sent`     | Suggestion was approved and sent         |
| `suggestion/skipped`  | Suggestion was dismissed                 |

### Desktop Integration Guide

#### Fetching Suggestions

```typescript
// Get pending suggestions for current context
const response = await api.get(
  '/api/slack/suggestions/context/meeting/meeting-123',
);
const suggestions: SlackSuggestion[] = response.data;

// Get all pending suggestions
const response = await api.get('/api/slack/suggestions', {
  params: { status: 'pending', limit: 10 },
});
```

#### Rendering Suggestion Cards

```tsx
function SlackSuggestionCard({ suggestion }: { suggestion: SlackSuggestion }) {
  const recipientDisplay =
    suggestion.recipientType === 'channel'
      ? `#${suggestion.recipientName}`
      : `@${suggestion.recipientName}`;

  return (
    <div className="suggestion-card">
      <div className="suggestion-header">
        <SlackIcon />
        <span>Share with {recipientDisplay}?</span>
      </div>
      <p className="suggestion-preview">{suggestion.message}</p>
      <div className="suggestion-actions">
        <button onClick={() => sendSuggestion(suggestion.id)}>Send</button>
        <button onClick={() => editSuggestion(suggestion.id)}>Edit</button>
        <button onClick={() => skipSuggestion(suggestion.id)}>Skip</button>
      </div>
    </div>
  );
}
```

#### Handling Actions

```typescript
// Send suggestion
async function sendSuggestion(id: string) {
  await api.post(`/api/slack/suggestions/${id}/send`);
  // Remove from UI or update status
}

// Skip suggestion
async function skipSuggestion(id: string) {
  await api.post(`/api/slack/suggestions/${id}/skip`);
  // Remove from UI
}

// Edit and send
async function editSuggestion(id: string, newMessage: string) {
  await api.post(`/api/slack/suggestions/${id}/edit`, { message: newMessage });
  await api.post(`/api/slack/suggestions/${id}/send`);
}
```

#### Placement Recommendations

| Context       | Location                      |
| ------------- | ----------------------------- |
| Meeting ended | Below meeting summary section |
| Task created  | In task suggestion card       |
| Action items  | After action items list       |
| Chat response | Below AI answer               |

### Configuration

Suggestions work automatically once Slack is connected. No additional configuration required.

### AI Refinement

The suggestion system uses AI to craft contextual, personalized messages. It follows the same AI gateway pattern as the meeting service.

#### Environment Variables

```bash
# AI Configuration (optional - falls back to templates if not set)
AI_GATEWAY_API_KEY=        # API key for AI gateway (e.g., OpenRouter, OpenAI-compatible)
AI_MODEL=                  # Model identifier (default: openai/gpt-4o-mini)
```

When AI is unavailable, the system automatically falls back to template-based message generation.

#### AI Service Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                      AiService                                   │
│  Uses Vercel AI SDK v6 with gateway pattern                     │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │  createGateway({ apiKey }) → languageModel(modelId)        │ │
│  │  generateText({ model, messages, temperature })             │ │
│  └─────────────────────────────────────────────────────────────┘ │
│                            ↓                                     │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │  SuggestionAIService                                        │ │
│  │  • refineWithAI() → calls AiService.generateText()         │ │
│  │  • refineWithTemplate() → fallback when AI unavailable     │ │
│  │  • parseAIResponse() → validates JSON structure            │ │
│  └─────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

### Async Processing via Inngest

Suggestion processing is fully async using Inngest for durability and retry handling.

#### Processing Flow

```
1. Trigger event received (e.g., task.assigned)
2. Inngest function `suggestion-generate` invoked
3. Rule engine evaluates matching rules (synchronous, not in step)
4. For each matching rule (in durable steps):
   a. Resolve recipients
   b. Call AI for message refinement (or template fallback)
   c. Create suggestion in database
5. Emit `suggestion/created` event
6. `suggestion-created` handler emits cross-service event
7. Meeting service receives event, pushes to WebSocket
```

#### Inngest Functions

| Function              | Event                 | Purpose                                |
| --------------------- | --------------------- | -------------------------------------- |
| `suggestion-generate` | `suggestion/generate` | Main processing with rule evaluation   |
| `suggestion-created`  | `suggestion/created`  | Emits cross-service notification event |
| `suggestion-sent`     | `suggestion/sent`     | Tracks sent suggestions                |
| `suggestion-skipped`  | `suggestion/skipped`  | Tracks skipped suggestions             |

#### Durable Step Execution

```typescript
// Rules are evaluated outside step.run() (contain functions)
const matchingRules = evaluateRulesStandalone(context);
const matchingRuleIds = matchingRules.map((r) => r.id);

// Each rule processed in its own durable step
for (const ruleId of matchingRuleIds) {
  await step.run(`process-rule-${ruleId}`, async () => {
    const rule = getRuleByIdStandalone(ruleId);
    // ... process rule
  });
}
```

### Error Recovery & Dead Letter Queue

Failed suggestion processing is tracked in a dead letter table for debugging and recovery.

#### Database Schema

```sql
CREATE TABLE suggestion_failures (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL,           -- Original event name
  data JSONB NOT NULL,           -- Event payload
  error TEXT NOT NULL,           -- Error message
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

#### Retry Configuration

- Max retries: 3 per Inngest function
- Exponential backoff between retries
- On final failure: recorded to `suggestion_failures` table

### Real-Time WebSocket Notifications (Cross-Service)

When a suggestion is created, the desktop app receives real-time notification via WebSocket.

#### Cross-Service Event Flow

```
┌─────────────────────────────────────────────────────────────────┐
│ Communication Service                                            │
│  suggestion-created handler                                      │
│  └─→ inngest.send('notification/suggestion.ready')              │
└─────────────────────────────────────────────────────────────────┘
                            ↓ Inngest Event Bus
┌─────────────────────────────────────────────────────────────────┐
│ Meeting Service                                                  │
│  suggestion-notification-push workflow                          │
│  └─→ websocket.emitSuggestionReady(userId, payload)            │
└─────────────────────────────────────────────────────────────────┘
                            ↓ WebSocket
┌─────────────────────────────────────────────────────────────────┐
│ Desktop App                                                      │
│  Listens for 'suggestion:ready' event                           │
│  └─→ Displays inline suggestion card                            │
└─────────────────────────────────────────────────────────────────┘
```

#### Event Payload

```typescript
// Cross-service event: notification/suggestion.ready
{
  userId: string;
  organizationId: string;
  suggestion: {
    id: string;
    contextType: string;
    contextId: string;
    preview: string;
  }
}

// WebSocket event: suggestion:ready
{
  id: string;
  contextType: string;
  contextId: string;
  preview: string;
}
```

#### Desktop Integration

```typescript
// Listen for real-time suggestions
socket.on('suggestion:ready', (payload: SuggestionReadyPayload) => {
  // Fetch full suggestion details
  const suggestion = await api.get(`/api/slack/suggestions/${payload.id}`);
  // Display suggestion card in relevant context
  showSuggestionCard(suggestion.data, payload.contextType, payload.contextId);
});
```

### Files Created (Phase 6 Quality Improvements)

| File                                                     | Purpose                                     |
| -------------------------------------------------------- | ------------------------------------------- |
| `src/ai/ai.service.ts`                                   | Vercel AI SDK gateway wrapper               |
| `src/inngest/functions/suggestion-processor.ts`          | Standalone processing functions for Inngest |
| `src/slack/suggestions/suggestion.service.spec.ts`       | Unit tests for SuggestionService            |
| `src/slack/suggestions/suggestion-rules.service.spec.ts` | Unit tests for rule evaluation              |
| `src/slack/suggestions/suggestion-ai.service.spec.ts`    | Unit tests for AI refinement                |
| `src/slack/suggestions/suggestion.controller.spec.ts`    | Controller integration tests                |
| `src/inngest/functions/suggestion-processor.spec.ts`     | Standalone processor tests                  |

### Files in Meeting Service (Cross-Service WebSocket)

| File                                                        | Purpose                                          |
| ----------------------------------------------------------- | ------------------------------------------------ |
| `src/inngest/workflows/suggestion-notification.workflow.ts` | Subscribes to cross-service event                |
| `src/websocket/websocket.service.ts`                        | Added `emitSuggestionReady()` method             |
| `src/websocket/websocket.types.ts`                          | Added `SuggestionReadyPayload` type              |
| `src/inngest/inngest.client.ts`                             | Added `notification/suggestion.ready` event type |
| `src/inngest/inngest.functions.ts`                          | Registered suggestion notification workflow      |

---

---

## Phase 7: AI Agent Mode (NEW)

**Objective:** Enable Collabute as a Slack AI Agent that users can chat with directly in Slack

### Overview

Slack's "Agents & AI Apps" feature allows apps to appear in a dedicated section at the top of the Slack sidebar. Users can open a DM with the bot and have conversational interactions, similar to ChatGPT. Collabute's AI Agent mode allows users to:

- Ask about meeting summaries: "What happened in yesterday's standup?"
- Query tasks: "Show my tasks" or "What's overdue?"
- Create tasks: "Create a task: Review PR #123"
- Get help: "What can you do?"

### Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    Slack Workspace                               │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ Agents & AI Apps (sidebar)                                │  │
│  │  🤖 Collabute ← User clicks to open DM                   │  │
│  └───────────────────────────────────────────────────────────┘  │
│                            ↓                                     │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ DM Thread with Collabute                                  │  │
│  │  User: "What happened in yesterday's standup?"            │  │
│  │  Collabute: [response with meeting summary]               │  │
│  │  Suggested: "Show action items" | "Who attended?"         │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                            ↓ Events via webhook
┌─────────────────────────────────────────────────────────────────┐
│              Communication Service                               │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ SlackEventsService                                        │  │
│  │  Routes assistant_* events and DM messages to agent       │  │
│  └───────────────────────────────────────────────────────────┘  │
│                            ↓                                     │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ SlackAgentService                                         │  │
│  │  • Parse user intent (IntentParserService)               │  │
│  │  • Generate response (AI or template)                    │  │
│  │  • Set suggested follow-up prompts                       │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

### Files Created

| File                                       | Purpose                                                  |
| ------------------------------------------ | -------------------------------------------------------- |
| `src/slack/agent/agent.types.ts`           | TypeScript types for intents, prompts, context           |
| `src/slack/agent/intent-parser.service.ts` | AI-powered intent classification with fast-path patterns |
| `src/slack/agent/slack-agent.service.ts`   | Main agent orchestrator, response generation             |
| `src/slack/agent/slack-agent.module.ts`    | NestJS module registration                               |
| `src/slack/agent/index.ts`                 | Public exports                                           |

### Files Modified

| File                                | Changes                                                                            |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| `src/slack/slack-oauth.service.ts`  | Added `assistant:write` and `im:read` scopes                                       |
| `src/slack/slack-api.service.ts`    | Added assistant thread methods (`setStatus`, `setSuggestedPrompts`, `setTitle`)    |
| `src/slack/types/events.types.ts`   | Added `assistant_thread_started`, `assistant_thread_context_changed` event schemas |
| `src/slack/slack-events.service.ts` | Added routing for assistant events and DM messages                                 |
| `src/slack/slack.module.ts`         | Imported SlackAgentModule, exported agent services                                 |

### OAuth Scopes Added

```
assistant:write   # Required for AI agent features
im:read          # Read DM messages
```

### Events Handled

| Event                              | Handler                                           |
| ---------------------------------- | ------------------------------------------------- |
| `assistant_thread_started`         | Sets initial suggested prompts when user opens DM |
| `assistant_thread_context_changed` | Logged for future use                             |
| `message` (channel_type: im)       | Routes to agent for response generation           |

### Intent Types

| Intent             | Description             | Example                   |
| ------------------ | ----------------------- | ------------------------- |
| `greeting`         | User greeting           | "Hi", "Hello"             |
| `help`             | User asks for help      | "What can you do?"        |
| `meeting_summary`  | Query meeting summaries | "What happened today?"    |
| `task_list`        | List user's tasks       | "Show my tasks"           |
| `task_create`      | Create a new task       | "Create task: Review PR"  |
| `search_meetings`  | Search meetings         | "Find meetings about API" |
| `share_to_channel` | Share content           | "Share to #team"          |
| `general_question` | Fallback                | Any other query           |

### Suggested Prompts

The agent sets contextual follow-up prompts after each response:

| Context               | Suggested Prompts                                     |
| --------------------- | ----------------------------------------------------- |
| Initial               | "Meeting summary", "My tasks", "Action items", "Help" |
| After meeting_summary | "Action items", "Share", "Attendees"                  |
| After task_list       | "Create task", "Overdue", "Meeting tasks"             |
| After greeting/help   | Default prompts                                       |

### Slack API Methods Used

| Method                                  | Purpose                      |
| --------------------------------------- | ---------------------------- |
| `assistant.threads.setStatus`           | Show "Thinking..." indicator |
| `assistant.threads.setSuggestedPrompts` | Set follow-up prompt buttons |
| `assistant.threads.setTitle`            | Set conversation title       |
| `conversations.replies`                 | Get conversation history     |
| `chat.postMessage`                      | Send response in thread      |

### Slack App Configuration

Add these settings in api.slack.com/apps:

#### Enable Agents & AI Assistants

```
Features > App Home > Agents & AI Assistants: ON
```

#### Event Subscriptions

```
Add to bot events:
  - assistant_thread_started
  - assistant_thread_context_changed
  - message.im (if not already added)
```

#### OAuth Scopes

```
Add to Bot Token Scopes:
  - assistant:write
  - im:read
```

### Response Generation

The agent uses a two-tier approach:

1. **Fast Path**: Pattern matching for common intents (greetings, simple commands)
2. **AI Path**: LLM classification for complex queries (requires AI_GATEWAY_API_KEY)
3. **Fallback**: Template responses when AI unavailable

```typescript
// Intent parsing flow
const fastIntent = tryFastParse(text); // Pattern matching
if (fastIntent) return fastIntent;

if (aiService.isAvailable()) {
  return await parseWithAI(text); // LLM classification
}

return fallbackParse(text); // Keyword-based
```

### Cross-Service Integration (Placeholder)

The agent service has placeholder methods for cross-service integration:

```typescript
// These methods are stubs - will be implemented when service clients are added
private async fetchMeetings(context, intent): Promise<MeetingContext[]>
private async fetchTasks(context, filter): Promise<TaskContext[]>
private async createTask(context, title, assignee, dueDate): Promise<boolean>
```

To enable full functionality, implement HTTP clients to:

- Meeting Service: `/api/meetings/search`, `/api/meetings/:id/summary`
- Task Service: `/api/tasks`, `/api/tasks/create`

### Usage Example

1. User opens Slack → clicks "Collabute" in Agents & AI Apps
2. Slack sends `assistant_thread_started` event
3. Communication service sets initial suggested prompts
4. User types: "What happened in today's standup?"
5. Slack sends `message` event with `channel_type: im`
6. Agent service:
   - Sets "Searching meetings..." status
   - Parses intent → `meeting_summary` with `timeframe: today`
   - Fetches meeting data (placeholder currently)
   - Clears status
   - Sends response with summary
   - Sets follow-up prompts: "Action items", "Share", "Attendees"

---

## Phase 8: Unified AI with Slack Tools (NEW)

**Objective:** Enable AI tools in Meeting Service to access Slack data via Communication Service internal API

### Overview

Phase 8 consolidates all AI processing into Meeting Service while exposing Slack data access through a secure internal API. This allows the homepage AI (and future AI-powered features) to access Slack conversations, search messages, and send notifications without duplicating AI logic across services.

### Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                  Desktop App / Homepage AI                       │
└─────────────────────────────────────────────────────────────────┘
                            ↓ User chat
┌─────────────────────────────────────────────────────────────────┐
│                      Meeting Service                             │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ ChatService (AI with Tools)                               │  │
│  │  • Calendar tools                                          │  │
│  │  • Task tools                                              │  │
│  │  • Email tools                                             │  │
│  │  • 8 NEW Slack tools ←─────────────────┐                  │  │
│  └────────────────────────────────────────│───────────────────┘  │
│                                            │                       │
│  ┌───────────────────────────────────────│────────────────────┐  │
│  │ CommunicationServiceClient            │                    │  │
│  │  HTTP calls with x-internal-service-key                   │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                            ↓ HTTP (internal)
┌─────────────────────────────────────────────────────────────────┐
│                   Communication Service                          │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ InternalServiceGuard                                       │  │
│  │  • Validates x-internal-service-key header                │  │
│  │  • Requires x-organization-id header                      │  │
│  └───────────────────────────────────────────────────────────┘  │
│                            ↓                                     │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ SlackInternalController (8 endpoints)                     │  │
│  │  GET  /internal/slack/conversations                       │  │
│  │  GET  /internal/slack/search                              │  │
│  │  GET  /internal/slack/channels                            │  │
│  │  GET  /internal/slack/channels/:id                        │  │
│  │  GET  /internal/slack/users                               │  │
│  │  GET  /internal/slack/users/:id                           │  │
│  │  GET  /internal/slack/threads/:channelId/:threadTs        │  │
│  │  POST /internal/slack/messages                            │  │
│  └───────────────────────────────────────────────────────────┘  │
│                            ↓                                     │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ SlackInternalService                                      │  │
│  │  • Calls SlackApiService                                  │  │
│  │  • Enriches messages with user names                      │  │
│  │  • Returns user-friendly error messages                   │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                            ↓ Slack API
┌─────────────────────────────────────────────────────────────────┐
│                         Slack                                    │
└─────────────────────────────────────────────────────────────────┘
```

### Files Created

#### Communication Service

| File                                                   | Purpose                                 |
| ------------------------------------------------------ | --------------------------------------- |
| `src/common/guards/internal-service.guard.ts`          | Service-to-service authentication guard |
| `src/slack/internal/slack-internal.service.ts`         | Business logic for internal Slack API   |
| `src/slack/internal/slack-internal.controller.ts`      | REST endpoints for internal Slack API   |
| `src/slack/internal/index.ts`                          | Public exports                          |
| `src/common/guards/internal-service.guard.spec.ts`     | Guard unit tests                        |
| `src/slack/internal/slack-internal.service.spec.ts`    | Service unit tests                      |
| `src/slack/internal/slack-internal.controller.spec.ts` | Controller unit tests                   |

#### Meeting Service

| File                                                 | Purpose                               |
| ---------------------------------------------------- | ------------------------------------- |
| `src/common/clients/communication-service.client.ts` | HTTP client for Communication Service |
| `src/common/clients/index.ts`                        | Public exports                        |

### Files Modified

#### Communication Service

| File                                     | Changes                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/slack/slack.types.ts`               | Added `SlackChannelInfo`, `SlackMessage`, `SlackSearchResult` types                                                          |
| `src/slack/slack-api.service.ts`         | Added `getConversationMessages`, `getThreadReplies`, `getChannelInfo`, `searchMessages`, `listDirectMessageChannels` methods |
| `src/common/guards/index.ts`             | Export `InternalServiceGuard`                                                                                                |
| `src/slack/slack.module.ts`              | Register `SlackInternalController`, `SlackInternalService`                                                                   |
| `src/slack/agent/slack-agent.service.ts` | Added Slack tool status messages and contextual prompts                                                                      |

#### Meeting Service

| File                       | Changes                                      |
| -------------------------- | -------------------------------------------- |
| `src/common/index.ts`      | Export clients module                        |
| `src/chat/chat.module.ts`  | Register `CommunicationServiceClient`        |
| `src/chat/chat.service.ts` | Added 8 Slack tools to `buildTools()` method |

### Internal API Endpoints

All endpoints require:

- `x-internal-service-key` header (matches `INTERNAL_SERVICE_KEY` env var)
- `x-organization-id` header (data scoping)

| Endpoint                                       | Method | Description                      |
| ---------------------------------------------- | ------ | -------------------------------- |
| `/internal/slack/conversations`                | GET    | Get messages from channel/DM     |
| `/internal/slack/search`                       | GET    | Search messages across workspace |
| `/internal/slack/channels`                     | GET    | List accessible channels         |
| `/internal/slack/channels/:channelId`          | GET    | Get channel details              |
| `/internal/slack/users`                        | GET    | List workspace users             |
| `/internal/slack/users/:userId`                | GET    | Get user details                 |
| `/internal/slack/threads/:channelId/:threadTs` | GET    | Get thread replies               |
| `/internal/slack/messages`                     | POST   | Send message to channel/DM       |

### Slack Tools in Meeting Service

| Tool                    | Description                                       |
| ----------------------- | ------------------------------------------------- |
| `getSlackConversations` | Get recent messages from a Slack channel or DM    |
| `searchSlackMessages`   | Search for messages containing specific text      |
| `listSlackChannels`     | List all Slack channels the user has access to    |
| `getSlackChannelInfo`   | Get detailed information about a specific channel |
| `listSlackUsers`        | List all users in the Slack workspace             |
| `getSlackUserInfo`      | Get detailed information about a specific user    |
| `getSlackThreadReplies` | Get all replies in a Slack thread                 |
| `sendSlackMessage`      | Send a message to a Slack channel or DM           |

### TypeScript Types

```typescript
// Internal API response types
interface SlackConversationsResult {
  type: 'slack_conversations';
  channelId: string;
  channelName?: string;
  messages: SlackMessage[];
  hasMore: boolean;
  error?: string;
}

interface SlackSearchMessagesResult {
  type: 'slack_search';
  query: string;
  messages: SlackMessage[];
  total: number;
  error?: string;
}

interface SlackChannelsResult {
  type: 'slack_channels';
  channels: SlackChannel[];
  error?: string;
}

interface SlackChannelInfoResult {
  type: 'slack_channel_info';
  channel: SlackChannelInfo | null;
  error?: string;
}

interface SlackUsersResult {
  type: 'slack_users';
  users: SlackUser[];
  error?: string;
}

interface SlackUserInfoResult {
  type: 'slack_user_info';
  user: SlackUser | null;
  error?: string;
}

interface SlackThreadRepliesResult {
  type: 'slack_thread_replies';
  channelId: string;
  threadTs: string;
  messages: SlackMessage[];
  error?: string;
}

interface SlackSendMessageResult {
  type: 'slack_send_message';
  success: boolean;
  channelId: string;
  messageTs?: string;
  error?: string;
}
```

### Environment Variables

```bash
# Communication Service
INTERNAL_SERVICE_KEY=       # Shared secret for service-to-service auth
                            # If not set, allows all requests (dev mode)

# Meeting Service
COMMUNICATION_SERVICE_URL=  # URL of Communication Service (default: http://localhost:3003)
INTERNAL_SERVICE_KEY=       # Same shared secret for making requests
```

### Security

- **Service-to-service authentication**: Uses `x-internal-service-key` header with shared secret
- **Organization scoping**: All requests require `x-organization-id` header
- **Dev mode**: If `INTERNAL_SERVICE_KEY` is not set, guard allows all requests (with warning log)
- **Input validation**: All endpoints validate parameters with appropriate error messages

### Error Handling

The internal API returns user-friendly error messages:

| Error              | Message                                                       |
| ------------------ | ------------------------------------------------------------- |
| No Slack workspace | "Slack is not connected. Please connect Slack in Settings."   |
| Channel not found  | "Channel not found or bot does not have access."              |
| User not found     | "User not found."                                             |
| Not in channel     | "Bot is not a member of this channel."                        |
| Missing scope      | "Missing required Slack permissions. Please reconnect Slack." |

`/api/slack/status` and `/internal/slack/status` now also report additive channel-read capabilities:

- `canReadPublicChannels`
- `canReadPrivateChannels`
- `warnings`

Private channel listing depends on the bot-token `groups:read` scope. If that scope was added after a workspace first installed the app, the workspace must reinstall Slack before private channel access becomes available.

### Testing

Run tests:

```bash
# Communication Service
bun test internal-service.guard
bun test slack-internal.service
bun test slack-internal.controller
```

### Usage Example

Homepage AI conversation:

```
User: "What happened in #engineering today?"

AI: [Uses getSlackConversations tool]
    [Gets messages from #engineering channel]
    [Summarizes key discussions]

Response: "In #engineering today, the team discussed the new API design.
John shared the architecture diagram, and Sarah raised concerns about
rate limiting. Mike is working on a proof of concept due Friday."

Suggested: "Show more details" | "Search for specific topic" | "What about #product?"
```

---

## References

- [Slack Events API](https://api.slack.com/apis/connections/events-api)
- [Slack Slash Commands](https://api.slack.com/interactivity/slash-commands)
- [Slack Block Kit](https://api.slack.com/block-kit)
- [Slack Request Signing](https://api.slack.com/authentication/verifying-requests-from-slack)
- [Slack AI Apps & Assistants](https://api.slack.com/docs/agents-assistants-getting-started)
- [Inngest Documentation](https://www.inngest.com/docs)
