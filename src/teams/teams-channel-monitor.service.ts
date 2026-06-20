import { Injectable, Logger } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import { getDb, schema } from '../inngest/db';

const { teamsChannelMonitors, teamsTenants } = schema;

type ChannelMonitor = InferSelectModel<typeof teamsChannelMonitors>;
type InsertChannelMonitor = InferInsertModel<typeof teamsChannelMonitors>;

export interface CreateMonitorInput {
  teamId: string;
  teamName?: string;
  channelId: string;
  channelName?: string;
  filterKeywords?: string[];
  monitorThreads?: boolean;
}

export interface UpdateMonitorInput {
  isActive?: boolean;
  filterKeywords?: string[];
  monitorThreads?: boolean;
}

@Injectable()
export class TeamsChannelMonitorService {
  private readonly logger = new Logger(TeamsChannelMonitorService.name);

  /** In-memory cache: orgId → { channels, cachedAt } */
  private monitorCache = new Map<string, { channels: Set<string>; cachedAt: number }>();
  private readonly CACHE_TTL_MS = 5 * 60 * 1000;

  async listByOrganization(organizationId: string): Promise<ChannelMonitor[]> {
    const db = getDb();
    return db
      .select()
      .from(teamsChannelMonitors)
      .where(eq(teamsChannelMonitors.organizationId, organizationId));
  }

  async create(organizationId: string, input: CreateMonitorInput): Promise<ChannelMonitor> {
    const db = getDb();

    const [tenant] = await db
      .select({ id: teamsTenants.id })
      .from(teamsTenants)
      .where(eq(teamsTenants.organizationId, organizationId))
      .limit(1);

    if (!tenant) {
      throw new Error('Microsoft Teams tenant not found for this organization');
    }

    const data: InsertChannelMonitor = {
      organizationId,
      teamId: input.teamId,
      teamName: input.teamName,
      channelId: input.channelId,
      channelName: input.channelName,
      filterKeywords: input.filterKeywords ?? null,
      monitorThreads: input.monitorThreads ?? true,
    };

    const [monitor] = await db
      .insert(teamsChannelMonitors)
      .values(data)
      .onConflictDoUpdate({
        target: [teamsChannelMonitors.organizationId, teamsChannelMonitors.channelId],
        set: {
          teamId: data.teamId,
          teamName: data.teamName,
          channelName: data.channelName,
          filterKeywords: data.filterKeywords,
          monitorThreads: data.monitorThreads,
          isActive: true,
        },
      })
      .returning();

    this.invalidateCache(organizationId);
    this.logger.log(`Monitor created: org=${organizationId}, channel=${input.channelId}`);
    return monitor;
  }

  async update(
    id: string,
    organizationId: string,
    input: UpdateMonitorInput,
  ): Promise<ChannelMonitor | null> {
    const db = getDb();

    const set: Partial<InsertChannelMonitor> = {};
    if (input.isActive !== undefined) set.isActive = input.isActive;
    if (input.filterKeywords !== undefined) set.filterKeywords = input.filterKeywords;
    if (input.monitorThreads !== undefined) set.monitorThreads = input.monitorThreads;

    const [updated] = await db
      .update(teamsChannelMonitors)
      .set(set)
      .where(
        and(
          eq(teamsChannelMonitors.id, id),
          eq(teamsChannelMonitors.organizationId, organizationId),
        ),
      )
      .returning();

    if (updated) {
      this.invalidateCache(organizationId);
    }

    return updated ?? null;
  }

  async remove(id: string, organizationId: string): Promise<boolean> {
    const db = getDb();

    const deleted = await db
      .delete(teamsChannelMonitors)
      .where(
        and(
          eq(teamsChannelMonitors.id, id),
          eq(teamsChannelMonitors.organizationId, organizationId),
        ),
      )
      .returning({ id: teamsChannelMonitors.id });

    if (deleted.length > 0) {
      this.invalidateCache(organizationId);
    }

    return deleted.length > 0;
  }

  /**
   * Check if a channel is monitored for an organization.
   * Uses in-memory cache for zero-cost filtering at ingestion.
   */
  async isChannelMonitored(organizationId: string, channelId: string): Promise<boolean> {
    const cached = this.monitorCache.get(organizationId);
    if (cached && Date.now() - cached.cachedAt < this.CACHE_TTL_MS) {
      return cached.channels.has(channelId);
    }

    const db = getDb();
    const monitors = await db
      .select({ channelId: teamsChannelMonitors.channelId })
      .from(teamsChannelMonitors)
      .where(
        and(
          eq(teamsChannelMonitors.organizationId, organizationId),
          eq(teamsChannelMonitors.isActive, true),
        ),
      );

    const channelSet = new Set(monitors.map((m) => m.channelId));
    this.monitorCache.set(organizationId, { channels: channelSet, cachedAt: Date.now() });

    return channelSet.has(channelId);
  }

  async getFilterKeywords(organizationId: string, channelId: string): Promise<string[] | null> {
    const db = getDb();
    const [monitor] = await db
      .select({ filterKeywords: teamsChannelMonitors.filterKeywords })
      .from(teamsChannelMonitors)
      .where(
        and(
          eq(teamsChannelMonitors.organizationId, organizationId),
          eq(teamsChannelMonitors.channelId, channelId),
          eq(teamsChannelMonitors.isActive, true),
        ),
      )
      .limit(1);

    return monitor?.filterKeywords ?? null;
  }

  private invalidateCache(organizationId: string): void {
    this.monitorCache.delete(organizationId);
  }
}
