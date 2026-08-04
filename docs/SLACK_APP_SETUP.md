# Slack App Setup Guide

Complete guide to configure your Slack app for Collabute integration.

---

## Prerequisites

- Slack workspace with admin access
- Communication service deployed and accessible via public URL
- Environment variables configured (see Step 6)

---

## Step 1: Create Slack App

1. Go to [api.slack.com/apps](https://api.slack.com/apps)
2. Click **Create New App**
3. Select **From scratch**
4. Enter:
   - **App Name:** `Collabute`
   - **Workspace:** Select your workspace
5. Click **Create App**

---

## Step 2: Configure OAuth & Permissions

Navigate to **OAuth & Permissions** in the sidebar.

### Bot Token Scopes

Add these scopes under **Scopes > Bot Token Scopes**:

```
# Core messaging
chat:write
chat:write.public

# Channel & user info
channels:read
groups:read
users:read
users:read.email

# Reactions
reactions:read
reactions:write

# Commands & shortcuts
commands

# Direct messages
im:read
im:write
im:history

# Multi-party direct messages
mpim:read
mpim:write

# App mentions
app_mentions:read

# AI Agent (Phase 7)
assistant:write
```

### Redirect URLs

Add your OAuth redirect URL (this is your **gateway** URL, not the communication service directly):

```
https://api.collabute.com/api/slack/oauth/callback
```

For local development (gateway runs on port 3000):

```
http://localhost:3000/api/slack/oauth/callback
```

---

## Step 3: Configure Event Subscriptions

Navigate to **Event Subscriptions** in the sidebar.

1. Toggle **Enable Events** to ON

2. Set **Request URL**:

   ```
   https://your-domain.com/api/slack/events
   ```

   Slack will send a challenge request - your server must respond correctly.

3. Under **Subscribe to bot events**, add:

   ```
   # Reactions
   reaction_added
   reaction_removed

   # Messages
   message.channels
   message.groups
   message.im
   message.mpim

   # App events
   app_mention
   app_uninstalled
   tokens_revoked

   # AI Agent (Phase 7)
   assistant_thread_started
   assistant_thread_context_changed
   ```

4. Click **Save Changes**

---

## Step 4: Configure Slash Commands

Navigate to **Slash Commands** in the sidebar.

Click **Create New Command** for each:

### /collabute

```
Command:         /collabute
Request URL:     https://your-domain.com/api/slack/commands
Short Description: Collabute commands - tasks, standup, help
Usage Hint:      [tasks|task|standup|help]
```

---

## Step 5: Configure Interactivity & Shortcuts

Navigate to **Interactivity & Shortcuts** in the sidebar.

1. Toggle **Interactivity** to ON

2. Set **Request URL**:

   ```
   https://your-domain.com/api/slack/interactive
   ```

3. Under **Shortcuts**, click **Create New Shortcut**:

### Create Task (Message Shortcut)

```
Name:           Create Task
Short Description: Create a task from this message
Callback ID:    create_task_from_message
Type:           On messages
```

4. Click **Save Changes**

---

## Step 6: Enable AI Agent Mode (Phase 7)

Navigate to **App Home** in the sidebar.

1. Scroll to **Show Tabs**
2. Enable **Messages Tab**
3. Check **Allow users to send Slash commands and messages from the messages tab**

### Enable Agents & Assistants

1. In App Home, find **Agents & Assistants** section
2. Toggle **Enable Agents & Assistants** to ON

This makes your app appear in the "Agents & AI Apps" section of Slack's sidebar.

---

## Step 7: App Home Configuration

Navigate to **App Home** in the sidebar.

1. Set **Bot Name**: `Collabute`
2. Set **Default Username**: `collabute`
3. Enable **Home Tab** (optional - for future dashboard)
4. Enable **Messages Tab** (required for AI Agent)

---

## Step 8: Install App to Workspace

Navigate to **Install App** in the sidebar.

1. Click **Install to Workspace**
2. Review permissions and click **Allow**
3. Copy the **Bot User OAuth Token** (starts with `xoxb-`)

---

## Step 9: Get App Credentials

Navigate to **Basic Information** in the sidebar.

Copy these values:

- **Client ID**
- **Client Secret**
- **Signing Secret**

---

## Step 10: Configure Environment Variables

Add these to your communication service `.env`:

```env
# Slack App Credentials
SLACK_CLIENT_ID=your-client-id
SLACK_CLIENT_SECRET=your-client-secret
SLACK_SIGNING_SECRET=your-signing-secret

# Gateway URL (used for OAuth redirect - all traffic goes through gateway)
# The OAuth redirect URI is constructed as: {API_GATEWAY_URL}/api/slack/oauth/callback
API_GATEWAY_URL=https://api.collabute.com

# For local development:
# API_GATEWAY_URL=http://localhost:3000

# Optional: Default bot token for testing (not recommended for production)
# SLACK_BOT_TOKEN=xoxb-your-bot-token
```

---

## Step 11: Verify Webhook Endpoints

Test that your endpoints are responding:

### Health Check

```bash
curl https://your-domain.com/api/slack/events \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{"type": "url_verification", "challenge": "test123"}'

# Should return: test123
```

### Signature Verification

Your server should verify the `x-slack-signature` header on all requests.

---

## Step 12: Connect Workspace via OAuth

1. Navigate to your app's OAuth connect URL:

   ```
   https://your-domain.com/api/slack/oauth/connect?organizationId=YOUR_ORG_ID
   ```

2. Click **Allow** to authorize the app

3. You'll be redirected back with a success message

4. Verify the connection:
   ```bash
   curl https://your-domain.com/api/slack/status \
     -H "Authorization: Bearer YOUR_AUTH_TOKEN"
   ```

5. Inspect the response capabilities:
   - `capabilities.canReadPrivateChannels=true` means private channel listing is available
   - `capabilities.canReadPrivateChannels=false` means the install is limited to public channels
   - `warnings` explains any degraded access without marking Slack disconnected

6. If you add or change bot scopes later, reinstall the Slack app for existing workspaces.
   Existing installs keep using the scopes granted at the time they were authorized.

---

## Endpoint Reference

| Endpoint                    | Method | Purpose                       |
| --------------------------- | ------ | ----------------------------- |
| `/api/slack/oauth/connect`  | GET    | Initiate OAuth flow           |
| `/api/slack/oauth/callback` | GET    | OAuth callback                |
| `/api/slack/events`         | POST   | Receive Slack events          |
| `/api/slack/commands`       | POST   | Handle slash commands         |
| `/api/slack/interactive`    | POST   | Handle interactive components |
| `/api/slack/status`         | GET    | Check connection status and channel-read capabilities |

---

## Testing the Integration

### 1. Test Slash Command

In Slack, type:

```
/collabute help
```

Should show available commands.

### 2. Test Reaction

React to any message with an emoji. Check your server logs for the `reaction_added` event.

### 3. Test AI Agent (Phase 7)

1. Click on "Collabute" in Agents & AI Apps section
2. Type "Hello"
3. Should receive a greeting response with suggested prompts

### 4. Test Message Shortcut

1. Hover over any message
2. Click the three dots (...)
3. Select "Create Task"
4. Modal should appear

---

## Troubleshooting

### "url_verification" failing

- Ensure your server responds with the `challenge` value
- Check that the endpoint is publicly accessible
- Verify no authentication is required for this endpoint

### Signature verification failing

- Ensure `SLACK_SIGNING_SECRET` is correct
- Check that raw request body is used for verification (not parsed JSON)
- Verify timestamp is within 5 minutes

### OAuth flow failing

- Verify `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`
- Check redirect URI matches exactly (including trailing slash)
- Ensure all required scopes are added
- Reinstall the app after adding scopes; Slack does not retroactively expand older installs

### Private channels missing from channel picker

- `groups:read` is required as a bot-token scope for private channel listing
- Check `/api/slack/status` for `capabilities.canReadPrivateChannels`
- If `warnings` reports public-only access, reinstall the app for that workspace

### AI Agent not appearing

- Verify "Agents & Assistants" is enabled in App Home
- Check `assistant:write` scope is added
- Ensure `assistant_thread_started` event is subscribed

### Events not received

- Verify Event Subscriptions URL is correct
- Check that bot events are subscribed
- Look for errors in Slack's Event Subscriptions page

---

## App Manifest (Optional)

You can also configure your app using a manifest. Go to **App Manifest** and paste:

```yaml
display_information:
  name: Collabute
  description: Meeting and task management assistant
  background_color: '#4A154B'

features:
  bot_user:
    display_name: Collabute
    always_online: true
  shortcuts:
    - name: Create Task
      type: message
      callback_id: create_task_from_message
      description: Create a task from this message
  slash_commands:
    - command: /collabute
      url: https://your-domain.com/api/slack/commands
      description: Collabute commands
      usage_hint: '[tasks|task|standup|help]'
      should_escape: false

oauth_config:
  redirect_urls:
    - https://your-domain.com/api/slack/oauth/callback
  scopes:
    bot:
      - chat:write
      - chat:write.public
      - channels:read
      - groups:read
      - users:read
      - users:read.email
      - reactions:read
      - reactions:write
      - commands
      - im:read
      - im:write
      - im:history
      - mpim:read
      - mpim:write
      - app_mentions:read
      - assistant:write

settings:
  event_subscriptions:
    request_url: https://your-domain.com/api/slack/events
    bot_events:
      - reaction_added
      - reaction_removed
      - message.channels
      - message.groups
      - message.im
      - message.mpim
      - app_mention
      - app_uninstalled
      - tokens_revoked
      - assistant_thread_started
      - assistant_thread_context_changed
  interactivity:
    is_enabled: true
    request_url: https://your-domain.com/api/slack/interactive
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

Replace `your-domain.com` with your actual domain.

---

## Next Steps

After setup is complete:

1. **Test all features** using the testing section above
2. **Monitor logs** for any errors during initial usage
3. **Configure AI** by setting `OPENROUTER_API_KEY` for enhanced intent parsing
4. **Set up cross-service integration** for meeting and task queries

---

## Support

For issues:

- Check server logs for detailed error messages
- Review Slack's [API documentation](https://api.slack.com/docs)
- Check the [Slack Apps Event Subscriptions](https://api.slack.com/apps) page for delivery failures
