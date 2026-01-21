# Collabute Communication Service

## Project Overview

This service handles notifications and Slack integration for the Collabute platform.

## Microservice Architecture

All services are located in `/Users/behroozshahabedin/Documents/builds/`:

| Service                   | Directory                           | Description                                     |
| ------------------------- | ----------------------------------- | ----------------------------------------------- |
| **API Gateway**           | `collabute-gateway`                 | Auth, session management, request routing       |
| **Meeting Service**       | `collabute-meeting-service`         | Meetings, audio, transcription, calendar        |
| **Task Service**          | `collabute-task-management-service` | Task management, Linear integration             |
| **Communication Service** | `collabute-communication-service`   | Notifications, Slack integration (THIS SERVICE) |
| **Desktop App**           | `collabute-desktop`                 | macOS Electron app for recording                |

## Database Schema Management

**IMPORTANT: This service does NOT manage database migrations.**

### Rules

1. **Schema source of truth is `collabute-gateway`** - All migrations run from gateway
2. **This service has schema copies** - For type safety and ORM usage only
3. **Never run `drizzle-kit push` from this service**
4. **Shared database** - Connects to the same PostgreSQL database (`collabute`)

### Adding New Tables

1. **Go to `collabute-gateway`** and add/edit schema there
2. Run `bun drizzle-kit push` from gateway
3. Copy the schema file to this service's `src/database/schema/`
4. Update `src/database/schema/index.ts` to export new schema

## Tech Stack

- **Framework**: NestJS
- **Database**: PostgreSQL with Drizzle ORM
- **Integration**: Slack API
- **Package Manager**: bun

## Common Commands

```bash
bun install          # Install dependencies
bun run dev          # Start development server
bun run build        # Build for production
bun drizzle-kit studio # Open Drizzle Studio (read-only)
```
