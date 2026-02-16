import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import {
  DrizzleService,
  slackIdentities,
  slackWorkspaces,
  users,
  members,
} from '../database';
import { SlackApiService } from './slack-api.service';
import type { UserMatchResult, SlackRecipientMatch } from './slack.types';

@Injectable()
export class SlackUserMatcherService {
  private readonly logger = new Logger(SlackUserMatcherService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly slackApi: SlackApiService,
  ) {}

  async syncAndMatchUsers(organizationId: string): Promise<UserMatchResult[]> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new Error('No Slack workspace connected');
    }

    const slackUsers = await this.slackApi.listUsers(organizationId);

    const platformUsers = await this.drizzle.db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .innerJoin(members, eq(users.id, members.userId))
      .where(eq(members.organizationId, organizationId));

    const results: UserMatchResult[] = [];

    for (const slackUser of slackUsers) {
      const emailMatch = slackUser.profile?.email
        ? platformUsers.find(
            (u) =>
              u.email.toLowerCase() === slackUser.profile?.email?.toLowerCase(),
          )
        : null;

      let platformUserId: string | null = null;
      let confidence = 0;

      if (emailMatch) {
        platformUserId = emailMatch.id;
        confidence = 1.0;
      } else {
        const nameMatch = this.fuzzyMatchByName(
          slackUser.realName ?? slackUser.name,
          platformUsers,
        );
        if (nameMatch) {
          platformUserId = nameMatch.userId;
          confidence = nameMatch.confidence;
        }
      }

      if (platformUserId && confidence >= 0.8) {
        const [existingIdentity] = await this.drizzle.db
          .select()
          .from(slackIdentities)
          .where(eq(slackIdentities.userId, platformUserId))
          .limit(1);

        if (existingIdentity) {
          await this.drizzle.db
            .update(slackIdentities)
            .set({
              slackUserId: slackUser.id,
              slackUsername: slackUser.name,
              slackEmail: slackUser.profile?.email,
            })
            .where(eq(slackIdentities.userId, platformUserId));
        } else {
          await this.drizzle.db.insert(slackIdentities).values({
            slackUserId: slackUser.id,
            slackUsername: slackUser.name,
            slackEmail: slackUser.profile?.email,
            userId: platformUserId,
            workspaceId: workspace.id,
          });
        }
      }

      results.push({
        slackUserId: slackUser.id,
        slackUsername: slackUser.name,
        slackEmail: slackUser.profile?.email ?? null,
        platformUserId,
        confidence,
      });
    }

    this.logger.log(
      `Matched ${results.filter((r) => r.platformUserId).length}/${results.length} Slack users`,
    );

    return results;
  }

  async findSlackUserByPlatformUser(
    organizationId: string,
    platformUserId: string,
  ): Promise<string | null> {
    const [result] = await this.drizzle.db
      .select({
        slackUserId: slackIdentities.slackUserId,
        workspaceOrgId: slackWorkspaces.organizationId,
      })
      .from(slackIdentities)
      .innerJoin(
        slackWorkspaces,
        eq(slackIdentities.workspaceId, slackWorkspaces.id),
      )
      .where(eq(slackIdentities.userId, platformUserId))
      .limit(1);

    if (!result || result.workspaceOrgId !== organizationId) {
      return null;
    }

    return result.slackUserId;
  }

  async findPlatformUserBySlackUser(
    organizationId: string,
    slackUserId: string,
  ): Promise<string | null> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      return null;
    }

    const [identity] = await this.drizzle.db
      .select()
      .from(slackIdentities)
      .where(
        and(
          eq(slackIdentities.slackUserId, slackUserId),
          eq(slackIdentities.workspaceId, workspace.id),
        ),
      )
      .limit(1);

    return identity?.userId ?? null;
  }

  async matchParticipantByEmail(
    organizationId: string,
    email: string,
  ): Promise<{ platformUserId: string | null; slackUserId: string | null }> {
    const [platformUser] = await this.drizzle.db
      .select({
        id: users.id,
        slackUserId: slackIdentities.slackUserId,
      })
      .from(users)
      .innerJoin(members, eq(users.id, members.userId))
      .leftJoin(slackIdentities, eq(users.id, slackIdentities.userId))
      .where(
        and(
          eq(users.email, email.toLowerCase()),
          eq(members.organizationId, organizationId),
        ),
      )
      .limit(1);

    if (platformUser) {
      return {
        platformUserId: platformUser.id,
        slackUserId: platformUser.slackUserId ?? null,
      };
    }

    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (workspace) {
      const [slackIdentity] = await this.drizzle.db
        .select()
        .from(slackIdentities)
        .where(
          and(
            eq(slackIdentities.slackEmail, email.toLowerCase()),
            eq(slackIdentities.workspaceId, workspace.id),
          ),
        )
        .limit(1);

      if (slackIdentity) {
        return {
          platformUserId: slackIdentity.userId,
          slackUserId: slackIdentity.slackUserId,
        };
      }
    }

    return { platformUserId: null, slackUserId: null };
  }

  /**
   * Match a list of participant emails to Slack users.
   * Returns matches with confidence levels and profile info.
   */
  async matchParticipantsToSlack(
    organizationId: string,
    participantEmails: string[],
  ): Promise<SlackRecipientMatch[]> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    const results: SlackRecipientMatch[] = [];

    for (const email of participantEmails) {
      const match = await this.matchSingleParticipant(
        organizationId,
        email,
        workspace?.id ?? null,
      );
      results.push(match);
    }

    this.logger.debug(
      `Matched ${results.filter((r) => r.slackUserId).length}/${results.length} participants to Slack`,
    );

    return results;
  }

  /**
   * Match a single participant email to a Slack user.
   */
  private async matchSingleParticipant(
    organizationId: string,
    email: string,
    workspaceId: string | null,
  ): Promise<SlackRecipientMatch> {
    const normalizedEmail = email.toLowerCase();

    // Default result if no match found
    const noMatch: SlackRecipientMatch = {
      participantEmail: email,
      participantName: this.extractNameFromEmail(email),
      slackUserId: null,
      slackUserName: null,
      slackAvatarUrl: null,
      matchConfidence: 'none',
    };

    if (!workspaceId) {
      return noMatch;
    }

    // Check if we have this user in slackIdentities (high confidence)
    const [identity] = await this.drizzle.db
      .select()
      .from(slackIdentities)
      .where(
        and(
          eq(slackIdentities.slackEmail, normalizedEmail),
          eq(slackIdentities.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    if (identity) {
      // Fetch profile from Slack for avatar
      const profile = await this.fetchSlackUserProfile(
        organizationId,
        identity.slackUserId,
      );

      return {
        participantEmail: email,
        participantName:
          profile?.realName ??
          identity.slackUsername ??
          this.extractNameFromEmail(email),
        slackUserId: identity.slackUserId,
        slackUserName: identity.slackUsername,
        slackAvatarUrl: profile?.avatarUrl ?? null,
        matchConfidence: 'high',
      };
    }

    // Try to find user directly in Slack API (medium confidence)
    try {
      const slackUser = await this.slackApi.lookupUserByEmail(
        organizationId,
        normalizedEmail,
      );

      if (slackUser) {
        return {
          participantEmail: email,
          participantName:
            slackUser.realName ??
            slackUser.name ??
            this.extractNameFromEmail(email),
          slackUserId: slackUser.id,
          slackUserName: slackUser.name ?? null,
          slackAvatarUrl: slackUser.profile?.image72 ?? null,
          matchConfidence: 'medium',
        };
      }
    } catch (error) {
      this.logger.debug(
        `Could not find Slack user for email ${email}: ${error}`,
      );
    }

    return noMatch;
  }

  /**
   * Fetch Slack user profile for avatar and display name.
   */
  private async fetchSlackUserProfile(
    organizationId: string,
    slackUserId: string,
  ): Promise<{ realName: string | null; avatarUrl: string | null } | null> {
    try {
      const user = await this.slackApi.getUserInfo(organizationId, slackUserId);
      if (user) {
        return {
          realName: user.realName ?? user.profile?.realName ?? null,
          avatarUrl: user.profile?.image72 ?? null,
        };
      }
    } catch (error) {
      this.logger.debug(`Could not fetch profile for ${slackUserId}: ${error}`);
    }
    return null;
  }

  /**
   * Extract a display name from an email address.
   */
  private extractNameFromEmail(email: string): string {
    const [localPart] = email.split('@');
    // Convert john.doe or john_doe to "John Doe"
    return localPart
      .replace(/[._-]/g, ' ')
      .split(' ')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');
  }

  private fuzzyMatchByName(
    name: string,
    platformUsers: Array<{ id: string; email: string; name: string | null }>,
  ): { userId: string; confidence: number } | null {
    if (!name) return null;

    const normalizedName = this.normalizeName(name);
    let bestMatch: { userId: string; confidence: number } | null = null;

    for (const user of platformUsers) {
      if (!user.name) continue;

      const normalizedUserName = this.normalizeName(user.name);
      const similarity = this.calculateSimilarity(
        normalizedName,
        normalizedUserName,
      );

      if (
        similarity > 0.7 &&
        (!bestMatch || similarity > bestMatch.confidence)
      ) {
        bestMatch = { userId: user.id, confidence: similarity };
      }
    }

    return bestMatch;
  }

  private normalizeName(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z\s]/g, '')
      .trim()
      .split(/\s+/)
      .sort()
      .join(' ');
  }

  private calculateSimilarity(str1: string, str2: string): number {
    if (str1 === str2) return 1;
    if (!str1 || !str2) return 0;

    const words1 = str1.split(' ');
    const words2 = str2.split(' ');

    let matches = 0;
    for (const word1 of words1) {
      if (words2.includes(word1)) {
        matches++;
      }
    }

    return matches / Math.max(words1.length, words2.length);
  }
}
