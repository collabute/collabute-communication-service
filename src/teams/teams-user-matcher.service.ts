import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DrizzleService, teamsIdentities, teamsTenants, users } from '../database';
import { TeamsApiService } from './teams-api.service';
import type { MatchConfidence, TeamsRecipientMatch, UserMatchResult } from './teams.types';

/**
 * Matches Microsoft Teams (Entra) users to Collabute platform users by email,
 * persisting matches as teams_identities rows.
 */
@Injectable()
export class TeamsUserMatcherService {
  private readonly logger = new Logger(TeamsUserMatcherService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly teamsApi: TeamsApiService,
  ) {}

  async syncAndMatchUsers(organizationId: string): Promise<UserMatchResult[]> {
    const tenant = await this.teamsApi.getTenantRecord(organizationId);
    if (!tenant) {
      return [];
    }

    const teamsUsers = await this.teamsApi.listUsers(organizationId, 500);
    const emails = teamsUsers
      .map((user) => user.email?.toLowerCase())
      .filter((email): email is string => Boolean(email));

    const platformUsers = emails.length
      ? await this.drizzle.db
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(inArray(users.email, emails))
      : [];
    const platformUserByEmail = new Map(
      platformUsers.map((user) => [user.email?.toLowerCase(), user.id]),
    );

    const results: UserMatchResult[] = [];
    for (const teamsUser of teamsUsers) {
      const email = teamsUser.email?.toLowerCase();
      const platformUserId = email ? (platformUserByEmail.get(email) ?? null) : null;
      const confidence = platformUserId ? 1 : 0;

      if (platformUserId) {
        await this.drizzle.db
          .insert(teamsIdentities)
          .values({
            aadUserId: teamsUser.id,
            teamsDisplayName: teamsUser.displayName,
            teamsEmail: teamsUser.email,
            userId: platformUserId,
            tenantRecordId: tenant.id,
          })
          .onConflictDoUpdate({
            target: teamsIdentities.userId,
            set: {
              aadUserId: teamsUser.id,
              teamsDisplayName: teamsUser.displayName,
              teamsEmail: teamsUser.email,
              tenantRecordId: tenant.id,
            },
          })
          .catch((error) => {
            this.logger.warn(
              `Failed upserting Teams identity for ${teamsUser.id}: ${error instanceof Error ? error.message : error}`,
            );
          });
      }

      results.push({
        aadUserId: teamsUser.id,
        teamsDisplayName: teamsUser.displayName,
        teamsEmail: teamsUser.email ?? null,
        platformUserId,
        confidence,
      });
    }

    this.logger.log(
      `Synced ${results.length} Teams users for org ${organizationId} (${results.filter((r) => r.platformUserId).length} matched)`,
    );
    return results;
  }

  async matchParticipantsToTeams(
    organizationId: string,
    participantEmails: string[],
  ): Promise<TeamsRecipientMatch[]> {
    const tenant = await this.teamsApi.getTenantRecord(organizationId);
    if (!tenant) {
      return participantEmails.map((email) => this.noMatch(email));
    }

    // Prefer already-synced identities; fall back to live Graph lookup.
    const identities = await this.drizzle.db
      .select()
      .from(teamsIdentities)
      .where(eq(teamsIdentities.tenantRecordId, tenant.id));
    const identityByEmail = new Map(
      identities
        .filter((identity) => identity.teamsEmail)
        .map((identity) => [identity.teamsEmail!.toLowerCase(), identity]),
    );

    const matches: TeamsRecipientMatch[] = [];
    let liveUsers: Awaited<ReturnType<TeamsApiService['listUsers']>> | null = null;

    for (const email of participantEmails) {
      const normalized = email.toLowerCase();
      const identity = identityByEmail.get(normalized);
      if (identity) {
        matches.push({
          participantEmail: email,
          participantName: identity.teamsDisplayName ?? email,
          aadUserId: identity.aadUserId,
          teamsUserName: identity.teamsDisplayName,
          teamsAvatarUrl: null,
          matchConfidence: 'high',
        });
        continue;
      }

      if (!liveUsers) {
        liveUsers = await this.teamsApi.listUsers(organizationId, 500).catch(() => []);
      }
      const liveMatch = liveUsers.find((user) => user.email?.toLowerCase() === normalized);
      if (liveMatch) {
        matches.push({
          participantEmail: email,
          participantName: liveMatch.displayName,
          aadUserId: liveMatch.id,
          teamsUserName: liveMatch.displayName,
          teamsAvatarUrl: null,
          matchConfidence: 'medium',
        });
        continue;
      }

      matches.push(this.noMatch(email));
    }

    return matches;
  }

  /** Resolve the Collabute user linked to a Teams (AAD) user, if any. */
  async resolvePlatformUser(
    organizationId: string,
    aadUserId: string,
  ): Promise<{ userId: string } | null> {
    const [row] = await this.drizzle.db
      .select({ userId: teamsIdentities.userId })
      .from(teamsIdentities)
      .innerJoin(teamsTenants, eq(teamsIdentities.tenantRecordId, teamsTenants.id))
      .where(
        and(
          eq(teamsTenants.organizationId, organizationId),
          eq(teamsIdentities.aadUserId, aadUserId),
        ),
      )
      .limit(1);

    return row ?? null;
  }

  private noMatch(email: string): TeamsRecipientMatch {
    const confidence: MatchConfidence = 'none';
    return {
      participantEmail: email,
      participantName: email,
      aadUserId: null,
      teamsUserName: null,
      teamsAvatarUrl: null,
      matchConfidence: confidence,
    };
  }
}
