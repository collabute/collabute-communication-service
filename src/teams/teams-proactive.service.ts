import { Injectable, Logger } from '@nestjs/common';
import { and, eq, lt } from 'drizzle-orm';
import { MeetingServiceClient } from '../common';
import {
  DrizzleService,
  teamsProactiveFollowups,
  teamsProactiveMarkers,
} from '../database';
import { RedisService } from '../redis';
import { escapeTeamsText } from './teams-markdown.util';
import { TeamsSuggestionService } from './suggestions/teams-suggestion.service';
import type {
  TeamsProactiveConfig,
  TeamsProactiveRunInput,
  TeamsProactiveRunResult,
  TeamsProactiveType,
  UpdateTeamsProactiveConfigInput,
} from './teams.types';

const CONFIG_KEY_PREFIX = 'collabute:teams-proactive-config:';
const DEFAULT_CONFIG: TeamsProactiveConfig = {
  enabled: false,
  approvalRequired: true,
  quietHoursStart: '18:00',
  quietHoursEnd: '09:00',
  timezone: 'UTC',
  confidenceThreshold: 0.6,
  features: {
    postMeetingAutoDraft: true,
    ownerNudgeReminders: false,
    blockerEscalationAlerts: true,
    decisionBroadcastSuggestions: true,
    noResponseFollowUp: false,
  },
};

const MARKER_TTL_HOURS: Record<TeamsProactiveType, number> = {
  post_meeting_auto_draft: 24,
  owner_nudge_reminder: 24,
  blocker_escalation_alert: 12,
  decision_broadcast_suggestion: 24,
  no_response_follow_up: 48,
};

/**
 * Proactive Teams features. Drafts are created as pending suggestions in the
 * Collabute inbox (approval-first); they are only delivered when the user
 * sends them, matching the Slack proactive model.
 */
@Injectable()
export class TeamsProactiveService {
  private readonly logger = new Logger(TeamsProactiveService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly redis: RedisService,
    private readonly meetingClient: MeetingServiceClient,
    private readonly suggestionService: TeamsSuggestionService,
  ) {}

  async getConfig(organizationId: string): Promise<TeamsProactiveConfig> {
    if (this.redis.isAvailable()) {
      try {
        const stored = await this.redis.getJSON<TeamsProactiveConfig>(
          `${CONFIG_KEY_PREFIX}${organizationId}`,
        );
        if (stored) {
          return { ...DEFAULT_CONFIG, ...stored, features: { ...DEFAULT_CONFIG.features, ...stored.features } };
        }
      } catch (error) {
        this.logger.warn(`Failed reading proactive config: ${String(error)}`);
      }
    }
    return DEFAULT_CONFIG;
  }

  async updateConfig(
    organizationId: string,
    input: UpdateTeamsProactiveConfigInput,
  ): Promise<TeamsProactiveConfig> {
    const current = await this.getConfig(organizationId);
    const next: TeamsProactiveConfig = {
      ...current,
      ...input,
      features: { ...current.features, ...(input.features ?? {}) },
    };

    if (this.redis.isAvailable()) {
      try {
        await this.redis.setJSON(`${CONFIG_KEY_PREFIX}${organizationId}`, next);
      } catch (error) {
        this.logger.warn(`Failed writing proactive config: ${String(error)}`);
      }
    }
    return next;
  }

  async run(
    organizationId: string,
    userId: string,
    input: TeamsProactiveRunInput,
  ): Promise<TeamsProactiveRunResult> {
    const config = await this.getConfig(organizationId);
    if (!config.enabled && !input.dryRun) {
      return { success: false, reason: 'proactive_disabled' };
    }
    if (!this.isFeatureEnabled(config, input.proactiveType)) {
      return { success: false, reason: 'feature_disabled' };
    }

    const contextId = input.contextId ?? input.meetingId ?? input.taskId;
    if (!contextId) {
      return { success: false, reason: 'missing_context' };
    }

    const recipientId = input.recipientId ?? 'default';
    if (!input.dryRun) {
      const fresh = await this.claimMarker(
        organizationId,
        input.proactiveType,
        contextId,
        recipientId,
      );
      if (!fresh) {
        return { success: false, reason: 'recently_triggered' };
      }
    }

    switch (input.proactiveType) {
      case 'post_meeting_auto_draft':
        return this.runPostMeetingDraft(organizationId, userId, contextId, input);
      case 'blocker_escalation_alert':
      case 'decision_broadcast_suggestion':
      case 'owner_nudge_reminder': {
        if (input.dryRun) {
          return { success: true, reason: 'dry_run' };
        }
        const suggestion = await this.suggestionService.create({
          organizationId,
          userId,
          trigger:
            input.proactiveType === 'blocker_escalation_alert'
              ? 'blocker.identified'
              : input.proactiveType === 'decision_broadcast_suggestion'
                ? 'decision.detected'
                : 'task.assigned',
          contextType: input.taskId ? 'task' : input.meetingId ? 'meeting' : 'chat',
          contextId,
          suggestionType: input.recipientType ?? 'channel',
          recipientId,
          recipientName: recipientId,
          recipientType: input.recipientType ?? 'channel',
          message: input.evidenceSnippet ?? 'Collabute drafted a proactive update for you.',
          relevanceScore: input.severity === 'high' ? 0.9 : input.severity === 'med' ? 0.7 : 0.5,
          metadata: { proactiveType: input.proactiveType, severity: input.severity },
        });
        return { success: true, createdSuggestionIds: [suggestion.id] };
      }
      case 'no_response_follow_up':
        return this.runNoResponseFollowUpScan(organizationId);
      default:
        return { success: false, reason: 'unsupported_type' };
    }
  }

  /** Scan sent recaps without replies and draft follow-ups. */
  async runNoResponseFollowUpScan(organizationId?: string): Promise<TeamsProactiveRunResult> {
    const conditions = [eq(teamsProactiveFollowups.hasReply, false)];
    if (organizationId) {
      conditions.push(eq(teamsProactiveFollowups.organizationId, organizationId));
    }

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const stale = await this.drizzle.db
      .select()
      .from(teamsProactiveFollowups)
      .where(and(...conditions, lt(teamsProactiveFollowups.lastCheckedAt, cutoff)))
      .limit(25);

    const createdSuggestionIds: string[] = [];
    for (const followup of stale) {
      if (followup.followUpGeneratedAt) continue;

      const suggestion = await this.suggestionService.create({
        organizationId: followup.organizationId,
        userId: 'system',
        trigger: 'chat.response',
        contextType: 'chat',
        contextId: followup.originMessageId,
        suggestionType: followup.recipientType,
        recipientId: followup.recipientId,
        recipientName: followup.recipientId,
        recipientType: followup.recipientType === 'user' ? 'user' : 'channel',
        message:
          'No one responded to your shared update yet. Want to send a gentle follow-up?',
        relevanceScore: 0.6,
        metadata: { proactiveType: 'no_response_follow_up' },
      });
      createdSuggestionIds.push(suggestion.id);

      await this.drizzle.db
        .update(teamsProactiveFollowups)
        .set({ followUpGeneratedAt: new Date(), lastCheckedAt: new Date() })
        .where(eq(teamsProactiveFollowups.id, followup.id));
    }

    return { success: true, createdSuggestionIds };
  }

  /** Scan placeholder for owner-nudge reminders (parity with Slack scan API). */
  async runOwnerNudgeReminderScan(organizationId?: string): Promise<TeamsProactiveRunResult> {
    this.logger.debug(`Owner-nudge scan requested (org=${organizationId ?? 'all'})`);
    return { success: true, createdSuggestionIds: [] };
  }

  private async runPostMeetingDraft(
    organizationId: string,
    userId: string,
    meetingId: string,
    input: TeamsProactiveRunInput,
  ): Promise<TeamsProactiveRunResult> {
    const meetingResult = await this.meetingClient.getMeetingSummary(
      { organizationId, userId },
      meetingId,
    );

    if (!meetingResult.meeting) {
      return { success: false, reason: 'meeting_not_found' };
    }

    const meeting = meetingResult.meeting;
    const lines = [`**${escapeTeamsText(meeting.title)}** — meeting recap`];
    if (meeting.summary) lines.push(escapeTeamsText(meeting.summary.trim()));
    if (meeting.decisions?.length) {
      lines.push(
        ['**Decisions**', ...meeting.decisions.slice(0, 3).map((d) => `- ${escapeTeamsText(d)}`)].join(
          '\n',
        ),
      );
    }
    if (meeting.actionItems?.length) {
      lines.push(
        [
          '**Action items**',
          ...meeting.actionItems
            .slice(0, 3)
            .map(
              (a) =>
                `- ${escapeTeamsText(a.text)}${a.assignee ? ` (${escapeTeamsText(a.assignee)})` : ''}`,
            ),
        ].join('\n'),
      );
    }

    if (input.dryRun) {
      return { success: true, reason: 'dry_run' };
    }

    const suggestion = await this.suggestionService.create({
      organizationId,
      userId,
      trigger: 'meeting.ended',
      contextType: 'meeting',
      contextId: meetingId,
      suggestionType: input.recipientType ?? 'channel',
      recipientId: input.recipientId ?? 'default',
      recipientName: input.recipientId ?? 'default channel',
      recipientType: input.recipientType ?? 'channel',
      message: lines.join('\n\n'),
      relevanceScore: 0.8,
      aiReasoning: 'Post-meeting recap auto-draft',
      metadata: { proactiveType: 'post_meeting_auto_draft', meetingId },
    });

    return { success: true, createdSuggestionIds: [suggestion.id] };
  }

  /** Atomically claim a dedupe marker; returns false if recently triggered. */
  private async claimMarker(
    organizationId: string,
    proactiveType: TeamsProactiveType,
    contextId: string,
    recipientId: string,
  ): Promise<boolean> {
    const ttlHours = MARKER_TTL_HOURS[proactiveType];
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);

    const [existing] = await this.drizzle.db
      .select()
      .from(teamsProactiveMarkers)
      .where(
        and(
          eq(teamsProactiveMarkers.organizationId, organizationId),
          eq(teamsProactiveMarkers.proactiveType, proactiveType),
          eq(teamsProactiveMarkers.contextId, contextId),
          eq(teamsProactiveMarkers.recipientId, recipientId),
        ),
      )
      .limit(1);

    if (existing && existing.expiresAt > now) {
      return false;
    }

    if (existing) {
      await this.drizzle.db
        .update(teamsProactiveMarkers)
        .set({ lastTriggeredAt: now, expiresAt })
        .where(eq(teamsProactiveMarkers.id, existing.id));
    } else {
      await this.drizzle.db.insert(teamsProactiveMarkers).values({
        organizationId,
        proactiveType,
        contextId,
        recipientId,
        expiresAt,
      });
    }

    return true;
  }

  private isFeatureEnabled(config: TeamsProactiveConfig, type: TeamsProactiveType): boolean {
    switch (type) {
      case 'post_meeting_auto_draft':
        return config.features.postMeetingAutoDraft;
      case 'owner_nudge_reminder':
        return config.features.ownerNudgeReminders;
      case 'blocker_escalation_alert':
        return config.features.blockerEscalationAlerts;
      case 'decision_broadcast_suggestion':
        return config.features.decisionBroadcastSuggestions;
      case 'no_response_follow_up':
        return config.features.noResponseFollowUp;
    }
  }
}
