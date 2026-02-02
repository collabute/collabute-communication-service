import { Injectable, Logger } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import { getDb, schema } from '../inngest/db';

const { slackChannelMonitors, slackWorkspaces } = schema;

type ChannelMonitor = InferSelectModel<typeof slackChannelMonitors>;
type InsertChannelMonitor = InferInsertModel<typeof slackChannelMonitors>;

export interface CreateMonitorInput {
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
export class SlackChannelMonitorService {
  private readonly logger = new Logger(SlackChannelMonitorService.name);

  /** In-memory cache: orgId → { channels, cachedAt } */
  private monitorCache = new Map<string, { channels: Set<string>; cachedAt: number }>();
  /** Cache TTL in milliseconds (5 minutes) */
  private readonly CACHE_TTL_MS = 5 * 60 * 1000;

  async listByOrganization(organizationId: string): Promise<ChannelMonitor[]> {
    const db = getDb();
    return db
      .select()
      .from(slackChannelMonitors)
      .where(eq(slackChannelMonitors.organizationId, organizationId));
  }

  async create(
    organizationId: string,
    input: CreateMonitorInput,
  ): Promise<ChannelMonitor> {
    const db = getDb();

    // Validate workspace exists for this org
    const [workspace] = await db
      .select({ id: slackWorkspaces.id })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new Error('Slack workspace not found for this organization');
    }

    const data: InsertChannelMonitor = {
      organizationId,
      channelId: input.channelId,
      channelName: input.channelName,
      filterKeywords: input.filterKeywords ?? null,
      monitorThreads: input.monitorThreads ?? true,
    };

    const [monitor] = await db
      .insert(slackChannelMonitors)
      .values(data)
      .onConflictDoUpdate({
        target: [
          slackChannelMonitors.organizationId,
          slackChannelMonitors.channelId,
        ],
        set: {
          channelName: data.channelName,
          filterKeywords: data.filterKeywords,
          monitorThreads: data.monitorThreads,
          isActive: true,
        },
      })
      .returning();

    this.invalidateCache(organizationId);
    this.logger.log(
      `Monitor created: org=${organizationId}, channel=${input.channelId}`,
    );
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
    if (input.filterKeywords !== undefined)
      set.filterKeywords = input.filterKeywords;
    if (input.monitorThreads !== undefined)
      set.monitorThreads = input.monitorThreads;

    const [updated] = await db
      .update(slackChannelMonitors)
      .set(set)
      .where(
        and(
          eq(slackChannelMonitors.id, id),
          eq(slackChannelMonitors.organizationId, organizationId),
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
      .delete(slackChannelMonitors)
      .where(
        and(
          eq(slackChannelMonitors.id, id),
          eq(slackChannelMonitors.organizationId, organizationId),
        ),
      )
      .returning({ id: slackChannelMonitors.id });

    if (deleted.length > 0) {
      this.invalidateCache(organizationId);
    }

    return deleted.length > 0;
  }

  /**
   * Check if a channel is monitored for an organization.
   * Uses in-memory cache for zero-cost filtering at ingestion.
   */
  async isChannelMonitored(
    organizationId: string,
    channelId: string,
  ): Promise<boolean> {
    const cached = this.monitorCache.get(organizationId);
    if (cached && Date.now() - cached.cachedAt < this.CACHE_TTL_MS) {
      return cached.channels.has(channelId);
    }

    // Cache miss — load all active monitors for this org
    const db = getDb();
    const monitors = await db
      .select({ channelId: slackChannelMonitors.channelId })
      .from(slackChannelMonitors)
      .where(
        and(
          eq(slackChannelMonitors.organizationId, organizationId),
          eq(slackChannelMonitors.isActive, true),
        ),
      );

    const channelSet = new Set(monitors.map((m) => m.channelId));
    this.monitorCache.set(organizationId, { channels: channelSet, cachedAt: Date.now() });

    return channelSet.has(channelId);
  }

  /**
   * Get filter keywords for a specific channel monitor.
   */
  async getFilterKeywords(
    organizationId: string,
    channelId: string,
  ): Promise<string[] | null> {
    const db = getDb();
    const [monitor] = await db
      .select({ filterKeywords: slackChannelMonitors.filterKeywords })
      .from(slackChannelMonitors)
      .where(
        and(
          eq(slackChannelMonitors.organizationId, organizationId),
          eq(slackChannelMonitors.channelId, channelId),
          eq(slackChannelMonitors.isActive, true),
        ),
      )
      .limit(1);

    return monitor?.filterKeywords ?? null;
  }

  private invalidateCache(organizationId: string): void {
    this.monitorCache.delete(organizationId);
  }
}
