import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DrizzleService, teamsChannels, teamsTenants } from '../database';
import { InboxClient } from '../common';
import { TeamsApiService } from './teams-api.service';
import { TeamsChannelMonitorService } from './teams-channel-monitor.service';
import { TeamsMessageBufferService } from './teams-message-buffer.service';
import { TeamsMessageFilterService } from './teams-message-filter.service';
import type { BotActivity } from './teams.types';

/**
 * Processes inbound Bot Framework activities from Microsoft Teams.
 *
 * - conversationUpdate (bot added): captures serviceUrl + marks the team's
 *   channels as app-installed so RSC message events flow.
 * - message (channel): runs the monitor filter pipeline and buffers
 *   qualifying messages for the 15-minute batch AI evaluation.
 */
@Injectable()
export class TeamsEventsService {
  private readonly logger = new Logger(TeamsEventsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly teamsApi: TeamsApiService,
    private readonly monitorService: TeamsChannelMonitorService,
    private readonly filterService: TeamsMessageFilterService,
    private readonly bufferService: TeamsMessageBufferService,
    private readonly inbox: InboxClient,
  ) {}

  async handleActivity(activity: BotActivity): Promise<void> {
    const tenantId = activity.channelData?.tenant?.id ?? activity.conversation?.tenantId;
    if (!tenantId) {
      this.logger.debug(`Ignoring activity without tenant: ${activity.type}`);
      return;
    }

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
      case 'message':
        await this.handleMessage(tenant.id, tenant.organizationId, activity);
        break;
      case 'installationUpdate':
        this.logger.log(
          `Installation update for tenant ${tenantId}: ${String(activity.value ?? activity.name ?? '')}`,
        );
        break;
      default:
        this.logger.debug(`Unhandled Teams activity type: ${activity.type}`);
    }
  }

  /** Persist the Bot Framework serviceUrl from the first inbound activity. */
  private async captureServiceUrl(
    tenantRecordId: string,
    currentServiceUrl: string | null,
    activity: BotActivity,
  ): Promise<void> {
    const serviceUrl = activity.serviceUrl?.replace(/\/$/, '');
    if (!serviceUrl || serviceUrl === currentServiceUrl) {
      return;
    }

    await this.drizzle.db
      .update(teamsTenants)
      .set({ serviceUrl, botId: activity.recipient?.id })
      .where(eq(teamsTenants.id, tenantRecordId));
    this.logger.log(`Captured Teams serviceUrl for tenant record ${tenantRecordId}`);
  }

  private async handleConversationUpdate(
    tenantRecordId: string,
    organizationId: string,
    installerUserId: string | null,
    activity: BotActivity,
  ): Promise<void> {
    const botId = activity.recipient?.id;

    const botRemoved = activity.membersRemoved?.some((member) => member.id === botId);
    if (botRemoved) {
      const removedTeamId = activity.channelData?.team?.id;

      if (removedTeamId) {
        // Bot is only gone from this one team — stop treating its channels
        // as postable so channel selection (teams-api/teams-share) doesn't
        // keep targeting a team the bot can no longer reach.
        await this.drizzle.db
          .update(teamsChannels)
          .set({ appInstalled: false })
          .where(
            and(
              eq(teamsChannels.tenantRecordId, tenantRecordId),
              eq(teamsChannels.teamId, removedTeamId),
            ),
          );
        this.logger.warn(
          `Bot removed from team ${removedTeamId} for org ${organizationId}; marked its channels as not installed`,
        );
      } else {
        this.logger.warn(
          `Bot removed from a team for org ${organizationId} (no team id on event; channel install state unchanged)`,
        );
      }

      const [stillInstalled] = await this.drizzle.db
        .select({ id: teamsChannels.id })
        .from(teamsChannels)
        .where(
          and(eq(teamsChannels.tenantRecordId, tenantRecordId), eq(teamsChannels.appInstalled, true)),
        )
        .limit(1);

      if (stillInstalled) {
        this.logger.log(
          `Bot removed from a team for org ${organizationId}, but other teams remain installed; skipping disconnected notification`,
        );
        return;
      }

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
    if (!team?.id) {
      this.logger.log(`Bot added to personal/group chat for org ${organizationId}`);
      return;
    }

    this.logger.log(`Bot installed in team ${team.id} (org ${organizationId})`);

    // Sync the team's channels and mark them app-installed.
    const channels = await this.teamsApi
      .listChannels(organizationId, team.id)
      .catch((error: unknown) => {
        this.logger.warn(
          `Failed syncing channels for team ${team.id}: ${error instanceof Error ? error.message : error}`,
        );
        return [];
      });

    for (const channel of channels) {
      await this.drizzle.db
        .insert(teamsChannels)
        .values({
          teamId: team.id,
          teamName: team.name,
          channelId: channel.id,
          channelName: channel.name,
          channelType: channel.channelType,
          appInstalled: true,
          tenantRecordId,
        })
        .onConflictDoUpdate({
          target: [teamsChannels.channelId, teamsChannels.tenantRecordId],
          set: {
            teamId: team.id,
            teamName: team.name,
            channelName: channel.name,
            channelType: channel.channelType,
            appInstalled: true,
          },
        });
    }
  }

  private async handleMessage(
    tenantRecordId: string,
    organizationId: string,
    activity: BotActivity,
  ): Promise<void> {
    const conversationType = activity.conversation?.conversationType;
    if (conversationType !== 'channel') {
      // Personal and group chats are handled by the agent path (chat-sdk).
      return;
    }

    const channelId = activity.channelData?.channel?.id ?? activity.conversation?.id;
    const messageId = activity.id;
    const aadUserId = activity.from?.aadObjectId ?? activity.from?.id;
    const text = this.extractText(activity);

    if (!channelId || !messageId || !aadUserId || !text) {
      return;
    }

    const filterResult = await this.filterService.shouldBuffer({
      organizationId,
      channelId,
      text,
      userId: aadUserId,
    });

    if (!filterResult.pass) {
      this.logger.debug(`Message filtered (${filterResult.reason}): channel=${channelId}`);
      return;
    }

    await this.bufferService.bufferMessage({
      tenantRecordId,
      teamId: activity.channelData?.team?.id,
      channelId,
      replyToId: activity.replyToId,
      messageId,
      aadUserId,
      text,
      metadata: {
        userName: activity.from?.name,
        filterReason: filterResult.reason,
      },
    });
  }

  private extractText(activity: BotActivity): string {
    const raw = activity.text ?? '';
    return raw
      .replace(/<at[^>]*>/gi, '@')
      .replace(/<\/at>/gi, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
