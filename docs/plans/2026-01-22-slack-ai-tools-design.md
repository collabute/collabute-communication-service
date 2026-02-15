# Slack AI Tools Design

## Overview

Add 8 Slack tools to the unified AI in Meeting Service, allowing users to query Slack data from both the desktop homepage and Slack DMs.

## Architecture

```
User (Homepage/Slack)
        │
        ▼
Meeting Service (AI Hub)
   - 8 new Slack tools
        │ HTTP calls
        ▼
Communication Service (Internal API)
   - /internal/slack/* endpoints
   - Uses SlackApiService
        │
        ▼
     Slack API
```

## Tools

| Tool                    | Parameters                                               | Description                     |
| ----------------------- | -------------------------------------------------------- | ------------------------------- |
| `getSlackConversations` | `channelId?: string`, `limit?: number`                   | Recent messages from channel/DM |
| `searchSlackMessages`   | `query: string`, `channelId?: string`, `limit?: number`  | Full-text search                |
| `sendSlackMessage`      | `channelId: string`, `text: string`, `threadTs?: string` | Post message                    |
| `listSlackChannels`     | `includePrivate?: boolean`                               | Channels user can access        |
| `listSlackUsers`        | `limit?: number`                                         | Workspace members               |
| `getSlackUserInfo`      | `userId: string`                                         | User profile                    |
| `getSlackChannelInfo`   | `channelId: string`                                      | Channel metadata                |
| `getSlackThreadReplies` | `channelId: string`, `threadTs: string`                  | Thread replies                  |

## Internal API Endpoints

| Endpoint                               | Method | Description                  |
| -------------------------------------- | ------ | ---------------------------- |
| `/internal/slack/conversations`        | GET    | Get messages from channel/DM |
| `/internal/slack/search`               | GET    | Search messages              |
| `/internal/slack/channels`             | GET    | List channels                |
| `/internal/slack/channels/:id`         | GET    | Get channel details          |
| `/internal/slack/users`                | GET    | List users                   |
| `/internal/slack/users/:id`            | GET    | Get user details             |
| `/internal/slack/threads/:channel/:ts` | GET    | Get thread replies           |
| `/internal/slack/messages`             | POST   | Send message                 |

## Files Changed

### Communication Service

- `src/slack/internal/slack-internal.controller.ts` (new)
- `src/slack/internal/slack-internal.service.ts` (new)
- `src/slack/internal/index.ts` (new)
- `src/slack/slack-api.service.ts` (modified)
- `src/slack/slack.module.ts` (modified)

### Meeting Service

- `src/common/clients/communication-service.client.ts` (new)
- `src/common/clients/index.ts` (modified)
- `src/common/common.module.ts` (modified)
- `src/chat/chat.service.ts` (modified)
- `src/chat/chat.module.ts` (modified)
