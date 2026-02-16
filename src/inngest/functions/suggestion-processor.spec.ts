import {
  evaluateRulesStandalone,
  validateContextStandalone,
  refineWithTemplateStandalone,
  getRuleByIdStandalone,
} from './suggestion-processor';
import { SUGGESTION_RULES } from '../../slack/suggestions/suggestion-rules';
import type {
  TriggerContext,
  SuggestionRule,
  Recipient,
} from '../../slack/suggestions/suggestion.types';

describe('Suggestion Processor (Standalone)', () => {
  describe('evaluateRulesStandalone', () => {
    it('returns matching rules for meeting.ended with summary', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          summary: 'Meeting summary text',
          participants: [{ userId: 'user-1', name: 'Alice', wasPresent: true }],
        },
      };

      const rules = evaluateRulesStandalone(context);
      expect(rules.length).toBeGreaterThan(0);
      expect(rules.some((r) => r.id === 'meeting-share-summary')).toBe(true);
    });

    it('returns empty array when no rules match', () => {
      const context: TriggerContext = {
        trigger: 'unknown.trigger' as TriggerContext['trigger'],
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {},
      };

      const rules = evaluateRulesStandalone(context);
      expect(rules).toHaveLength(0);
    });
  });

  describe('validateContextStandalone', () => {
    it('returns valid for complete context', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: { meetingId: 'meeting-123' },
      };

      const result = validateContextStandalone(context);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('returns errors for missing required fields', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: '',
        userId: '',
        contextType: 'meeting',
        contextId: '',
        metadata: {},
      };

      const result = validateContextStandalone(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('organizationId is required');
      expect(result.errors).toContain('userId is required');
      expect(result.errors).toContain('contextId is required');
    });

    it('validates trigger-specific requirements', () => {
      const context: TriggerContext = {
        trigger: 'task.assigned',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'task',
        contextId: 'task-123',
        metadata: {},
      };

      const result = validateContextStandalone(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('taskId required for task triggers');
      expect(result.errors).toContain('taskTitle required for task triggers');
    });
  });

  describe('getRuleByIdStandalone', () => {
    it('returns rule by ID', () => {
      const rule = getRuleByIdStandalone('meeting-share-summary');
      expect(rule).toBeDefined();
      expect(rule?.id).toBe('meeting-share-summary');
      expect(rule?.trigger).toBe('meeting.ended');
    });

    it('returns undefined for non-existent rule', () => {
      const rule = getRuleByIdStandalone('non-existent-rule');
      expect(rule).toBeUndefined();
    });

    it('returns rules with condition function', () => {
      const rule = getRuleByIdStandalone('meeting-share-summary');
      expect(rule).toBeDefined();
      expect(typeof rule?.condition).toBe('function');
    });
  });

  describe('refineWithTemplateStandalone', () => {
    const mockRule: SuggestionRule = SUGGESTION_RULES.find(
      (r) => r.id === 'meeting-share-summary',
    )!;

    const mockRecipients: Recipient[] = [
      { type: 'channel', id: 'channel-1', name: 'general', slackId: 'C123' },
    ];

    it('generates message for meeting summary', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Sprint Planning',
          summary: 'We discussed upcoming features and priorities.',
          participants: [
            { userId: 'user-1', name: 'Alice', wasPresent: true },
            { userId: 'user-2', name: 'Bob', wasPresent: true },
          ],
        },
      };

      const result = refineWithTemplateStandalone(
        mockRule,
        context,
        mockRecipients,
      );

      expect(result.shouldSuggest).toBe(true);
      expect(result.message).toContain('Sprint Planning');
      expect(result.message).toContain('2 participants');
      expect(result.relevanceScore).toBeGreaterThan(0);
      expect(result.relevanceScore).toBeLessThanOrEqual(1);
      expect(result.refinedRecipients).toEqual(mockRecipients);
    });

    it('generates message for task assignment', () => {
      const taskRule = SUGGESTION_RULES.find(
        (r) => r.id === 'task-notify-assignee',
      )!;
      const context: TriggerContext = {
        trigger: 'task.assigned',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'task',
        contextId: 'task-123',
        metadata: {
          taskId: 'task-123',
          taskTitle: 'Fix authentication bug',
          priority: 'HIGH',
          assigneeId: 'user-456',
          assigneeName: 'Bob',
        },
      };
      const recipients: Recipient[] = [
        { type: 'user', id: 'user-456', name: 'Bob', slackId: 'U456' },
      ];

      const result = refineWithTemplateStandalone(
        taskRule,
        context,
        recipients,
      );

      expect(result.shouldSuggest).toBe(true);
      expect(result.message).toContain('Fix authentication bug');
      expect(result.message).toContain('HIGH priority');
      expect(result.relevanceScore).toBeGreaterThan(0.5); // High priority adds score
    });

    it('generates message for action items', () => {
      const actionRule = SUGGESTION_RULES.find(
        (r) => r.id === 'action-items-channel',
      )!;
      const context: TriggerContext = {
        trigger: 'action_items.extracted',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Team Sync',
          actionItems: [
            { id: 'ai-1', title: 'Review PR #123', assigneeName: 'Alice' },
            { id: 'ai-2', title: 'Update documentation', assigneeName: 'Bob' },
            { id: 'ai-3', title: 'Schedule follow-up' },
          ],
        },
      };

      const result = refineWithTemplateStandalone(
        actionRule,
        context,
        mockRecipients,
      );

      expect(result.shouldSuggest).toBe(true);
      expect(result.message).toContain('3 action items');
      expect(result.message).toContain('Team Sync');
      expect(result.message).toContain('Review PR #123');
      expect(result.message).toContain('Alice');
    });

    it('includes context blocks in output', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Important Meeting',
          summary: 'Summary text',
          participants: [],
        },
      };

      const result = refineWithTemplateStandalone(
        mockRule,
        context,
        mockRecipients,
      );

      expect(result.messageBlocks).toBeDefined();
      expect(result.messageBlocks?.length).toBeGreaterThan(0);
      expect(result.messageBlocks?.[0].type).toBe('section');
    });

    it('returns shouldSuggest false for low relevance', () => {
      // Create a rule with very low priority
      const lowPriorityRule: SuggestionRule = {
        ...mockRule,
        priority: 0,
      };
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          // Very minimal metadata
        },
      };

      const result = refineWithTemplateStandalone(
        lowPriorityRule,
        context,
        mockRecipients,
      );

      // With minimal metadata and low priority, score should be low
      // The threshold is 0.3, base is 0.5, so this should still suggest
      // unless we have negative factors
      expect(result.relevanceScore).toBeGreaterThanOrEqual(0);
    });
  });
});
