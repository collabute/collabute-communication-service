import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DrizzleService, members, teamsIdentities, teamsTenants, users } from '../../database';
import { TeamsApiService } from '../teams-api.service';
import type {
  ResolvedTeamsPrincipal,
  TeamsPrincipalResolution,
  TeamsTenantRef,
} from './teams-chat-sdk.types';

@Injectable()
export class TeamsPrincipalResolverService {
  private readonly logger = new Logger(TeamsPrincipalResolverService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly teamsApi: TeamsApiService,
  ) {}

  async resolvePrincipal(tenantId: string, aadUserId: string): Promise<TeamsPrincipalResolution> {
    const tenant = await this.getTenant(tenantId);
    if (!tenant) {
      return {
        message: 'This Microsoft Teams tenant is not connected to Collabute.',
        ok: false,
        reason: 'tenant_not_connected',
      };
    }

    const existing = await this.findExistingIdentity(tenant, aadUserId);
    if (existing) {
      return { ok: true, principal: existing };
    }

    const teamsUser = await this.teamsApi.getUserInfo(tenant.organizationId, aadUserId);
    const email = teamsUser?.email?.toLowerCase() ?? null;

    if (!email) {
      return {
        message:
          "I couldn't link your Teams account to a Collabute user. Make sure your Microsoft account email matches your Collabute account, then ask an admin to re-sync Teams users.",
        ok: false,
        reason: 'user_not_linked',
        tenant,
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
      .where(and(eq(users.email, email), eq(members.organizationId, tenant.organizationId)))
      .limit(1);

    if (!platformUser) {
      return {
        message:
          "I couldn't find a matching Collabute member for your Teams account in this organization. Ask an admin to sync Teams users or make sure the emails match.",
        ok: false,
        reason: 'user_not_linked',
        tenant,
      };
    }

    await this.upsertIdentity({
      aadUserId,
      platformUserId: platformUser.platformUserId,
      teamsDisplayName: teamsUser?.displayName ?? platformUser.name ?? null,
      teamsEmail: email,
      tenantRecordId: tenant.tenantRecordId,
    });

    this.logger.log(`Linked Teams user ${aadUserId} to platform user ${platformUser.platformUserId}`);

    return {
      ok: true,
      principal: {
        ...tenant,
        aadUserId,
        email: platformUser.email,
        platformUserId: platformUser.platformUserId,
        teamsDisplayName: teamsUser?.displayName ?? platformUser.name ?? null,
      },
    };
  }

  async getTenant(tenantId: string): Promise<TeamsTenantRef | null> {
    const [tenant] = await this.drizzle.db
      .select({
        organizationId: teamsTenants.organizationId,
        tenantId: teamsTenants.tenantId,
        tenantName: teamsTenants.tenantName,
        tenantRecordId: teamsTenants.id,
      })
      .from(teamsTenants)
      .where(eq(teamsTenants.tenantId, tenantId))
      .limit(1);

    return tenant ?? null;
  }

  private async findExistingIdentity(
    tenant: TeamsTenantRef,
    aadUserId: string,
  ): Promise<ResolvedTeamsPrincipal | null> {
    const [identity] = await this.drizzle.db
      .select({
        email: users.email,
        platformUserId: users.id,
        teamsDisplayName: teamsIdentities.teamsDisplayName,
        teamsEmail: teamsIdentities.teamsEmail,
        userName: users.name,
      })
      .from(teamsIdentities)
      .innerJoin(users, eq(teamsIdentities.userId, users.id))
      .where(
        and(
          eq(teamsIdentities.tenantRecordId, tenant.tenantRecordId),
          eq(teamsIdentities.aadUserId, aadUserId),
        ),
      )
      .limit(1);

    if (!identity) {
      return null;
    }

    return {
      ...tenant,
      aadUserId,
      email: identity.email ?? identity.teamsEmail ?? null,
      platformUserId: identity.platformUserId,
      teamsDisplayName: identity.teamsDisplayName ?? identity.userName ?? null,
    };
  }

  private async upsertIdentity(data: {
    aadUserId: string;
    platformUserId: string;
    teamsDisplayName: string | null;
    teamsEmail: string | null;
    tenantRecordId: string;
  }): Promise<void> {
    const [existingByUser] = await this.drizzle.db
      .select({ id: teamsIdentities.id })
      .from(teamsIdentities)
      .where(eq(teamsIdentities.userId, data.platformUserId))
      .limit(1);

    if (existingByUser) {
      await this.drizzle.db
        .update(teamsIdentities)
        .set({
          aadUserId: data.aadUserId,
          teamsDisplayName: data.teamsDisplayName,
          teamsEmail: data.teamsEmail,
          tenantRecordId: data.tenantRecordId,
        })
        .where(eq(teamsIdentities.id, existingByUser.id));
      return;
    }

    await this.drizzle.db.insert(teamsIdentities).values({
      aadUserId: data.aadUserId,
      teamsDisplayName: data.teamsDisplayName,
      teamsEmail: data.teamsEmail,
      userId: data.platformUserId,
      tenantRecordId: data.tenantRecordId,
    });
  }
}
