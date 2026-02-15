import { eq, and } from 'drizzle-orm';
import { inngest } from '../inngest.client';
import { INNGEST_EVENTS } from '../inngest.types';
import { getDb, schema } from '../db';

const {
  slackMessageThreads,
  slackMessageBuffer,
  slackSuggestions,
  slackWorkspaces,
} = schema;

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
      .select({ id: slackWorkspaces.id })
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

    // TODO: Sync reaction to task/meeting via service API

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
      .select({ id: slackWorkspaces.id })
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

    // TODO: Sync reaction removal to task via service API

    return { processed: true, taskId: thread.taskId };
  },
);

// Handler for app_mention events
export const handleSlackAppMention = inngest.createFunction(
  { id: 'slack-app-mention' },
  { event: INNGEST_EVENTS.SLACK_APP_MENTION },
  async ({ event, logger }) => {
    const { teamId, event: mentionEvent } = event.data;

    logger.info('Processing app_mention event', {
      teamId,
      user: mentionEvent.user,
      channel: mentionEvent.channel,
      text: mentionEvent.text,
    });

    // TODO: Implement @mention handling
    // - Parse command from text (e.g., "@bot status", "@bot link task-123")
    // - Execute requested action
    // - Send response to channel/thread

    return { processed: true };
  },
);

// Handler for message events (thread replies)
export const handleSlackMessage = inngest.createFunction(
  { id: 'slack-message-received' },
  { event: INNGEST_EVENTS.SLACK_MESSAGE_RECEIVED },
  async ({ event, logger }) => {
    const { teamId, event: messageEvent } = event.data;
    const db = getDb();

    // Only process thread replies
    if (!messageEvent.thread_ts) {
      return { processed: false, reason: 'Not a thread reply' };
    }

    // Skip bot messages and subtypes (edits, deletes, etc.)
    if (messageEvent.subtype || !messageEvent.user) {
      return { processed: false, reason: 'Bot message or subtype' };
    }

    logger.info('Processing thread reply', {
      teamId,
      channel: messageEvent.channel,
      threadTs: messageEvent.thread_ts,
      user: messageEvent.user,
    });

    // Find workspace by teamId
    const [workspace] = await db
      .select({ id: slackWorkspaces.id })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    if (!workspace) {
      logger.warn('Workspace not found for message event', { teamId });
      return { processed: false, reason: 'Workspace not found' };
    }

    // Look up parent message in slackMessageThreads
    // thread_ts points to the parent message's timestamp
    const [thread] = await db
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
        threadTs: messageEvent.thread_ts,
      })
      .where(eq(slackMessageThreads.id, thread.id));

    logger.info('Thread reply tracked', {
      threadId: thread.id,
      taskId: thread.taskId,
      meetingId: thread.meetingId,
      replyTs: messageEvent.ts,
    });

    // TODO: If associated with task, sync reply as comment via Task Service API
    // This would require:
    // 1. Getting the Slack user's platform identity
    // 2. Calling Task Service POST /tasks/{taskId}/comments
    // 3. Including message text and user attribution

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
    await db
      .delete(slackMessageBuffer)
      .where(eq(slackMessageBuffer.workspaceId, workspace.id));

    // Delete suggestions
    if (fullWorkspace?.organizationId) {
      await db
        .delete(slackSuggestions)
        .where(
          eq(slackSuggestions.organizationId, fullWorkspace.organizationId),
        );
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
    await db
      .delete(slackWorkspaces)
      .where(eq(slackWorkspaces.id, workspace.id));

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
    }

    return { processed: true };
  },
);

// Handler for decision marked events (reaction-based decision extraction)
export const handleSlackDecisionMarked = inngest.createFunction(
  { id: 'slack-decision-marked' },
  { event: INNGEST_EVENTS.SLACK_DECISION_MARKED },
  async ({ event, logger }) => {
    const {
      organizationId,
      channelId,
      threadTs,
      messageTs,
      emoji,
      reactingUserId,
    } = event.data;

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
      const response = await fetch(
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
