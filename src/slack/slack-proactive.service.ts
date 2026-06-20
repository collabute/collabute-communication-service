import { Injectable, Logger } from '@nestjs/common';
import {
  DrizzleService,
  meetings,
  slackIdentities,
  slackMessageThreads,
  slackProactiveFollowups,
  slackProactiveMarkers,
  slackSuggestions,
  slackWorkspaces,
  tasks,
  users,
} from '../database';
import { and, eq } from 'drizzle-orm';
import { MeetingServiceClient } from '../common';
import { RedisService } from '../redis';
import { SlackApiService } from './slack-api.service';
import { inngest } from '../inngest/inngest.client';
import { INNGEST_EVENTS } from '../inngest/inngest.types';
import type {
  SlackProactiveConfig,
  SlackProactiveRunInput,
  SlackProactiveRunResult,
} from './slack.types';

interface DraftSuggestion {
  trigger: string;
  contextType: 'meeting' | 'task' | 'action_item' | 'chat' | 'blocker';
  contextId: string;
  recipientType: 'user' | 'channel';
  recipientId: string;
  recipientName: string;
  message: string;
  priority: 'low' | 'medium' | 'high';
  whySuggested: string;
  originMessageId?: string;
}

const DEFAULT_PROACTIVE_CONFIG: SlackProactiveConfig = {
  enabled: true,
  approvalRequired: true,
  quietHoursStart: '18:00',
  quietHoursEnd: '09:00',
  timezone: 'UTC',
  confidenceThreshold: 0.75,
  features: {
    postMeetingAutoDraft: true,
    ownerNudgeReminders: true,
    blockerEscalationAlerts: true,
    decisionBroadcastSuggestions: true,
    noResponseFollowUp: true,
  },
};

const DEDUPE_WINDOW_SECONDS = 60 * 60 * 24;

// Slack mrkdwn requires escaping these three characters in interpolated text
// so user-controlled values cannot inject links or break formatting.
// https://api.slack.com/reference/surfaces/formatting#escaping
function escapeSlackText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Slack `<url|text>` link markup is broken by a `>` or `|` in the URL. Only
// accept well-formed http(s) URLs; reject anything else so a malformed/
// attacker-controlled ticketUrl cannot break out of the link markup.
function toSafeSlackLinkUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.href.includes('>') || parsed.href.includes('|')) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

@Injectable()
export class SlackProactiveService {
  private readonly logger = new Logger(SlackProactiveService.name);
  private readonly configMemory = new Map<string, SlackProactiveConfig>();
  private readonly markerMemory = new Map<string, number>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly redis: RedisService,
    private readonly meetingClient: MeetingServiceClient,
    private readonly slackApi: SlackApiService,
  ) {}

  async getConfig(organizationId: string): Promise<SlackProactiveConfig> {
    const key = this.configKey(organizationId);

    const cached = await this.getStoredJSON<SlackProactiveConfig>(key);
    if (cached) {
      return {
        ...DEFAULT_PROACTIVE_CONFIG,
        ...cached,
        features: {
          ...DEFAULT_PROACTIVE_CONFIG.features,
          ...(cached.features ?? {}),
        },
      };
    }

    const memoryConfig = this.configMemory.get(organizationId);
    if (memoryConfig) return memoryConfig;

    return DEFAULT_PROACTIVE_CONFIG;
  }

  async updateConfig(
    organizationId: string,
    updates: Partial<Omit<SlackProactiveConfig, 'features'>> & {
      features?: Partial<SlackProactiveConfig['features']>;
    },
  ): Promise<SlackProactiveConfig> {
    const current = await this.getConfig(organizationId);
    const next: SlackProactiveConfig = {
      ...current,
      ...updates,
      features: {
        ...current.features,
        ...(updates.features ?? {}),
      },
    };

    this.configMemory.set(organizationId, next);
    await this.setStoredJSON(this.configKey(organizationId), next);
    return next;
  }

  async run(
    organizationId: string,
    userId: string,
    input: SlackProactiveRunInput,
  ): Promise<SlackProactiveRunResult> {
    const config = await this.getConfig(organizationId);
    if (!config.enabled) {
      return { success: false, reason: 'Slack proactive automation is disabled' };
    }

    if (!this.isFeatureEnabled(config, input.proactiveType)) {
      return {
        success: false,
        reason: `Feature ${input.proactiveType} is disabled in proactive config`,
      };
    }

    const draft = await this.buildDraftSuggestion(
      organizationId,
      userId,
      input,
      config.confidenceThreshold,
    );
    if (!draft) {
      return {
        success: true,
        createdSuggestionIds: [],
        reason: 'No draft was generated for the given context',
      };
    }

    const dedupeKey = this.buildDedupeKey(
      organizationId,
      input.proactiveType,
      draft.contextId,
      draft.recipientId,
    );

    if (
      await this.hasRecentMarker(
        organizationId,
        input.proactiveType,
        draft.contextId,
        draft.recipientId,
        dedupeKey,
      )
    ) {
      return {
        success: true,
        createdSuggestionIds: [],
        reason: 'Skipped due to dedupe window',
      };
    }

    if (input.dryRun) {
      return {
        success: true,
        createdSuggestionIds: [],
      };
    }

    const now = new Date();
    const quietWindow = this.getQuietWindow(config, now);
    const startsSnoozed = quietWindow.inQuietHours && quietWindow.wakeAt !== null;
    const expiresAt = new Date(now.getTime() + DEDUPE_WINDOW_SECONDS * 1000);
    const scheduledForIso =
      startsSnoozed && quietWindow.wakeAt ? quietWindow.wakeAt.toISOString() : null;

    const metadata: Record<string, unknown> = {
      proactiveType: input.proactiveType,
      priority: draft.priority,
      dedupeKey,
      scheduledFor: scheduledForIso,
      originMessageId: draft.originMessageId ?? null,
      whySuggested: draft.whySuggested,
      source: 'proactive',
    };
    if (input.proactiveType === 'blocker_escalation_alert') {
      if (input.severity) metadata.severity = input.severity;
      if (input.evidenceSnippet) metadata.evidenceSnippet = input.evidenceSnippet;
    }

    const [created] = await this.drizzle.db
      .insert(slackSuggestions)
      .values({
        organizationId,
        userId,
        trigger: draft.trigger,
        contextType: draft.contextType,
        contextId: draft.contextId,
        suggestionType: draft.recipientType === 'channel' ? 'channel' : 'dm',
        recipientId: draft.recipientId,
        recipientName: draft.recipientName,
        recipientType: draft.recipientType,
        message: draft.message,
        messageBlocks: null,
        status: startsSnoozed ? 'snoozed' : 'pending',
        relevanceScore: 0.9,
        aiReasoning: draft.whySuggested,
        metadata,
        actedAt: startsSnoozed ? quietWindow.wakeAt : null,
        expiresAt,
      })
      .returning({
        id: slackSuggestions.id,
        contextType: slackSuggestions.contextType,
        contextId: slackSuggestions.contextId,
        message: slackSuggestions.message,
      });

    if (!created) {
      this.logger.error(
        `Failed to create proactive suggestion (${input.proactiveType}) for org ${organizationId}`,
      );
      return { success: false, reason: 'Failed to persist proactive suggestion' };
    }

    await this.setRecentMarker(
      organizationId,
      input.proactiveType,
      draft.contextId,
      draft.recipientId,
      dedupeKey,
    );

    if (!startsSnoozed) {
      await inngest.send({
        name: INNGEST_EVENTS.SUGGESTION_CREATED,
        data: {
          suggestionId: created.id,
          organizationId,
          userId,
          contextType: created.contextType,
          contextId: created.contextId,
          preview: created.message.slice(0, 100),
        },
      });
    }

    return {
      success: true,
      createdSuggestionIds: [created.id],
    };
  }

  async runOwnerNudgeReminderScan(organizationId?: string): Promise<{
    evaluated: number;
    created: number;
  }> {
    const now = Date.now();
    const rows = await this.drizzle.db
      .select({
        taskId: tasks.id,
        taskTitle: tasks.title,
        dueDate: tasks.dueDate,
        assigneeId: tasks.assigneeId,
        assigneeName: users.name,
        slackUserId: slackIdentities.slackUserId,
        organizationId: meetings.organizationId,
      })
      .from(tasks)
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .innerJoin(users, eq(tasks.assigneeId, users.id))
      .innerJoin(slackIdentities, eq(slackIdentities.userId, users.id))
      .innerJoin(
        slackWorkspaces,
        and(
          eq(slackWorkspaces.id, slackIdentities.workspaceId),
          eq(slackWorkspaces.organizationId, meetings.organizationId),
        ),
      );

    let evaluated = 0;
    let created = 0;
    for (const row of rows) {
      if (organizationId && row.organizationId !== organizationId) continue;
      if (!row.assigneeId || !row.slackUserId || !row.dueDate) continue;

      const dueAt = new Date(row.dueDate).getTime();
      const deltaHours = (dueAt - now) / (60 * 60 * 1000);
      const inWindow =
        (deltaHours > 0 && deltaHours <= 24) ||
        (deltaHours <= -24 && deltaHours > -72) ||
        deltaHours <= -72;

      if (!inWindow) continue;

      evaluated += 1;
      const result = await this.run(row.organizationId, row.assigneeId, {
        proactiveType: 'owner_nudge_reminder',
        taskId: row.taskId,
        recipientType: 'user',
        recipientId: row.slackUserId,
        dryRun: false,
      });

      if (result.createdSuggestionIds?.length) {
        created += result.createdSuggestionIds.length;
      }
    }

    return { evaluated, created };
  }

  async runNoResponseFollowUpScan(organizationId?: string): Promise<{
    evaluated: number;
    created: number;
    replied: number;
  }> {
    const now = Date.now();
    const rows = await this.drizzle.db.query.slackProactiveFollowups.findMany({
      where: organizationId
        ? and(
            eq(slackProactiveFollowups.organizationId, organizationId),
            eq(slackProactiveFollowups.hasReply, false),
          )
        : eq(slackProactiveFollowups.hasReply, false),
    });

    let evaluated = 0;
    let created = 0;
    let replied = 0;

    for (const row of rows) {
      if (row.followUpGeneratedAt) continue;

      const ageMs = now - row.createdAt.getTime();
      if (ageMs < DEDUPE_WINDOW_SECONDS * 1000) continue;

      evaluated += 1;
      const thread = await this.drizzle.db
        .select({ lastReplyTs: slackMessageThreads.lastReplyTs })
        .from(slackMessageThreads)
        .innerJoin(
          slackWorkspaces,
          and(
            eq(slackMessageThreads.workspaceId, slackWorkspaces.id),
            eq(slackWorkspaces.organizationId, row.organizationId),
          ),
        )
        .where(
          and(
            eq(slackMessageThreads.channelId, row.originChannelId),
            eq(slackMessageThreads.messageTs, row.originMessageTs),
          ),
        )
        .limit(1);

      const lastReplyTs = thread[0]?.lastReplyTs;
      if (lastReplyTs && Number(lastReplyTs) > Number(row.originMessageTs)) {
        replied += 1;
        await this.drizzle.db
          .update(slackProactiveFollowups)
          .set({ hasReply: true, lastCheckedAt: new Date() })
          .where(eq(slackProactiveFollowups.id, row.id));
        continue;
      }

      const result = await this.run(row.organizationId, 'system', {
        proactiveType: 'no_response_follow_up',
        contextId: row.originMessageId,
        recipientType: row.recipientType as 'user' | 'channel',
        recipientId: row.recipientId,
        dryRun: false,
      });

      if (result.createdSuggestionIds?.length) {
        created += result.createdSuggestionIds.length;
        await this.drizzle.db
          .update(slackProactiveFollowups)
          .set({
            followUpGeneratedAt: new Date(),
            lastCheckedAt: new Date(),
          })
          .where(eq(slackProactiveFollowups.id, row.id));
      }
    }

    return { evaluated, created, replied };
  }

  async createBlockerTicketSuggestion(input: {
    organizationId: string;
    userId: string;
    sessionId: string;
    ticketKey: string;
    ticketUrl: string;
    ticketTitle: string;
    blockerTitle: string;
    meetingTitle?: string;
  }): Promise<{
    slackSuggestionId: string;
    recipientName: string;
    recipientType: 'user' | 'channel';
    message: string;
    whySuggested: string;
  } | null> {
    const recipient = await this.resolveRecipient(input.organizationId, 'channel');
    if (!recipient) return null;

    const whySuggested =
      'Ticket was created from a guided blocker escalation. Review before notifying the team.';

    // Idempotency: a retried escalation for the same session must not create a
    // duplicate suggestion (and re-fire the SUGGESTION_CREATED event).
    const [existing] = await this.drizzle.db
      .select({
        id: slackSuggestions.id,
        message: slackSuggestions.message,
        recipientName: slackSuggestions.recipientName,
        recipientType: slackSuggestions.recipientType,
      })
      .from(slackSuggestions)
      .where(
        and(
          eq(slackSuggestions.organizationId, input.organizationId),
          eq(slackSuggestions.contextType, 'blocker'),
          eq(slackSuggestions.contextId, input.sessionId),
          eq(slackSuggestions.trigger, 'blocker.ticket_created'),
        ),
      )
      .limit(1);
    if (existing) {
      return {
        slackSuggestionId: existing.id,
        recipientName: existing.recipientName,
        recipientType: existing.recipientType as 'user' | 'channel',
        message: existing.message,
        whySuggested,
      };
    }

    const meetingLine = input.meetingTitle
      ? `From *${escapeSlackText(input.meetingTitle)}*. `
      : '';
    const safeTicketUrl = toSafeSlackLinkUrl(input.ticketUrl);
    const ticketLabel = escapeSlackText(input.ticketKey);
    // Fall back to plain bold text if the URL is malformed so it can never
    // break out of the <url|text> markup.
    const ticketLink = safeTicketUrl ? `<${safeTicketUrl}|${ticketLabel}>` : `*${ticketLabel}*`;
    const message = [
      '*Blocker escalated — ticket created*',
      `${meetingLine}Logged *${escapeSlackText(input.blockerTitle)}* as ${ticketLink}.`,
      `Can someone own the next step on *${escapeSlackText(input.ticketTitle)}*?`,
    ].join('\n');

    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const [created] = await this.drizzle.db
      .insert(slackSuggestions)
      .values({
        organizationId: input.organizationId,
        userId: input.userId,
        trigger: 'blocker.ticket_created',
        contextType: 'blocker',
        contextId: input.sessionId,
        suggestionType: recipient.type === 'channel' ? 'channel' : 'dm',
        recipientId: recipient.id,
        recipientName: recipient.name,
        recipientType: recipient.type,
        message,
        messageBlocks: null,
        status: 'pending',
        relevanceScore: 0.92,
        aiReasoning: whySuggested,
        metadata: {
          source: 'blocker_escalation_flow',
          ticketKey: input.ticketKey,
          ticketUrl: input.ticketUrl,
          ticketTitle: input.ticketTitle,
          blockerTitle: input.blockerTitle,
          meetingTitle: input.meetingTitle ?? null,
          sessionId: input.sessionId,
        },
        expiresAt,
      })
      .returning({
        id: slackSuggestions.id,
        message: slackSuggestions.message,
      });

    if (!created) {
      this.logger.error(
        `Failed to create blocker ticket suggestion for session ${input.sessionId}`,
      );
      return null;
    }

    await inngest.send({
      name: INNGEST_EVENTS.SUGGESTION_CREATED,
      data: {
        suggestionId: created.id,
        organizationId: input.organizationId,
        userId: input.userId,
        contextType: 'blocker',
        contextId: input.sessionId,
        preview: created.message.slice(0, 100),
      },
    });

    return {
      slackSuggestionId: created.id,
      recipientName: recipient.name,
      recipientType: recipient.type,
      message: created.message,
      whySuggested,
    };
  }

  private async buildDraftSuggestion(
    organizationId: string,
    userId: string,
    input: SlackProactiveRunInput,
    confidenceThreshold: number,
  ): Promise<DraftSuggestion | null> {
    switch (input.proactiveType) {
      case 'post_meeting_auto_draft':
        return this.buildPostMeetingDraft(organizationId, userId, input, confidenceThreshold);
      case 'owner_nudge_reminder':
        return this.buildOwnerNudgeDraft(organizationId, input);
      case 'blocker_escalation_alert':
        return this.buildBlockerDraft(organizationId, input);
      case 'decision_broadcast_suggestion':
        return this.buildDecisionDraft(organizationId, userId, input, confidenceThreshold);
      case 'no_response_follow_up':
        return this.buildNoResponseDraft(organizationId, input);
      default:
        return null;
    }
  }

  private async buildPostMeetingDraft(
    organizationId: string,
    userId: string,
    input: SlackProactiveRunInput,
    confidenceThreshold: number,
  ): Promise<DraftSuggestion | null> {
    const meetingId = input.meetingId ?? input.contextId;
    if (!meetingId) return null;

    const meetingResult = await this.meetingClient.getMeetingSummary(
      { organizationId, userId },
      meetingId,
    );
    const meeting = meetingResult.meeting;
    if (!meeting || !meeting.summary) return null;

    const quality = this.scoreSummaryQuality(meeting.summary);
    if (quality < confidenceThreshold) return null;

    const recipient = await this.resolveRecipient(
      organizationId,
      input.recipientType ?? 'channel',
      input.recipientId,
    );
    if (!recipient) return null;

    const decisions = (meeting.decisions ?? []).slice(0, 3);
    const actionItems = (meeting.actionItems ?? []).slice(0, 3);
    const lines = [
      `*Meeting recap: ${escapeSlackText(meeting.title)}*`,
      escapeSlackText(meeting.summary),
    ];
    if (decisions.length > 0) {
      lines.push(
        ['*Decisions*', ...decisions.map((d) => `- ${escapeSlackText(d)}`)].join('\n'),
      );
    }
    if (actionItems.length > 0) {
      lines.push(
        ['*Next steps*', ...actionItems.map((item) => `- ${escapeSlackText(item.text)}`)].join(
          '\n',
        ),
      );
    }

    return {
      trigger: 'meeting.ended',
      contextType: 'meeting',
      contextId: meetingId,
      recipientType: recipient.type,
      recipientId: recipient.id,
      recipientName: recipient.name,
      message: lines.join('\n\n'),
      priority: 'medium',
      whySuggested:
        'Meeting completed with a high-confidence summary. Draft recap is ready for review.',
    };
  }

  private async buildOwnerNudgeDraft(
    organizationId: string,
    input: SlackProactiveRunInput,
  ): Promise<DraftSuggestion | null> {
    const taskId = input.taskId ?? input.contextId;
    if (!taskId || input.recipientType !== 'user' || !input.recipientId) {
      return null;
    }

    const recipient = await this.resolveRecipient(organizationId, 'user', input.recipientId);
    if (!recipient) return null;

    const [taskRow] = await this.drizzle.db
      .select({ title: tasks.title })
      .from(tasks)
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .where(and(eq(tasks.id, taskId), eq(meetings.organizationId, organizationId)))
      .limit(1);
    const taskLabel = taskRow?.title ?? taskId;

    return {
      trigger: 'task.assigned',
      contextType: 'task',
      contextId: taskId,
      recipientType: 'user',
      recipientId: recipient.id,
      recipientName: recipient.name,
      message: `Quick reminder on *${escapeSlackText(taskLabel)}*: could you post an update or revised due date?`,
      priority: 'medium',
      whySuggested:
        'Owner nudge window matched (due soon/overdue) and reminder throttle allows one nudge.',
    };
  }

  private async buildBlockerDraft(
    organizationId: string,
    input: SlackProactiveRunInput,
  ): Promise<DraftSuggestion | null> {
    const contextId = input.contextId ?? input.taskId ?? input.meetingId;
    if (!contextId) return null;

    const recipient = await this.resolveRecipient(
      organizationId,
      input.recipientType ?? 'channel',
      input.recipientId,
    );
    if (!recipient) return null;

    const severity = input.severity ?? 'med';
    const evidenceSnippet = input.evidenceSnippet?.trim();
    const priority: DraftSuggestion['priority'] =
      severity === 'high' ? 'high' : severity === 'low' ? 'low' : 'medium';

    return {
      trigger: 'blocker.identified',
      contextType: 'blocker',
      contextId,
      recipientType: recipient.type,
      recipientId: recipient.id,
      recipientName: recipient.name,
      message: [
        `*Blocker alert (${severity})*`,
        evidenceSnippet
          ? `Evidence: "${escapeSlackText(evidenceSnippet)}"`
          : 'A blocker signal was detected and may impact delivery timeline.',
        'Please review and assign an owner for resolution.',
      ].join('\n'),
      priority,
      whySuggested: evidenceSnippet
        ? `Blocker language confidence crossed threshold. Evidence: "${evidenceSnippet}"`
        : 'Blocker language confidence crossed threshold and escalation route is configured.',
    };
  }

  private async buildDecisionDraft(
    organizationId: string,
    userId: string,
    input: SlackProactiveRunInput,
    confidenceThreshold: number,
  ): Promise<DraftSuggestion | null> {
    const meetingId = input.meetingId ?? input.contextId;
    if (!meetingId) return null;

    const meetingResult = await this.meetingClient.getMeetingSummary(
      { organizationId, userId },
      meetingId,
    );
    const meeting = meetingResult.meeting;
    if (!meeting || !meeting.decisions?.length) return null;

    const quality = this.scoreSummaryQuality(meeting.summary ?? '');
    if (quality < confidenceThreshold) return null;

    const recipient = await this.resolveRecipient(
      organizationId,
      input.recipientType ?? 'channel',
      input.recipientId,
    );
    if (!recipient) return null;

    const decision = meeting.decisions[0];
    return {
      trigger: 'meeting.ended',
      contextType: 'meeting',
      contextId: meetingId,
      recipientType: recipient.type,
      recipientId: recipient.id,
      recipientName: recipient.name,
      message: [
        '*Decision broadcast draft*',
        `Decision: ${escapeSlackText(decision)}`,
        'Owner: (add owner)',
        'Next step: (add next step and due date)',
      ].join('\n'),
      priority: 'medium',
      whySuggested:
        'Decision detection confidence crossed threshold and impacted audience was inferred.',
    };
  }

  private async buildNoResponseDraft(
    organizationId: string,
    input: SlackProactiveRunInput,
  ): Promise<DraftSuggestion | null> {
    const originMessageId = input.contextId;
    if (!originMessageId) return null;

    const followup = await this.drizzle.db.query.slackProactiveFollowups.findFirst({
      where: and(
        eq(slackProactiveFollowups.organizationId, organizationId),
        eq(slackProactiveFollowups.originMessageId, originMessageId),
      ),
    });

    const recipientType =
      input.recipientType ??
      (followup?.recipientType as 'user' | 'channel' | undefined) ??
      'channel';
    const recipientId = input.recipientId ?? followup?.recipientId;

    const recipient = await this.resolveRecipient(organizationId, recipientType, recipientId);
    if (!recipient) return null;

    return {
      trigger: 'chat.response',
      contextType: 'chat',
      contextId: originMessageId,
      recipientType: recipient.type,
      recipientId: recipient.id,
      recipientName: recipient.name,
      message:
        'Quick follow-up on the recap above: could you confirm alignment or flag any changes needed?',
      priority: 'low',
      whySuggested:
        'No response window elapsed for the original recap message and follow-up cap allows one reminder.',
      originMessageId,
    };
  }

  private async resolveRecipient(
    organizationId: string,
    type: 'user' | 'channel',
    recipientId?: string,
  ): Promise<{ type: 'user' | 'channel'; id: string; name: string } | null> {
    if (type === 'channel') {
      const channelId =
        recipientId && recipientId !== 'default'
          ? recipientId
          : await this.resolveDefaultChannelId(organizationId);
      if (!channelId) return null;

      const channel = await this.slackApi.getChannelInfo(organizationId, channelId);
      if (!channel || !channel.isMember) return null;

      return {
        type: 'channel',
        id: channel.id,
        name: channel.name,
      };
    }

    if (!recipientId || recipientId === 'default') return null;

    const user = await this.slackApi.getUserInfo(organizationId, recipientId);
    if (!user || user.isDeleted || user.isBot) return null;

    return {
      type: 'user',
      id: user.id,
      name: user.realName ?? user.name,
    };
  }

  private async resolveDefaultChannelId(organizationId: string): Promise<string | null> {
    const channels = await this.slackApi.listChannels(organizationId);
    if (!channels.length) return null;

    const preferredNames = new Set(['general', 'team-updates', 'announcements']);
    const preferred = channels.find(
      (channel) => channel.isMember && preferredNames.has(channel.name),
    );
    if (preferred) return preferred.id;

    const firstMemberChannel = channels.find((channel) => channel.isMember);
    return firstMemberChannel?.id ?? channels[0]?.id ?? null;
  }

  private scoreSummaryQuality(summary: string): number {
    const normalized = summary.trim();
    if (normalized.length >= 240) return 0.9;
    if (normalized.length >= 140) return 0.8;
    if (normalized.length >= 80) return 0.75;
    return 0.6;
  }

  private buildDedupeKey(
    organizationId: string,
    proactiveType: SlackProactiveRunInput['proactiveType'],
    contextId: string,
    recipientId: string,
  ): string {
    return [organizationId, proactiveType, contextId, recipientId].join(':');
  }

  private isFeatureEnabled(
    config: SlackProactiveConfig,
    type: SlackProactiveRunInput['proactiveType'],
  ): boolean {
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
      default:
        return false;
    }
  }

  private getQuietWindow(
    config: SlackProactiveConfig,
    now: Date,
  ): { inQuietHours: boolean; wakeAt: Date | null } {
    const start = this.parseClock(config.quietHoursStart);
    const end = this.parseClock(config.quietHoursEnd);
    if (!start || !end) return { inQuietHours: false, wakeAt: null };

    const zonedNow = this.getZonedDate(now, config.timezone);
    const currentMinutes = zonedNow.getHours() * 60 + zonedNow.getMinutes();
    const startMinutes = start.hours * 60 + start.minutes;
    const endMinutes = end.hours * 60 + end.minutes;

    const inQuietHours =
      startMinutes < endMinutes
        ? currentMinutes >= startMinutes && currentMinutes < endMinutes
        : currentMinutes >= startMinutes || currentMinutes < endMinutes;

    if (!inQuietHours) return { inQuietHours: false, wakeAt: null };

    const wakeLocal = new Date(zonedNow);
    wakeLocal.setHours(end.hours, end.minutes, 0, 0);
    if (wakeLocal <= zonedNow) {
      wakeLocal.setDate(wakeLocal.getDate() + 1);
    }

    // Convert timezone-local date back to UTC timestamp.
    const offsetMs = now.getTime() - zonedNow.getTime();
    const wakeAt = new Date(wakeLocal.getTime() + offsetMs);

    return { inQuietHours: true, wakeAt };
  }

  private parseClock(value: string): { hours: number; minutes: number } | null {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
    if (!match) return null;
    return {
      hours: Number(match[1]),
      minutes: Number(match[2]),
    };
  }

  private getZonedDate(date: Date, timezone: string): Date {
    try {
      return new Date(date.toLocaleString('en-US', { timeZone: timezone }));
    } catch {
      return new Date(date.toLocaleString('en-US', { timeZone: 'UTC' }));
    }
  }

  private configKey(organizationId: string): string {
    return `slack:proactive:config:${organizationId}`;
  }

  private markerKey(dedupeKey: string): string {
    return `slack:proactive:dedupe:${dedupeKey}`;
  }

  private async hasRecentMarker(
    organizationId: string,
    proactiveType: SlackProactiveRunInput['proactiveType'],
    contextId: string,
    recipientId: string,
    dedupeKey: string,
  ): Promise<boolean> {
    const [dbMarker] = await this.drizzle.db
      .select({
        id: slackProactiveMarkers.id,
        expiresAt: slackProactiveMarkers.expiresAt,
      })
      .from(slackProactiveMarkers)
      .where(
        and(
          eq(slackProactiveMarkers.organizationId, organizationId),
          eq(slackProactiveMarkers.proactiveType, proactiveType),
          eq(slackProactiveMarkers.contextId, contextId),
          eq(slackProactiveMarkers.recipientId, recipientId),
        ),
      )
      .limit(1);

    if (dbMarker && dbMarker.expiresAt.getTime() > Date.now()) {
      return true;
    }

    const markerKey = this.markerKey(dedupeKey);
    const now = Date.now();

    const marker = await this.getStoredJSON<{ createdAt: number }>(markerKey);
    if (marker?.createdAt && now - marker.createdAt < DEDUPE_WINDOW_SECONDS * 1000) {
      return true;
    }

    const memoryExpiry = this.markerMemory.get(markerKey);
    if (memoryExpiry && memoryExpiry > now) {
      return true;
    }

    if (memoryExpiry && memoryExpiry <= now) {
      this.markerMemory.delete(markerKey);
    }

    return false;
  }

  private async setRecentMarker(
    organizationId: string,
    proactiveType: SlackProactiveRunInput['proactiveType'],
    contextId: string,
    recipientId: string,
    dedupeKey: string,
  ): Promise<void> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEDUPE_WINDOW_SECONDS * 1000);
    await this.drizzle.db
      .insert(slackProactiveMarkers)
      .values({
        organizationId,
        proactiveType,
        contextId,
        recipientId,
        lastTriggeredAt: now,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [
          slackProactiveMarkers.organizationId,
          slackProactiveMarkers.proactiveType,
          slackProactiveMarkers.contextId,
          slackProactiveMarkers.recipientId,
        ],
        set: {
          lastTriggeredAt: now,
          expiresAt,
        },
      });

    const markerKey = this.markerKey(dedupeKey);
    const marker = { createdAt: Date.now() };

    this.markerMemory.set(markerKey, Date.now() + DEDUPE_WINDOW_SECONDS * 1000);
    await this.setStoredJSON(markerKey, marker, DEDUPE_WINDOW_SECONDS);
  }

  private async getStoredJSON<T>(key: string): Promise<T | null> {
    if (!this.redis.isAvailable()) return null;
    try {
      return await this.redis.getJSON<T>(key);
    } catch (error) {
      this.logger.warn(`Failed to read Redis key ${key}: ${String(error)}`);
      return null;
    }
  }

  private async setStoredJSON(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    if (!this.redis.isAvailable()) return;
    try {
      await this.redis.setJSON(key, value, ttlSeconds);
    } catch (error) {
      this.logger.warn(`Failed to write Redis key ${key}: ${String(error)}`);
    }
  }
}
