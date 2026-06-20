import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { CurrentUser, InternalAuthGuard, type RequestUser } from '../common';
import { Permission, RequirePermissions } from '../common/guards/permissions.guard';
import { DrizzleService, teamsChannelMonitors } from '../database';
import {
  CreateChannelMonitorSchema,
  UpdateChannelMonitorSchema,
  type ChannelMonitor,
  type CreateChannelMonitorInput,
  type UpdateChannelMonitorInput,
} from './teams.types';

@Controller('teams/channel-monitors')
@UseGuards(InternalAuthGuard)
export class TeamsChannelMonitorsController {
  constructor(private readonly drizzle: DrizzleService) {}

  @Get()
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async list(@CurrentUser() user: RequestUser): Promise<ChannelMonitor[]> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const rows = await this.drizzle.db.query.teamsChannelMonitors.findMany({
      where: eq(teamsChannelMonitors.organizationId, user.organizationId),
      orderBy: [desc(teamsChannelMonitors.updatedAt)],
    });

    return rows.map(this.toResponse);
  }

  @Post()
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async create(
    @CurrentUser() user: RequestUser,
    @Body() input: CreateChannelMonitorInput,
  ): Promise<ChannelMonitor> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = CreateChannelMonitorSchema.parse(input);

    const [existing] = await this.drizzle.db
      .select({ id: teamsChannelMonitors.id })
      .from(teamsChannelMonitors)
      .where(
        and(
          eq(teamsChannelMonitors.organizationId, user.organizationId),
          eq(teamsChannelMonitors.channelId, validated.channelId),
        ),
      )
      .limit(1);

    if (existing) {
      const [updated] = await this.drizzle.db
        .update(teamsChannelMonitors)
        .set({
          teamId: validated.teamId,
          teamName: validated.teamName ?? null,
          channelName: validated.channelName ?? null,
          filterKeywords: validated.filterKeywords ?? null,
          monitorThreads: validated.monitorThreads,
          isActive: true,
        })
        .where(eq(teamsChannelMonitors.id, existing.id))
        .returning();

      return this.toResponse(updated);
    }

    const [created] = await this.drizzle.db
      .insert(teamsChannelMonitors)
      .values({
        organizationId: user.organizationId,
        teamId: validated.teamId,
        teamName: validated.teamName ?? null,
        channelId: validated.channelId,
        channelName: validated.channelName ?? null,
        filterKeywords: validated.filterKeywords ?? null,
        monitorThreads: validated.monitorThreads,
      })
      .returning();

    return this.toResponse(created);
  }

  @Patch(':id')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() input: UpdateChannelMonitorInput,
  ): Promise<ChannelMonitor> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const validated = UpdateChannelMonitorSchema.parse(input);
    const [updated] = await this.drizzle.db
      .update(teamsChannelMonitors)
      .set({
        ...(validated.isActive !== undefined ? { isActive: validated.isActive } : {}),
        ...(validated.filterKeywords !== undefined
          ? { filterKeywords: validated.filterKeywords }
          : {}),
        ...(validated.monitorThreads !== undefined
          ? { monitorThreads: validated.monitorThreads }
          : {}),
      })
      .where(
        and(
          eq(teamsChannelMonitors.id, id),
          eq(teamsChannelMonitors.organizationId, user.organizationId),
        ),
      )
      .returning();

    if (!updated) {
      throw new BadRequestException('Channel monitor not found');
    }

    return this.toResponse(updated);
  }

  @Delete(':id')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async remove(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
  ): Promise<{ success: boolean }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const deleted = await this.drizzle.db
      .delete(teamsChannelMonitors)
      .where(
        and(
          eq(teamsChannelMonitors.id, id),
          eq(teamsChannelMonitors.organizationId, user.organizationId),
        ),
      )
      .returning({ id: teamsChannelMonitors.id });

    return { success: deleted.length > 0 };
  }

  private toResponse(row: typeof teamsChannelMonitors.$inferSelect): ChannelMonitor {
    return {
      id: row.id,
      organizationId: row.organizationId,
      teamId: row.teamId,
      teamName: row.teamName,
      channelId: row.channelId,
      channelName: row.channelName,
      isActive: row.isActive,
      filterKeywords: row.filterKeywords,
      monitorThreads: row.monitorThreads,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
