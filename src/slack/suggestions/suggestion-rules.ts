import type { SuggestionRule, TriggerContext } from './suggestion.types';

/**
 * Suggestion Rules - Pattern matching rules that determine when to generate suggestions
 *
 * Each rule defines:
 * - trigger: What event activates this rule
 * - condition: Function to check if suggestion is appropriate
 * - suggestionType: dm (single user), channel (group), or multi (multiple)
 * - recipientHint: Strategy for resolving who should receive the message
 * - priority: Higher = more important (used when multiple rules match)
 */

export const SUGGESTION_RULES: SuggestionRule[] = [
  // Meeting-related suggestions
  {
    id: 'meeting-share-summary',
    trigger: 'meeting.ended',
    name: 'Share Meeting Summary',
    description: 'Suggest sharing meeting summary with participants',
    condition: (ctx: TriggerContext) => {
      const { summary, participants } = ctx.metadata;
      return Boolean(summary && participants && participants.length > 0);
    },
    suggestionType: 'channel',
    recipientHint: {
      strategy: 'participants',
      fallbackChannel: 'general',
    },
    priority: 80,
    messageTemplate: 'Meeting summary is ready. Share with the team?',
  },

  {
    id: 'meeting-notify-absent',
    trigger: 'meeting.ended',
    name: 'Notify Absent Mentioned',
    description: 'Suggest notifying people who were mentioned but absent',
    condition: (ctx: TriggerContext) => {
      const { absentMentioned } = ctx.metadata;
      return Boolean(absentMentioned && absentMentioned.length > 0);
    },
    suggestionType: 'multi',
    recipientHint: {
      strategy: 'mentioned',
    },
    priority: 90,
    messageTemplate:
      'These people were mentioned but absent: {{names}}. Notify them?',
  },

  {
    id: 'meeting-announce-decisions',
    trigger: 'meeting.ended',
    name: 'Announce Decisions',
    description:
      'Suggest announcing important decisions to announcements channel',
    condition: (ctx: TriggerContext) => {
      const { decisions } = ctx.metadata;
      return Boolean(decisions && decisions.length > 0);
    },
    suggestionType: 'channel',
    recipientHint: {
      strategy: 'channel',
      fallbackChannel: 'announcements',
    },
    priority: 70,
    messageTemplate: '{{count}} decisions were made. Announce to the team?',
  },

  // Task-related suggestions
  {
    id: 'task-notify-assignee',
    trigger: 'task.assigned',
    name: 'Notify Task Assignee',
    description: 'Suggest notifying assignee about new task assignment',
    condition: (ctx: TriggerContext) => {
      const { assigneeId, taskTitle } = ctx.metadata;
      return Boolean(assigneeId && taskTitle);
    },
    suggestionType: 'dm',
    recipientHint: {
      strategy: 'assignee',
    },
    priority: 95,
    messageTemplate: 'Notify {{assigneeName}} about their new task?',
  },

  {
    id: 'task-created-channel',
    trigger: 'task.created',
    name: 'Share Task in Channel',
    description: 'Suggest sharing new task in relevant channel',
    condition: (ctx: TriggerContext) => {
      const { taskTitle, priority } = ctx.metadata;
      // Only suggest for high/urgent priority tasks
      return Boolean(
        taskTitle && (priority === 'HIGH' || priority === 'URGENT'),
      );
    },
    suggestionType: 'channel',
    recipientHint: {
      strategy: 'channel',
    },
    priority: 60,
    messageTemplate:
      'New {{priority}} priority task created. Share with the team?',
  },

  // Action items suggestions
  {
    id: 'action-items-channel',
    trigger: 'action_items.extracted',
    name: 'Post Action Items',
    description: 'Suggest posting extracted action items to team channel',
    condition: (ctx: TriggerContext) => {
      const { actionItems } = ctx.metadata;
      return Boolean(actionItems && actionItems.length > 0);
    },
    suggestionType: 'channel',
    recipientHint: {
      strategy: 'channel',
      fallbackChannel: 'team-standup',
    },
    priority: 75,
    messageTemplate: '{{count}} action items extracted. Post to #{{channel}}?',
  },

  {
    id: 'action-items-assignees',
    trigger: 'action_items.extracted',
    name: 'Notify Action Item Assignees',
    description: 'Suggest notifying each person assigned an action item',
    condition: (ctx: TriggerContext) => {
      const { actionItems } = ctx.metadata;
      // Only if action items have assignees
      return Boolean(
        actionItems &&
        actionItems.length > 0 &&
        actionItems.some((item) => item.assigneeId),
      );
    },
    suggestionType: 'multi',
    recipientHint: {
      strategy: 'assignee',
    },
    priority: 85,
    messageTemplate: 'Notify assignees about their action items?',
  },

  // Blocker suggestions
  {
    id: 'blocker-alert-manager',
    trigger: 'blocker.identified',
    name: 'Alert Manager',
    description: 'Suggest alerting manager about identified blocker',
    condition: (ctx: TriggerContext) => {
      const { blockerDescription, blockedTaskId } = ctx.metadata;
      return Boolean(blockerDescription && blockedTaskId);
    },
    suggestionType: 'dm',
    recipientHint: {
      strategy: 'manager',
    },
    priority: 100,
    messageTemplate: 'Alert {{managerName}} about this blocker?',
  },

  // Chat response suggestions
  {
    id: 'chat-share-answer',
    trigger: 'chat.response',
    name: 'Share Answer',
    description: 'Suggest sharing helpful AI answer with relevant channel',
    condition: (ctx: TriggerContext) => {
      const { answer, relevantChannels } = ctx.metadata;
      // Only suggest if answer is substantial (more than 100 chars)
      return Boolean(
        answer &&
        answer.length > 100 &&
        relevantChannels &&
        relevantChannels.length > 0,
      );
    },
    suggestionType: 'channel',
    recipientHint: {
      strategy: 'channel',
    },
    priority: 50,
    messageTemplate: 'This answer might help others in #{{channel}}. Share it?',
  },
];

/**
 * Get rules that match a given trigger
 */
export function getRulesForTrigger(trigger: string): SuggestionRule[] {
  return SUGGESTION_RULES.filter((rule) => rule.trigger === trigger).sort(
    (a, b) => b.priority - a.priority,
  );
}

/**
 * Get a specific rule by ID
 */
export function getRuleById(ruleId: string): SuggestionRule | undefined {
  return SUGGESTION_RULES.find((rule) => rule.id === ruleId);
}

/**
 * Evaluate which rules apply to a context
 */
export function evaluateRules(context: TriggerContext): SuggestionRule[] {
  return SUGGESTION_RULES.filter(
    (rule) => rule.trigger === context.trigger && rule.condition(context),
  ).sort((a, b) => b.priority - a.priority);
}
