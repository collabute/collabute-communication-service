# Microsoft Teams App Provisioning

Manual steps to provision the Collabute Teams integration in Azure. Execute once per environment (dev / prod).

## 1. Entra App Registration

1. Azure Portal → Microsoft Entra ID → App registrations → **New registration**.
2. Name: `Collabute Teams` (suffix `-dev` for dev).
3. Supported account types: **Accounts in any organizational directory (Multitenant)**.
4. Register. Copy the **Application (client) ID** → this is `TEAMS_APP_ID`.
5. Certificates & secrets → **New client secret** → copy value → `TEAMS_APP_SECRET`.

## 2. Azure Bot Service

1. Azure Portal → Create resource → **Azure Bot**.
2. Type of App: **Single Tenant**, and pick *Use existing app registration* with the app ID from step 1.
3. Configuration → **Messaging endpoint**:
   `https://<GATEWAY_PUBLIC_URL>/api/teams/webhook`
4. Channels → add **Microsoft Teams** channel.

## 3. Graph Application Permissions (admin consent)

Entra app → API permissions → Add → Microsoft Graph → **Application permissions**:

| Permission | Purpose |
|---|---|
| `ChannelMessage.Read.All` | Channel history + search for AI tools |
| `Team.ReadBasic.All` | List teams in tenant |
| `Channel.ReadBasic.All` | List channels |
| `User.Read.All` | Resolve users / participant matching |

Grant **admin consent**. For customer tenants, consent is collected during org connect via the admin-consent URL:

```
https://login.microsoftonline.com/organizations/adminconsent?client_id=<TEAMS_APP_ID>&redirect_uri=https://<GATEWAY_PUBLIC_URL>/api/teams/oauth/callback&state=<signed-state>
```

(The communication service builds this URL — see `GET /teams/connect`.)

## 4. Teams App Package

Values are injected from env at build time (`manifest.template.json` → `dist/`).

1. Set per-environment vars in `.env.development`, `.env.staging`, or `.env.production`:

```
TEAMS_APP_ID=<entra app id>
API_GATEWAY_URL=https://<gateway-host>          # used when TEAMS_GATEWAY_DOMAIN is unset
TEAMS_GATEWAY_DOMAIN=<gateway-host>             # optional override; hostname only, no https://
```

2. Add `teams-app/color.png` (192x192) and `teams-app/outline.png` (32x32) icons.
3. Build the zip for the target environment:

```bash
pnpm run teams:package:dev       # uses .env.development
pnpm run teams:package:staging   # uses .env.staging
pnpm run teams:package:prod      # uses .env.production
```

Output: `teams-app/dist/collabute-teams.zip` (upload/sideload this file).

## 5. Distribution

| Environment | Method |
|---|---|
| Dev | Teams → Apps → Manage your apps → **Upload a custom app** (sideload) |
| Staging / Prod | Teams Admin Center → Teams apps → Manage apps → **Upload new app** (org catalog) |

RSC permissions are consented by the **team owner at install time** (no tenant admin needed for real-time channel reads in installed teams). Graph application permissions (step 3) still need tenant admin consent for history/search.

## 6. Environment variables

Set for collabute-communication-service in AWS SSM Parameter Store at `/collabute/<prod|dev>/communication/<KEY>`, then redeploy the service:

```
TEAMS_APP_ID=<entra app id>
TEAMS_APP_SECRET=<client secret>
# Chat SDK rollout is controlled in PostHog (flag: teams-chat-sdk, org group).
# Set TEAMS_CHAT_SDK_FORCE_DISABLED=true only for emergency off.
TEAMS_SUCCESS_REDIRECT_URI=collabute://open?integration=teams
```

The gateway needs no new secrets (it proxies `/api/teams*`).
