/**
 * Standalone Suggestion Processor
 *
 * These functions work outside NestJS DI context for use in Inngest functions.
 * They use getDb() for database access and process.env for configuration.
 */

import { eq, and } from 'drizzle-orm';
import { getDb, schema } from '../db';
import {
  evaluateRules,
  getRuleById,
} from '../../slack/suggestions/suggestion-rules';
import type {
  TriggerContext,
  SuggestionRule,
  Recipient,
  RecipientHint,
  AIRefinementOutput,
  SlackBlock,
  ParticipantInfo,
} from '../../slack/suggestions/suggestion.types';

const { slackIdentities, slackWorkspaces, slackChannels, slackSuggestions } =
  schema;
const SUGGESTION_EXPIRY_HOURS = 24;

// ============================================================================
// Rule Evaluation (standalone wrapper)
// ============================================================================

/**
 * Evaluate which rules apply to a given context
 * Pure function - no DI required
 */
export function evaluateRulesStandalone(
  context: TriggerContext,
): SuggestionRule[] {
  return evaluateRules(context);
}

/**
 * Get a specific rule by ID
 * Pure function - no DI required
 */
export function getRuleByIdStandalone(
  ruleId: string,
): SuggestionRule | undefined {
  return getRuleById(ruleId);
}

/**
 * Validate context has required fields
 */
export function validateContextStandalone(context: TriggerContext): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  if (!context.organizationId) errors.push('organizationId is required');
  if (!context.userId) errors.push('userId is required');
  if (!context.contextId) errors.push('contextId is required');

  switch (context.trigger) {
    case 'meeting.ended':
      if (!context.metadata.meetingId) {
        errors.push('meetingId required for meeting.ended trigger');
      }
      break;
    case 'task.created':
    case 'task.assigned':
      if (!context.metadata.taskId)
        errors.push('taskId required for task triggers');
      if (!context.metadata.taskTitle)
        errors.push('taskTitle required for task triggers');
      break;
    case 'action_items.extracted':
      if (!context.metadata.actionItems?.length) {
        errors.push('actionItems required for action_items.extracted trigger');
      }
      break;
    case 'blocker.identified':
      if (!context.metadata.blockerDescription) {
        errors.push(
          'blockerDescription required for blocker.identified trigger',
        );
      }
      break;
    case 'chat.response':
      if (!context.metadata.answer) {
        errors.push('answer required for chat.response trigger');
      }
      break;
  }

  return { valid: errors.length === 0, errors };
}

// ============================================================================
// Recipient Resolution (standalone)
// ============================================================================

/**
 * Get a user's Slack identity from database
 */
async function getUserSlackIdentity(
  userId: string,
  organizationId: string,
): Promise<{ slackUserId: string; slackUsername: string | null } | null> {
  try {
    const db = getDb();
    const workspace = await db.query.slackWorkspaces.findFirst({
      where: eq(slackWorkspaces.organizationId, organizationId),
    });

    if (!workspace) return null;

    const identity = await db.query.slackIdentities.findFirst({
      where: and(
        eq(slackIdentities.userId, userId),
        eq(slackIdentities.workspaceId, workspace.id),
      ),
    });

    if (!identity) return null;

    return {
      slackUserId: identity.slackUserId,
      slackUsername: identity.slackUsername,
    };
  } catch {
    return null;
  }
}

/**
 * Find a channel by name in workspace
 */
async function findChannel(
  channelName: string,
  organizationId: string,
): Promise<{ id: string; channelId: string; channelName: string } | null> {
  try {
    const db = getDb();
    const workspace = await db.query.slackWorkspaces.findFirst({
      where: eq(slackWorkspaces.organizationId, organizationId),
    });

    if (!workspace) return null;

    const normalizedName = channelName.replace(/^#/, '');
    const channel = await db.query.slackChannels.findFirst({
      where: and(
        eq(slackChannels.workspaceId, workspace.id),
        eq(slackChannels.channelName, normalizedName),
      ),
    });

    return channel ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve recipients based on hint strategy (standalone)
 */
export async function resolveRecipientsStandalone(
  hint: RecipientHint,
  context: TriggerContext,
): Promise<Recipient[]> {
  const { strategy } = hint;

  switch (strategy) {
    case 'assignee':
      return resolveAssigneeStandalone(context);
    case 'participants':
      return resolveParticipantsStandalone(context);
    case 'mentioned':
      return resolveMentionedStandalone(context);
    case 'channel':
      return resolveChannelStandalone(context, hint.fallbackChannel);
    case 'manager':
      return resolveManagerStandalone(context);
    default:
      return [];
  }
}

async function resolveAssigneeStandalone(
  context: TriggerContext,
): Promise<Recipient[]> {
  const { assigneeId, assigneeName } = context.metadata;
  if (!assigneeId) return [];

  const slackUser = await getUserSlackIdentity(
    assigneeId,
    context.organizationId,
  );

  return [
    {
      type: 'user',
      id: assigneeId,
      name: assigneeName ?? slackUser?.slackUsername ?? 'Assignee',
      slackId: slackUser?.slackUserId,
    },
  ];
}

async function resolveParticipantsStandalone(
  context: TriggerContext,
): Promise<Recipient[]> {
  const { participants } = context.metadata;
  if (!participants?.length) return [];

  const recipients: Recipient[] = [];
  for (const participant of participants) {
    if (!participant.wasPresent) continue;
    const slackUser = await getUserSlackIdentity(
      participant.userId,
      context.organizationId,
    );
    recipients.push({
      type: 'user',
      id: participant.userId,
      name: participant.name,
      slackId: slackUser?.slackUserId,
    });
  }
  return recipients;
}

async function resolveMentionedStandalone(
  context: TriggerContext,
): Promise<Recipient[]> {
  const { participants, absentMentioned } = context.metadata;
  if (!absentMentioned?.length) return [];

  const absentParticipants =
    participants?.filter(
      (p: ParticipantInfo) => !p.wasPresent && absentMentioned.includes(p.name),
    ) ?? [];

  const recipients: Recipient[] = [];
  for (const participant of absentParticipants) {
    const slackUser = await getUserSlackIdentity(
      participant.userId,
      context.organizationId,
    );
    recipients.push({
      type: 'user',
      id: participant.userId,
      name: participant.name,
      slackId: slackUser?.slackUserId,
    });
  }
  return recipients;
}

async function resolveChannelStandalone(
  context: TriggerContext,
  fallbackChannel?: string,
): Promise<Recipient[]> {
  const { relevantChannels } = context.metadata;
  const preferredChannel =
    relevantChannels?.[0] ?? fallbackChannel ?? 'general';

  const channel = await findChannel(preferredChannel, context.organizationId);
  if (channel) {
    return [
      {
        type: 'channel',
        id: channel.id,
        name: channel.channelName,
        slackId: channel.channelId,
      },
    ];
  }

  // Try fallback if different
  if (fallbackChannel && fallbackChannel !== preferredChannel) {
    const fallback = await findChannel(fallbackChannel, context.organizationId);
    if (fallback) {
      return [
        {
          type: 'channel',
          id: fallback.id,
          name: fallback.channelName,
          slackId: fallback.channelId,
        },
      ];
    }
  }

  return [
    {
      type: 'channel',
      id: preferredChannel,
      name: preferredChannel,
    },
  ];
}

async function resolveManagerStandalone(
  context: TriggerContext,
): Promise<Recipient[]> {
  const { escalationPath } = context.metadata;

  if (escalationPath?.length) {
    const managerId = escalationPath[0];
    const slackUser = await getUserSlackIdentity(
      managerId,
      context.organizationId,
    );
    return [
      {
        type: 'user',
        id: managerId,
        name: slackUser?.slackUsername ?? 'Manager',
        slackId: slackUser?.slackUserId,
      },
    ];
  }

  return [];
}

// ============================================================================
// AI/Template Refinement (standalone)
// ============================================================================

/**
 * Generate message using template (no LLM)
 */
function generateTemplateMessage(
  rule: SuggestionRule,
  context: TriggerContext,
): string {
  const { metadata } = context;

  switch (rule.id) {
    case 'meeting-share-summary': {
      const title = metadata.meetingTitle ?? 'Meeting';
      const participantCount = metadata.participants?.length ?? 0;
      const summary = metadata.summary ?? '';
      const preview =
        summary.length > 100 ? `${summary.slice(0, 100)}...` : summary;
      return `📋 *${title}* just wrapped up with ${participantCount} participants.\n\n${preview}`;
    }

    case 'meeting-notify-absent': {
      const title = metadata.meetingTitle ?? 'the meeting';
      return `Hey! You were mentioned in *${title}* but couldn't make it. Here's what you missed...`;
    }

    case 'meeting-announce-decisions': {
      const decisions = metadata.decisions ?? [];
      const title = metadata.meetingTitle ?? 'Meeting';
      if (decisions.length === 0) return `Decisions from *${title}*`;
      const decisionList = decisions
        .slice(0, 3)
        .map((d: string, i: number) => `${i + 1}. ${d}`)
        .join('\n');
      const moreText =
        decisions.length > 3 ? `\n_...and ${decisions.length - 3} more_` : '';
      return `📢 *Decisions from ${title}*\n\n${decisionList}${moreText}`;
    }

    case 'task-notify-assignee': {
      const taskTitle = metadata.taskTitle ?? 'New task';
      const priority = metadata.priority ?? '';
      const dueDate = metadata.dueDate ?? '';
      let message = `📌 You've been assigned: *${taskTitle}*`;
      if (priority === 'URGENT' || priority === 'HIGH') {
        message += ` ⚡️ _${priority} priority_`;
      }
      if (dueDate) message += `\n📅 Due: ${dueDate}`;
      return message;
    }

    case 'task-created-channel': {
      const taskTitle = metadata.taskTitle ?? 'New task';
      const priority = metadata.priority ?? '';
      const assigneeName = metadata.assigneeName ?? '';
      let message = `🆕 *New ${priority} priority task*: ${taskTitle}`;
      if (assigneeName) message += `\n👤 Assigned to: ${assigneeName}`;
      return message;
    }

    case 'action-items-channel': {
      const items = metadata.actionItems ?? [];
      const title = metadata.meetingTitle ?? 'Meeting';
      if (items.length === 0) return `Action items from *${title}*`;
      const itemList = items
        .slice(0, 5)
        .map((item: { title: string; assigneeName?: string }) => {
          const assignee = item.assigneeName ? ` → ${item.assigneeName}` : '';
          return `• ${item.title}${assignee}`;
        })
        .join('\n');
      return `📝 *${items.length} action items from ${title}*\n\n${itemList}`;
    }

    case 'action-items-assignees': {
      const items = metadata.actionItems ?? [];
      const title = metadata.meetingTitle ?? 'the meeting';
      const assignedItem = items.find(
        (i: { assigneeId?: string }) => i.assigneeId,
      );
      const itemTitle = assignedItem?.title ?? 'an action item';
      return `📝 From *${title}*: You've got an action item - "${itemTitle}"`;
    }

    case 'blocker-alert-manager': {
      const blocker = metadata.blockerDescription ?? 'A blocker was identified';
      const taskTitle = metadata.taskTitle ?? '';
      let message = `🚧 *Blocker Alert*\n\n${blocker}`;
      if (taskTitle) message += `\n\n_Blocking task: ${taskTitle}_`;
      return message;
    }

    case 'chat-share-answer': {
      const question = metadata.question ?? '';
      const answer = metadata.answer ?? '';
      const preview =
        answer.length > 200 ? `${answer.slice(0, 200)}...` : answer;
      if (question) return `💡 *Q:* ${question}\n\n*A:* ${preview}`;
      return preview;
    }

    default:
      return rule.messageTemplate ?? 'Would you like to share this on Slack?';
  }
}

/**
 * Generate Slack Block Kit blocks
 */
function generateBlocks(
  message: string,
  context: TriggerContext,
): SlackBlock[] {
  const blocks: SlackBlock[] = [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: message },
    },
  ];

  const contextElements = buildContextElements(context);
  if (contextElements.length > 0) {
    blocks.push({ type: 'context', elements: contextElements });
  }

  return blocks;
}

function buildContextElements(
  context: TriggerContext,
): Array<{ type: string; text: string }> {
  const elements: Array<{ type: string; text: string }> = [];
  const { metadata } = context;

  if (metadata.meetingTitle) {
    elements.push({
      type: 'mrkdwn',
      text: `📅 *Meeting:* ${metadata.meetingTitle}`,
    });
  }

  if (metadata.priority) {
    const emoji =
      metadata.priority === 'URGENT'
        ? '🔴'
        : metadata.priority === 'HIGH'
          ? '🟠'
          : '🟢';
    elements.push({ type: 'mrkdwn', text: `${emoji} ${metadata.priority}` });
  }

  return elements.slice(0, 3);
}

/**
 * Calculate relevance score (0-1)
 */
function calculateRelevance(
  rule: SuggestionRule,
  context: TriggerContext,
): number {
  let score = 0.5;
  score += rule.priority / 200;

  const { metadata } = context;
  if (
    metadata.summary &&
    typeof metadata.summary === 'string' &&
    metadata.summary.length > 100
  )
    score += 0.1;
  if (metadata.decisions?.length) score += 0.1;
  if (metadata.actionItems?.length) score += 0.1;
  if (metadata.priority === 'URGENT') score += 0.15;
  if (metadata.priority === 'HIGH') score += 0.1;

  return Math.min(score, 1.0);
}

/**
 * Refine suggestion using template (standalone)
 */
export function refineWithTemplateStandalone(
  rule: SuggestionRule,
  context: TriggerContext,
  recipients: Recipient[],
): AIRefinementOutput {
  const message = generateTemplateMessage(rule, context);
  const blocks = generateBlocks(message, context);
  const relevanceScore = calculateRelevance(rule, context);

  return {
    shouldSuggest: relevanceScore > 0.3,
    relevanceScore,
    message,
    messageBlocks: blocks,
    refinedRecipients: recipients,
    reasoning: `Template-based: ${rule.name} triggered with score ${relevanceScore.toFixed(2)}`,
  };
}

// ============================================================================
// Suggestion Creation (standalone)
// ============================================================================

export interface CreateSuggestionInput {
  organizationId: string;
  userId: string;
  trigger: string;
  contextType: string;
  contextId: string;
  suggestionType: 'dm' | 'channel';
  recipientId: string;
  recipientName: string;
  recipientType: 'user' | 'channel';
  message: string;
  messageBlocks: SlackBlock[] | null;
  relevanceScore: number;
  aiReasoning?: string;
  metadata: Record<string, unknown>;
}

/**
 * Create a suggestion in the database (standalone)
 */
export async function createSuggestionStandalone(
  data: CreateSuggestionInput,
): Promise<{
  id: string;
  organizationId: string;
  userId: string;
  contextType: string;
  contextId: string;
  message: string;
}> {
  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + SUGGESTION_EXPIRY_HOURS);

  const db = getDb();
  const [suggestion] = await db
    .insert(slackSuggestions)
    .values({
      organizationId: data.organizationId,
      userId: data.userId,
      trigger: data.trigger,
      contextType: data.contextType,
      contextId: data.contextId,
      suggestionType: data.suggestionType,
      recipientId: data.recipientId,
      recipientName: data.recipientName,
      recipientType: data.recipientType,
      message: data.message,
      messageBlocks: data.messageBlocks,
      status: 'pending',
      relevanceScore: data.relevanceScore,
      aiReasoning: data.aiReasoning,
      metadata: data.metadata,
      expiresAt,
    })
    .returning();

  return {
    id: suggestion.id,
    organizationId: suggestion.organizationId,
    userId: suggestion.userId,
    contextType: suggestion.contextType,
    contextId: suggestion.contextId,
    message: suggestion.message,
  };
}

// ============================================================================
// Full Processing Pipeline (standalone)
// ============================================================================

export interface ProcessRuleResult {
  ruleId: string;
  success: boolean;
  error?: string;
  suggestion?: {
    id: string;
    organizationId: string;
    userId: string;
    contextType: string;
    contextId: string;
    message: string;
  };
}

/**
 * Process a single rule (standalone)
 */
export async function processRuleStandalone(
  rule: SuggestionRule,
  context: TriggerContext,
): Promise<ProcessRuleResult> {
  try {
    const recipients = await resolveRecipientsStandalone(
      rule.recipientHint,
      context,
    );
    if (recipients.length === 0) {
      return { ruleId: rule.id, success: true };
    }

    const refinement = refineWithTemplateStandalone(rule, context, recipients);
    if (!refinement.shouldSuggest) {
      return { ruleId: rule.id, success: true };
    }

    const primaryRecipient = refinement.refinedRecipients[0];
    if (!primaryRecipient) {
      return { ruleId: rule.id, success: true };
    }

    const suggestion = await createSuggestionStandalone({
      organizationId: context.organizationId,
      userId: context.userId,
      trigger: context.trigger,
      contextType: context.contextType,
      contextId: context.contextId,
      suggestionType: rule.suggestionType === 'dm' ? 'dm' : 'channel',
      recipientId: primaryRecipient.slackId ?? primaryRecipient.id,
      recipientName: primaryRecipient.name,
      recipientType: primaryRecipient.type,
      message: refinement.message,
      messageBlocks: refinement.messageBlocks ?? null,
      relevanceScore: refinement.relevanceScore,
      aiReasoning: refinement.reasoning,
      metadata: context.metadata as Record<string, unknown>,
    });

    return { ruleId: rule.id, success: true, suggestion };
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Unknown error';
    return { ruleId: rule.id, success: false, error: errorMessage };
  }
}
