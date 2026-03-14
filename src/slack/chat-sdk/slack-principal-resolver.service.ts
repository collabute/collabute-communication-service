import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import {
  DrizzleService,
  members,
  slackIdentities,
  slackWorkspaces,
  users,
} from '../../database';
import { SlackApiService } from '../slack-api.service';
import type {
  ResolvedSlackPrincipal,
  SlackPrincipalResolution,
  SlackWorkspaceRef,
} from './slack-chat-sdk.types';

@Injectable()
export class SlackPrincipalResolverService {
  private readonly logger = new Logger(SlackPrincipalResolverService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly slackApi: SlackApiService,
  ) {}

  async resolvePrincipal(
    teamId: string,
    slackUserId: string,
  ): Promise<SlackPrincipalResolution> {
    const workspace = await this.getWorkspace(teamId);
    if (!workspace) {
      return {
        message: 'This Slack workspace is not connected to Collabute.',
        ok: false,
        reason: 'workspace_not_connected',
      };
    }

    const existing = await this.findExistingIdentity(workspace, slackUserId);
    if (existing) {
      return {
        ok: true,
        principal: existing,
      };
    }

    const slackUser = await this.slackApi.getUserInfo(
      workspace.organizationId,
      slackUserId,
    );
    const email = slackUser?.email?.toLowerCase() ?? null;

    if (!email) {
      return {
        message:
          "I couldn't link your Slack account to a Collabute user. Make sure your Slack profile email matches your Collabute account, then ask an admin to re-sync Slack users.",
        ok: false,
        reason: 'user_not_linked',
        workspace,
      };
    }

    const [platformUser] = await this.drizzle.db
      .select({
        email: users.email,
        name: users.name,
        platformUserId: users.id,
      })
      .from(users)
      .innerJoin(members, eq(users.id, members.userId))
      .where(
        and(
          eq(users.email, email),
          eq(members.organizationId, workspace.organizationId),
        ),
      )
      .limit(1);

    if (!platformUser) {
      return {
        message:
          "I couldn't find a matching Collabute member for your Slack account in this organization. Ask an admin to sync Slack users or make sure the emails match.",
        ok: false,
        reason: 'user_not_linked',
        workspace,
      };
    }

    await this.upsertIdentity({
      platformUserId: platformUser.platformUserId,
      slackEmail: email,
      slackUserId,
      slackUsername: slackUser?.name ?? null,
      workspaceId: workspace.workspaceId,
    });

    this.logger.log(
      `Linked Slack user ${slackUserId} to platform user ${platformUser.platformUserId}`,
    );

    return {
      ok: true,
      principal: {
        ...workspace,
        email: platformUser.email,
        platformUserId: platformUser.platformUserId,
        slackDisplayName: slackUser?.realName ?? platformUser.name ?? null,
        slackUserId,
        slackUsername: slackUser?.name ?? null,
      },
    };
  }

  async getWorkspace(teamId: string): Promise<SlackWorkspaceRef | null> {
    const [workspace] = await this.drizzle.db
      .select({
        organizationId: slackWorkspaces.organizationId,
        teamId: slackWorkspaces.teamId,
        teamName: slackWorkspaces.teamName,
        workspaceId: slackWorkspaces.id,
      })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.teamId, teamId))
      .limit(1);

    return workspace ?? null;
  }

  private async findExistingIdentity(
    workspace: SlackWorkspaceRef,
    slackUserId: string,
  ): Promise<ResolvedSlackPrincipal | null> {
    const [identity] = await this.drizzle.db
      .select({
        email: users.email,
        platformUserId: users.id,
        slackEmail: slackIdentities.slackEmail,
        slackUsername: slackIdentities.slackUsername,
        userName: users.name,
      })
      .from(slackIdentities)
      .innerJoin(users, eq(slackIdentities.userId, users.id))
      .where(
        and(
          eq(slackIdentities.workspaceId, workspace.workspaceId),
          eq(slackIdentities.slackUserId, slackUserId),
        ),
      )
      .limit(1);

    if (!identity) {
      return null;
    }

    return {
      ...workspace,
      email: identity.email ?? identity.slackEmail ?? null,
      platformUserId: identity.platformUserId,
      slackDisplayName: identity.userName ?? null,
      slackUserId,
      slackUsername: identity.slackUsername ?? null,
    };
  }

  private async upsertIdentity(data: {
    platformUserId: string;
    slackEmail: string | null;
    slackUserId: string;
    slackUsername: string | null;
    workspaceId: string;
  }): Promise<void> {
    const [existingByUser] = await this.drizzle.db
      .select({ id: slackIdentities.id })
      .from(slackIdentities)
      .where(eq(slackIdentities.userId, data.platformUserId))
      .limit(1);

    if (existingByUser) {
      await this.drizzle.db
        .update(slackIdentities)
        .set({
          slackEmail: data.slackEmail,
          slackUserId: data.slackUserId,
          slackUsername: data.slackUsername,
          workspaceId: data.workspaceId,
        })
        .where(eq(slackIdentities.id, existingByUser.id));
      return;
    }

    await this.drizzle.db.insert(slackIdentities).values({
      slackEmail: data.slackEmail,
      slackUserId: data.slackUserId,
      slackUsername: data.slackUsername,
      userId: data.platformUserId,
      workspaceId: data.workspaceId,
    });
  }
}
