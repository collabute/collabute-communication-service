import { Injectable, Logger } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import { getDb, schema } from '../../inngest/db';
import type {
  Recipient,
  RecipientHint,
  TriggerContext,
  ParticipantInfo,
} from './suggestion.types';

const { slackIdentities, slackWorkspaces, slackChannels } = schema;

@Injectable()
export class RecipientResolverService {
  private readonly logger = new Logger(RecipientResolverService.name);

  /**
   * Resolve recipients based on hint strategy and context
   */
  async resolveRecipients(
    hint: RecipientHint,
    context: TriggerContext,
  ): Promise<Recipient[]> {
    const { strategy } = hint;

    this.logger.debug(
      `Resolving recipients with strategy: ${strategy} for org: ${context.organizationId}`,
    );

    switch (strategy) {
      case 'assignee':
        return this.resolveAssignee(context);

      case 'participants':
        return this.resolveParticipants(context);

      case 'mentioned':
        return this.resolveMentioned(context);

      case 'channel':
        return this.resolveChannel(context, hint.fallbackChannel);

      case 'manager':
        return this.resolveManager(context);

      default:
        this.logger.warn(`Unknown recipient strategy: ${strategy}`);
        return [];
    }
  }

  /**
   * Resolve the assignee of a task to their Slack identity
   */
  private async resolveAssignee(context: TriggerContext): Promise<Recipient[]> {
    const { assigneeId, assigneeName } = context.metadata;

    if (!assigneeId) {
      this.logger.debug('No assignee ID in context');
      return [];
    }

    const slackUser = await this.getUserSlackIdentity(
      assigneeId,
      context.organizationId,
    );

    if (slackUser) {
      return [
        {
          type: 'user',
          id: assigneeId,
          name: assigneeName ?? slackUser.slackUsername ?? 'Assignee',
          slackId: slackUser.slackUserId,
        },
      ];
    }

    // Fallback: return user without Slack ID (will need manual resolution)
    return [
      {
        type: 'user',
        id: assigneeId,
        name: assigneeName ?? 'Assignee',
      },
    ];
  }

  /**
   * Resolve meeting participants to Slack identities
   */
  private async resolveParticipants(
    context: TriggerContext,
  ): Promise<Recipient[]> {
    const { participants } = context.metadata;

    if (!participants || participants.length === 0) {
      this.logger.debug('No participants in context');
      return [];
    }

    const recipients: Recipient[] = [];

    for (const participant of participants) {
      if (!participant.wasPresent) continue; // Skip absent participants

      const slackUser = await this.getUserSlackIdentity(
        participant.userId,
        context.organizationId,
      );

      recipients.push({
        type: 'user',
        id: participant.userId,
        name: participant.name,
        slackId: slackUser?.slackUserId,
      });
    }

    return recipients;
  }

  /**
   * Resolve people who were mentioned but absent
   */
  private async resolveMentioned(
    context: TriggerContext,
  ): Promise<Recipient[]> {
    const { participants, absentMentioned } = context.metadata;

    if (!absentMentioned || absentMentioned.length === 0) {
      this.logger.debug('No absent mentioned in context');
      return [];
    }

    // Find absent mentioned users from participants list
    const absentParticipants =
      participants?.filter(
        (p: ParticipantInfo) =>
          !p.wasPresent && absentMentioned.includes(p.name),
      ) ?? [];

    const recipients: Recipient[] = [];

    for (const participant of absentParticipants) {
      const slackUser = await this.getUserSlackIdentity(
        participant.userId,
        context.organizationId,
      );

      recipients.push({
        type: 'user',
        id: participant.userId,
        name: participant.name,
        slackId: slackUser?.slackUserId,
      });
    }

    return recipients;
  }

  /**
   * Resolve a channel for posting
   */
  private async resolveChannel(
    context: TriggerContext,
    fallbackChannel?: string,
  ): Promise<Recipient[]> {
    const { relevantChannels } = context.metadata;

    // Try to find a relevant channel from context
    const preferredChannel =
      relevantChannels?.[0] ?? fallbackChannel ?? 'general';

    const channel = await this.findChannel(
      preferredChannel,
      context.organizationId,
    );

    if (channel) {
      return [
        {
          type: 'channel',
          id: channel.id,
          name: channel.channelName,
          slackId: channel.channelId,
        },
      ];
    }

    // Try fallback channel if different
    if (fallbackChannel && fallbackChannel !== preferredChannel) {
      const fallback = await this.findChannel(
        fallbackChannel,
        context.organizationId,
      );

      if (fallback) {
        return [
          {
            type: 'channel',
            id: fallback.id,
            name: fallback.channelName,
            slackId: fallback.channelId,
          },
        ];
      }
    }

    // Return without Slack ID for manual resolution
    return [
      {
        type: 'channel',
        id: preferredChannel,
        name: preferredChannel,
      },
    ];
  }

  /**
   * Resolve manager for escalation
   */
  private async resolveManager(context: TriggerContext): Promise<Recipient[]> {
    const { escalationPath } = context.metadata;

    // If escalation path provided, use first manager
    if (escalationPath && escalationPath.length > 0) {
      const managerId = escalationPath[0];
      const slackUser = await this.getUserSlackIdentity(
        managerId,
        context.organizationId,
      );

      return [
        {
          type: 'user',
          id: managerId,
          name: slackUser?.slackUsername ?? 'Manager',
          slackId: slackUser?.slackUserId,
        },
      ];
    }

    // Try to find user's manager from org membership
    const manager = await this.findUserManager(
      context.userId,
      context.organizationId,
    );

    if (manager) {
      const slackUser = await this.getUserSlackIdentity(
        manager.userId,
        context.organizationId,
      );

      return [
        {
          type: 'user',
          id: manager.userId,
          name: manager.name ?? 'Manager',
          slackId: slackUser?.slackUserId,
        },
      ];
    }

    this.logger.debug('Could not resolve manager');
    return [];
  }

  /**
   * Get a user's Slack identity
   */
  private async getUserSlackIdentity(
    userId: string,
    organizationId: string,
  ): Promise<{ slackUserId: string; slackUsername: string | null } | null> {
    try {
      // Get workspace for org
      const db = getDb();
      const workspace = await db.query.slackWorkspaces.findFirst({
        where: eq(slackWorkspaces.organizationId, organizationId),
      });

      if (!workspace) {
        return null;
      }

      // Get user's Slack identity
      const identity = await db.query.slackIdentities.findFirst({
        where: and(
          eq(slackIdentities.userId, userId),
          eq(slackIdentities.workspaceId, workspace.id),
        ),
      });

      if (!identity) {
        return null;
      }

      return {
        slackUserId: identity.slackUserId,
        slackUsername: identity.slackUsername,
      };
    } catch (error) {
      this.logger.error(
        `Failed to get Slack identity for user ${userId}`,
        error,
      );
      return null;
    }
  }

  /**
   * Find a channel by name in an organization's workspace
   */
  private async findChannel(
    channelName: string,
    organizationId: string,
  ): Promise<{ id: string; channelId: string; channelName: string } | null> {
    try {
      const db = getDb();
      const workspace = await db.query.slackWorkspaces.findFirst({
        where: eq(slackWorkspaces.organizationId, organizationId),
      });

      if (!workspace) {
        return null;
      }

      // Normalize channel name (remove # prefix if present)
      const normalizedName = channelName.replace(/^#/, '');

      const channel = await db.query.slackChannels.findFirst({
        where: and(
          eq(slackChannels.workspaceId, workspace.id),
          eq(slackChannels.channelName, normalizedName),
        ),
      });

      return channel ?? null;
    } catch (error) {
      this.logger.error(`Failed to find channel ${channelName}`, error);
      return null;
    }
  }

  /**
   * Find a user's manager in the organization
   */
  private async findUserManager(
    userId: string,
    organizationId: string,
  ): Promise<{ userId: string; name: string | null } | null> {
    void organizationId;
    try {
      // This would need manager field in members table
      // For now, return null - implement when schema supports it
      this.logger.debug('Manager lookup not yet implemented');
      return null;
    } catch (error) {
      this.logger.error(`Failed to find manager for user ${userId}`, error);
      return null;
    }
  }

  /**
   * Batch resolve Slack IDs for multiple recipients
   */
  async enrichRecipientsWithSlackIds(
    recipients: Recipient[],
    organizationId: string,
  ): Promise<Recipient[]> {
    const enriched: Recipient[] = [];

    for (const recipient of recipients) {
      if (recipient.slackId) {
        enriched.push(recipient);
        continue;
      }

      if (recipient.type === 'user') {
        const slackUser = await this.getUserSlackIdentity(
          recipient.id,
          organizationId,
        );
        enriched.push({
          ...recipient,
          slackId: slackUser?.slackUserId,
        });
      } else if (recipient.type === 'channel') {
        const channel = await this.findChannel(recipient.name, organizationId);
        enriched.push({
          ...recipient,
          slackId: channel?.channelId,
        });
      }
    }

    return enriched;
  }
}
