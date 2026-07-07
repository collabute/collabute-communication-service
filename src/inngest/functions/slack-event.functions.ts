import { eq, and, desc } from 'drizzle-orm';
import { inngest } from '../inngest.client';
import { INNGEST_EVENTS } from '../inngest.types';
import { getDb, schema } from '../db';
import { InboxClient } from '../../common/clients/inbox.client';
import { buildSlackTokensRevokedNotification } from './slack-tokens-revoked-notification';

const {
  slackMessageThreads,
  slackMessageBuffer,
  slackSuggestions,
  slackWorkspaces,
  slackIdentities,
} = schema;

const taskServiceUrl = process.env.TASK_SERVICE_URL ?? 'http://localhost:3004';
const internalKey = process.env.INTERNAL_SERVICE_KEY;

// This module has no NestJS DI (plain exported Inngest functions), so
// InboxClient is instantiated directly as a module-level singleton, the same
// way `taskServiceUrl`/`internalKey` above are derived straight from
// `process.env` rather than through a NestJS-provided ConfigService.
const inboxClient = new InboxClient({
  get: (key: string) => process.env[key],
} as never);

const FETCH_TIMEOUT_MS = 5000;

/**
 * fetch wrapper with an AbortController timeout so outbound calls to the task
 * service / Slack cannot hang an Inngest step indefinitely.
 */
async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildInternalHeaders(
  organizationId: string,
  userId?: string,
): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-organization-id': organizationId,
    ...(userId && { 'x-user-id': userId }),
    ...(internalKey && { 'x-internal-service-key': internalKey }),
  };
}

function scoreBlockerSignal(text: string): number {
  const normalized = text.toLowerCase();
  let score = 0;
  const keywords = [
    'blocked',
    'blocker',
    'stuck',
    'cannot',
    "can't",
    'failing',
    'failure',
    'dependency',
    'escalate',
  ];

  for (const keyword of keywords) {
    if (normalized.includes(keyword)) {
      score += 0.12;
    }
  }

  if (/\b(asap|urgent|critical)\b/.test(normalized)) {
    score += 0.2;
  }

  if (/\b(ship|release|deploy|deadline)\b/.test(normalized)) {
    score += 0.15;
  }

  return Math.min(score, 1);
}

// Handler for reaction_added events
export const handleSlackReactionAdded = inngest.createFunction(
  { id: 'slack-reaction-added' },
  { event: INNGEST_EVENTS.SLACK_REACTION_ADDED },
  async ({ event, logger }) => {
    const { teamId, event: reactionEvent } = event.data;
    const db = getDb();

    logger.info('Processing reaction_added event', {
      teamId,
      reaction: reactionEvent.reaction,
      channel: reactionEvent.item.channel,
      messageTs: reactionEvent.item.ts,
    });

    // Find workspace by teamId
    const [workspace] = await db
      .select({
        id: slackWorkspaces.id,
        organizationId: slackWorkspaces.organizationId,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    if (!workspace) {
      logger.warn('Workspace not found for reaction event', { teamId });
      return { processed: false, reason: 'Workspace not found' };
    }

    // Look up message in slackMessageThreads
    const [thread] = await db
      .select()
      .from(slackMessageThreads)
      .where(
        and(
          eq(slackMessageThreads.workspaceId, workspace.id),
          eq(slackMessageThreads.channelId, reactionEvent.item.channel),
          eq(slackMessageThreads.messageTs, reactionEvent.item.ts),
        ),
      )
      .limit(1);

    if (!thread) {
      logger.debug('Message not tracked for reactions', {
        channel: reactionEvent.item.channel,
        messageTs: reactionEvent.item.ts,
      });
      return { processed: false, reason: 'Message not tracked' };
    }

    logger.info('Reaction added to tracked message', {
      reaction: reactionEvent.reaction,
      taskId: thread.taskId,
      meetingId: thread.meetingId,
    });

    // Sync reaction as label/tag to associated task
    if (thread.taskId) {
      try {
        await fetchWithTimeout(`${taskServiceUrl}/external-tasks/${thread.taskId}/labels`, {
          method: 'POST',
          headers: buildInternalHeaders(workspace.organizationId),
          body: JSON.stringify({
            label: `reaction:${reactionEvent.reaction}`,
            source: 'slack',
          }),
        });
        logger.info(`Synced reaction :${reactionEvent.reaction}: to task ${thread.taskId}`);
      } catch (error) {
        logger.warn('Failed to sync reaction to task', {
          taskId: thread.taskId,
          error: error instanceof Error ? error.message : 'Unknown',
        });
      }
    }

    return { processed: true, taskId: thread.taskId };
  },
);

// Handler for reaction_removed events
export const handleSlackReactionRemoved = inngest.createFunction(
  { id: 'slack-reaction-removed' },
  { event: INNGEST_EVENTS.SLACK_REACTION_REMOVED },
  async ({ event, logger }) => {
    const { teamId, event: reactionEvent } = event.data;
    const db = getDb();

    logger.info('Processing reaction_removed event', {
      teamId,
      reaction: reactionEvent.reaction,
      channel: reactionEvent.item.channel,
      messageTs: reactionEvent.item.ts,
    });

    // Find workspace by teamId
    const [workspace] = await db
      .select({
        id: slackWorkspaces.id,
        organizationId: slackWorkspaces.organizationId,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    if (!workspace) {
      return { processed: false, reason: 'Workspace not found' };
    }

    // Look up message in slackMessageThreads
    const [thread] = await db
      .select()
      .from(slackMessageThreads)
      .where(
        and(
          eq(slackMessageThreads.workspaceId, workspace.id),
          eq(slackMessageThreads.channelId, reactionEvent.item.channel),
          eq(slackMessageThreads.messageTs, reactionEvent.item.ts),
        ),
      )
      .limit(1);

    if (!thread) {
      return { processed: false, reason: 'Message not tracked' };
    }

    logger.info('Reaction removed from tracked message', {
      reaction: reactionEvent.reaction,
      taskId: thread.taskId,
    });

    // Remove reaction label from associated task
    if (thread.taskId) {
      try {
        await fetchWithTimeout(`${taskServiceUrl}/external-tasks/${thread.taskId}/labels`, {
          method: 'DELETE',
          headers: buildInternalHeaders(workspace.organizationId),
          body: JSON.stringify({
            label: `reaction:${reactionEvent.reaction}`,
            source: 'slack',
          }),
        });
        logger.info(`Removed reaction :${reactionEvent.reaction}: from task ${thread.taskId}`);
      } catch (error) {
        logger.warn('Failed to remove reaction from task', {
          taskId: thread.taskId,
          error: error instanceof Error ? error.message : 'Unknown',
        });
      }
    }

    return { processed: true, taskId: thread.taskId };
  },
);

/** Strip bot mention tag and extract command + args from mention text */
function parseMentionCommand(text: string): { command: string; args: string } {
  // Remove the <@BOT_ID> mention prefix
  const stripped = text.replace(/<@[A-Z0-9]+>/g, '').trim();
  const [command = '', ...rest] = stripped.split(/\s+/);
  return { command: command.toLowerCase(), args: rest.join(' ') };
}

// Handler for app_mention events
export const handleSlackAppMention = inngest.createFunction(
  { id: 'slack-app-mention' },
  { event: INNGEST_EVENTS.SLACK_APP_MENTION },
  async ({ event, logger }) => {
    const { teamId, event: mentionEvent } = event.data;
    const db = getDb();

    logger.info('Processing app_mention event', {
      teamId,
      user: mentionEvent.user,
      channel: mentionEvent.channel,
      text: mentionEvent.text,
    });

    const [workspace] = await db
      .select({ id: slackWorkspaces.id, organizationId: slackWorkspaces.organizationId })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    if (!workspace) {
      logger.warn('Workspace not found for mention event', { teamId });
      return { processed: false, reason: 'Workspace not found' };
    }

    const { command, args } = parseMentionCommand(mentionEvent.text);
    const threadTs = mentionEvent.thread_ts ?? mentionEvent.ts;

    logger.info('Parsed mention command', { command, args });

    let responseText: string;

    switch (command) {
      case 'status': {
        // Fetch task status summary from Task Service
        try {
          const response = await fetchWithTimeout(
            `${taskServiceUrl}/external-tasks/summary`,
            { headers: buildInternalHeaders(workspace.organizationId) },
          );
          if (response.ok) {
            const summary = (await response.json()) as { total: number; open: number; completed: number };
            responseText = `*Task Summary*\nTotal: ${summary.total} | Open: ${summary.open} | Completed: ${summary.completed}`;
          } else {
            responseText = 'Could not fetch task status. Please try again later.';
          }
        } catch {
          responseText = 'Could not reach the task service. Please try again later.';
        }
        break;
      }

      case 'link': {
        // Link a task to the current thread: @bot link TASK-123
        if (!args) {
          responseText = 'Usage: `@collabute link <task-id>`';
          break;
        }

        const taskId = args.trim();
        try {
          const response = await fetchWithTimeout(
            `${taskServiceUrl}/external-tasks/${taskId}/thread`,
            {
              method: 'POST',
              headers: buildInternalHeaders(workspace.organizationId),
              body: JSON.stringify({
                channelId: mentionEvent.channel,
                threadTs,
                source: 'slack',
              }),
            },
          );
          responseText = response.ok
            ? `Linked task \`${taskId}\` to this thread.`
            : `Could not link task \`${taskId}\`. Verify the task ID and try again.`;
        } catch {
          responseText = 'Could not reach the task service. Please try again later.';
        }
        break;
      }

      case 'help':
      default: {
        responseText = [
          '*Available commands:*',
          '`@collabute status` — View task summary',
          '`@collabute link <task-id>` — Link a task to this thread',
          '`@collabute help` — Show this help message',
        ].join('\n');
        break;
      }
    }

    // Fetch access token only when needed for Slack API call
    const [tokenRow] = await db
      .select({ accessToken: slackWorkspaces.accessToken })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.id, workspace.id))
      .limit(1);

    // Post response back to the channel/thread
    try {
      await fetchWithTimeout('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenRow.accessToken}`,
        },
        body: JSON.stringify({
          channel: mentionEvent.channel,
          thread_ts: threadTs,
          text: responseText,
        }),
      });
    } catch (error) {
      logger.warn('Failed to post mention response', {
        error: error instanceof Error ? error.message : 'Unknown',
      });
    }

    return { processed: true, command };
  },
);

// Handler for message events (thread replies + direct responses in tracked channels/DMs)
export const handleSlackMessage = inngest.createFunction(
  { id: 'slack-message-received' },
  { event: INNGEST_EVENTS.SLACK_MESSAGE_RECEIVED },
  async ({ event, logger }) => {
    const { teamId, event: messageEvent } = event.data;
    const db = getDb();

    // Skip bot messages and subtypes (edits, deletes, etc.)
    if (messageEvent.subtype || !messageEvent.user) {
      return { processed: false, reason: 'Bot message or subtype' };
    }

    logger.info('Processing message reply signal', {
      teamId,
      channel: messageEvent.channel,
      threadTs: messageEvent.thread_ts,
      user: messageEvent.user,
    });

    // Find workspace by teamId
    const [workspace] = await db
      .select({
        id: slackWorkspaces.id,
        organizationId: slackWorkspaces.organizationId,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    if (!workspace) {
      logger.warn('Workspace not found for message event', { teamId });
      return { processed: false, reason: 'Workspace not found' };
    }

    let thread: typeof slackMessageThreads.$inferSelect | null = null;
    if (messageEvent.thread_ts) {
      // Thread reply: thread_ts points to the parent message timestamp.
      const [exactThread] = await db
        .select()
        .from(slackMessageThreads)
        .where(
          and(
            eq(slackMessageThreads.workspaceId, workspace.id),
            eq(slackMessageThreads.channelId, messageEvent.channel),
            eq(slackMessageThreads.messageTs, messageEvent.thread_ts),
          ),
        )
        .limit(1);
      thread = exactThread ?? null;
    } else {
      // Only apply non-thread fallback for direct messages. In channels, unrelated
      // chatter would otherwise be misclassified as a reply signal.
      if (!messageEvent.channel.startsWith('D')) {
        return { processed: false, reason: 'Not a thread reply' };
      }

      // Non-thread message in a DM: associate to most recent tracked outbound
      // message in the same DM before this message timestamp.
      const candidates = await db
        .select()
        .from(slackMessageThreads)
        .where(
          and(
            eq(slackMessageThreads.workspaceId, workspace.id),
            eq(slackMessageThreads.channelId, messageEvent.channel),
          ),
        )
        .orderBy(desc(slackMessageThreads.createdAt))
        .limit(12);

      thread =
        candidates.find((candidate) => Number(candidate.messageTs) < Number(messageEvent.ts)) ??
        null;
    }

    if (!thread) {
      logger.debug('Thread not tracked', {
        channel: messageEvent.channel,
        threadTs: messageEvent.thread_ts,
      });
      return { processed: false, reason: 'Thread not tracked' };
    }

    // Update lastReplyTs
    await db
      .update(slackMessageThreads)
      .set({
        lastReplyTs: messageEvent.ts,
        threadTs: messageEvent.thread_ts ?? thread.threadTs ?? thread.messageTs,
      })
      .where(eq(slackMessageThreads.id, thread.id));

    logger.info('Thread reply tracked', {
      threadId: thread.id,
      taskId: thread.taskId,
      meetingId: thread.meetingId,
      replyTs: messageEvent.ts,
    });

    const blockerScore = scoreBlockerSignal(messageEvent.text ?? '');
    let identity: { userId: string | null } | undefined;

    if (blockerScore >= 0.75 && workspace.organizationId) {
      [identity] = await db
        .select({ userId: slackIdentities.userId })
        .from(slackIdentities)
        .where(
          and(
            eq(slackIdentities.workspaceId, workspace.id),
            eq(slackIdentities.slackUserId, messageEvent.user),
          ),
        )
        .limit(1);

      if (identity?.userId) {
        const severity = blockerScore >= 0.9 ? 'high' : blockerScore >= 0.82 ? 'med' : 'low';
        const evidenceSnippet = (messageEvent.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 220);

        await inngest.send({
          name: INNGEST_EVENTS.SLACK_PROACTIVE_TRIGGER,
          data: {
            organizationId: workspace.organizationId,
            userId: identity.userId,
            proactiveType: 'blocker_escalation_alert',
            contextId:
              thread.taskId ?? thread.meetingId ?? `${messageEvent.channel}:${thread.messageTs}`,
            recipientType: 'channel',
            recipientId: messageEvent.channel,
            severity,
            evidenceSnippet,
          },
        });
      }
    }

    if (thread.taskId && messageEvent.user && messageEvent.text) {
      try {
        if (!identity) {
          [identity] = await db
            .select({ userId: slackIdentities.userId })
            .from(slackIdentities)
            .where(
              and(
                eq(slackIdentities.workspaceId, workspace.id),
                eq(slackIdentities.slackUserId, messageEvent.user),
              ),
            )
            .limit(1);
        }

        const response = await fetchWithTimeout(
          `${taskServiceUrl}/external-tasks/${thread.taskId}/comments`,
          {
            method: 'POST',
            headers: buildInternalHeaders(
              workspace.organizationId,
              identity?.userId ?? undefined,
            ),
            body: JSON.stringify({
              text: messageEvent.text,
              source: 'slack',
              slackUserId: messageEvent.user,
              threadTs: messageEvent.thread_ts,
              messageTs: messageEvent.ts,
            }),
          },
        );

        if (response.ok) {
          logger.info('Synced thread reply as task comment', {
            taskId: thread.taskId,
            userId: identity?.userId,
          });
        } else {
          logger.warn(`Task comment sync returned ${response.status}`, {
            taskId: thread.taskId,
          });
        }
      } catch (error) {
        logger.warn('Failed to sync thread reply as task comment', {
          taskId: thread.taskId,
          error: error instanceof Error ? error.message : 'Unknown',
        });
      }
    }

    return {
      processed: true,
      taskId: thread.taskId,
      meetingId: thread.meetingId,
    };
  },
);

// Handler for app_uninstalled events
export const handleSlackAppUninstalled = inngest.createFunction(
  { id: 'slack-app-uninstalled' },
  { event: INNGEST_EVENTS.SLACK_APP_UNINSTALLED },
  async ({ event, logger }) => {
    const { teamId } = event.data;
    const db = getDb();

    logger.info('Processing app_uninstalled event', { teamId });

    // Find workspace by teamId
    const [workspace] = await db
      .select({ id: slackWorkspaces.id })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    if (!workspace) {
      logger.warn('Workspace not found for uninstall event', { teamId });
      return { processed: false, reason: 'Workspace not found' };
    }

    // Get workspace with organizationId for suggestions cleanup
    const [fullWorkspace] = await db
      .select({
        id: slackWorkspaces.id,
        organizationId: slackWorkspaces.organizationId,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    // Delete related data in order (respecting foreign key constraints)
    const { slackIdentities, slackChannels } = schema;

    // Delete message threads
    const deletedThreads = await db
      .delete(slackMessageThreads)
      .where(eq(slackMessageThreads.workspaceId, workspace.id))
      .returning({ id: slackMessageThreads.id });

    // Delete message buffer
    await db.delete(slackMessageBuffer).where(eq(slackMessageBuffer.workspaceId, workspace.id));

    // Delete suggestions
    if (fullWorkspace?.organizationId) {
      await db
        .delete(slackSuggestions)
        .where(eq(slackSuggestions.organizationId, fullWorkspace.organizationId));
    }

    // Delete identities
    const deletedIdentities = await db
      .delete(slackIdentities)
      .where(eq(slackIdentities.workspaceId, workspace.id))
      .returning({ id: slackIdentities.id });

    // Delete channels
    const deletedChannels = await db
      .delete(slackChannels)
      .where(eq(slackChannels.workspaceId, workspace.id))
      .returning({ id: slackChannels.id });

    // Delete workspace
    await db.delete(slackWorkspaces).where(eq(slackWorkspaces.id, workspace.id));

    logger.info('Workspace cleanup complete', {
      teamId,
      workspaceId: workspace.id,
      deletedThreads: deletedThreads.length,
      deletedIdentities: deletedIdentities.length,
      deletedChannels: deletedChannels.length,
    });

    return { processed: true, workspaceId: workspace.id };
  },
);

// Handler for tokens_revoked events
export const handleSlackTokensRevoked = inngest.createFunction(
  { id: 'slack-tokens-revoked' },
  { event: INNGEST_EVENTS.SLACK_TOKENS_REVOKED },
  async ({ event, logger }) => {
    const { teamId, tokens } = event.data;
    const db = getDb();

    logger.info('Processing tokens_revoked event', {
      teamId,
      revokedOAuth: tokens.oauth?.length ?? 0,
      revokedBot: tokens.bot?.length ?? 0,
    });

    // If bot tokens are revoked, the workspace is effectively disconnected
    // We don't delete data (user might reconnect), but should mark as inactive

    if (tokens.bot && tokens.bot.length > 0) {
      logger.warn('Bot tokens revoked - workspace disconnected', { teamId });

      // Find workspace for logging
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
          logger.warn('Skipped Slack disconnected notification: no usable installerUserId on file', {
            organizationId: workspace.organizationId,
          });
        }
      }
    }

    return { processed: true };
  },
);

// Handler for decision marked events (reaction-based decision extraction)
export const handleSlackDecisionMarked = inngest.createFunction(
  { id: 'slack-decision-marked' },
  { event: INNGEST_EVENTS.SLACK_DECISION_MARKED },
  async ({ event, logger }) => {
    const { organizationId, channelId, threadTs, messageTs, emoji, reactingUserId } = event.data;

    logger.info('Processing decision marked event', {
      organizationId,
      channelId,
      threadTs,
      emoji,
    });

    // Call internal API on this service (Communication Service)
    // The Inngest function runs outside NestJS DI, so we use HTTP
    const appUrl = process.env.APP_URL ?? 'http://localhost:3003';
    const internalKey = process.env.INTERNAL_SERVICE_KEY;

    try {
      // Call internal API endpoint to extract decisions
      // This delegates to the SlackDecisionExtractorService
      const response = await fetchWithTimeout(
        `${appUrl}/internal/slack/extract-decisions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-organization-id': organizationId,
            ...(internalKey && { 'x-internal-service-key': internalKey }),
          },
          body: JSON.stringify({
            organizationId,
            channelId,
            threadTs: threadTs || messageTs, // Use message timestamp if no thread
            reactingUserId,
          }),
        },
        // LLM-backed extraction can legitimately run longer than the default.
        30000,
      );

      if (!response.ok) {
        logger.warn(`Decision extraction API returned ${response.status}`);
        return { processed: false, reason: `API error: ${response.status}` };
      }

      const result = (await response.json()) as {
        decisions: unknown[];
        processingTime: number;
      };

      logger.info('Decision extraction completed', {
        decisionsFound: result.decisions.length,
        processingTime: result.processingTime,
      });

      return {
        processed: true,
        decisionsExtracted: result.decisions.length,
        processingTime: result.processingTime,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error(`Decision extraction failed: ${message}`);
      return { processed: false, reason: message };
    }
  },
);

// Export all functions for registration
export const slackEventFunctions = [
  handleSlackReactionAdded,
  handleSlackReactionRemoved,
  handleSlackAppMention,
  handleSlackMessage,
  handleSlackAppUninstalled,
  handleSlackTokensRevoked,
  handleSlackDecisionMarked,
];
