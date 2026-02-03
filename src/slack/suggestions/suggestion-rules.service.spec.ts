import { SuggestionRulesService } from './suggestion-rules.service';
import type { TriggerContext, SuggestionTrigger } from './suggestion.types';
import type { GatewayMemoryClient } from '../../common';

describe('SuggestionRulesService', () => {
  let service: SuggestionRulesService;

  beforeEach(() => {
    const mockMemoryClient = {} as GatewayMemoryClient;
    service = new SuggestionRulesService(mockMemoryClient);
  });

  describe('validateContext', () => {
    const baseContext: TriggerContext = {
      trigger: 'meeting.ended',
      organizationId: 'org-123',
      userId: 'user-123',
      contextType: 'meeting',
      contextId: 'meeting-123',
      metadata: {},
    };

    it('returns valid for complete meeting.ended context', () => {
      const context: TriggerContext = {
        ...baseContext,
        metadata: { meetingId: 'meeting-123' },
      };
      const result = service.validateContext(context);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('returns invalid when organizationId is missing', () => {
      const context = { ...baseContext, organizationId: '' };
      const result = service.validateContext(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('organizationId is required');
    });

    it('returns invalid when userId is missing', () => {
      const context = { ...baseContext, userId: '' };
      const result = service.validateContext(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('userId is required');
    });

    it('returns invalid when contextId is missing', () => {
      const context = { ...baseContext, contextId: '' };
      const result = service.validateContext(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('contextId is required');
    });

    it('validates task triggers require taskId and taskTitle', () => {
      const context: TriggerContext = {
        ...baseContext,
        trigger: 'task.created',
        contextType: 'task',
        metadata: {},
      };
      const result = service.validateContext(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('taskId required for task triggers');
      expect(result.errors).toContain('taskTitle required for task triggers');
    });

    it('validates action_items.extracted requires actionItems', () => {
      const context: TriggerContext = {
        ...baseContext,
        trigger: 'action_items.extracted',
        contextType: 'meeting',
        metadata: {},
      };
      const result = service.validateContext(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        'actionItems required for action_items.extracted trigger',
      );
    });

    it('validates blocker.identified requires blockerDescription', () => {
      const context: TriggerContext = {
        ...baseContext,
        trigger: 'blocker.identified',
        contextType: 'task',
        metadata: {},
      };
      const result = service.validateContext(context);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        'blockerDescription required for blocker.identified trigger',
      );
    });
  });

  describe('evaluateRules', () => {
    it('returns meeting rules when trigger is meeting.ended with summary', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          summary: 'This is a meeting summary',
          participants: [{ userId: 'user-1', name: 'Alice', wasPresent: true }],
        },
      };

      const rules = service.evaluateRules(context);
      expect(rules.length).toBeGreaterThan(0);
      expect(rules.some((r) => r.id === 'meeting-share-summary')).toBe(true);
    });

    it('returns task-notify-assignee rule for task.assigned trigger', () => {
      const context: TriggerContext = {
        trigger: 'task.assigned',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'task',
        contextId: 'task-123',
        metadata: {
          taskId: 'task-123',
          taskTitle: 'Fix the bug',
          assigneeId: 'user-456',
          assigneeName: 'Bob',
        },
      };

      const rules = service.evaluateRules(context);
      expect(rules.some((r) => r.id === 'task-notify-assignee')).toBe(true);
    });

    it('returns no rules when conditions are not met', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          // No summary or participants
        },
      };

      const rules = service.evaluateRules(context);
      // Only rules with satisfied conditions should match
      const summaryRule = rules.find((r) => r.id === 'meeting-share-summary');
      expect(summaryRule).toBeUndefined();
    });

    it('returns rules sorted by priority (highest first)', () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          summary: 'Summary',
          participants: [{ userId: 'user-1', name: 'Alice', wasPresent: true }],
          absentMentioned: ['Bob'],
        },
      };

      const rules = service.evaluateRules(context);
      // Check that rules are sorted by priority descending
      for (let i = 1; i < rules.length; i++) {
        expect(rules[i - 1].priority).toBeGreaterThanOrEqual(rules[i].priority);
      }
    });
  });

  describe('getRulesForTrigger', () => {
    it('returns all rules for a given trigger', () => {
      const rules = service.getRulesForTrigger('meeting.ended');
      expect(rules.every((r) => r.trigger === 'meeting.ended')).toBe(true);
    });

    it('returns empty array for unknown trigger', () => {
      // Cast to bypass type checking for testing invalid input
      const rules = service.getRulesForTrigger(
        'unknown.trigger' as SuggestionTrigger,
      );
      expect(rules).toHaveLength(0);
    });
  });

  describe('getRuleById', () => {
    it('returns rule by ID', () => {
      const rule = service.getRuleById('meeting-share-summary');
      expect(rule).toBeDefined();
      expect(rule?.id).toBe('meeting-share-summary');
    });

    it('returns undefined for unknown ID', () => {
      const rule = service.getRuleById('unknown-rule');
      expect(rule).toBeUndefined();
    });
  });
});
