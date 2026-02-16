import { Injectable, Logger } from '@nestjs/common';
import {
  SUGGESTION_RULES,
  getRulesForTrigger,
  getRuleById,
  evaluateRules,
} from './suggestion-rules';
import type {
  SuggestionRule,
  TriggerContext,
  SuggestionTrigger,
} from './suggestion.types';
import { GatewayMemoryClient } from '../../common';

@Injectable()
export class SuggestionRulesService {
  private readonly logger = new Logger(SuggestionRulesService.name);

  constructor(private readonly gatewayMemory: GatewayMemoryClient) {}

  /**
   * Get all registered suggestion rules
   */
  getAllRules(): SuggestionRule[] {
    return [...SUGGESTION_RULES];
  }

  /**
   * Get rules that match a specific trigger
   */
  getRulesForTrigger(trigger: SuggestionTrigger): SuggestionRule[] {
    const rules = getRulesForTrigger(trigger);
    this.logger.debug(`Found ${rules.length} rules for trigger: ${trigger}`);
    return rules;
  }

  /**
   * Get a specific rule by its ID
   */
  getRuleById(ruleId: string): SuggestionRule | undefined {
    return getRuleById(ruleId);
  }

  /**
   * Evaluate which rules apply to a given context
   * Returns rules sorted by priority (highest first)
   */
  evaluateRules(context: TriggerContext): SuggestionRule[] {
    this.logger.debug(
      `Evaluating rules for trigger: ${context.trigger}, contextType: ${context.contextType}`,
    );

    const matchingRules = evaluateRules(context);

    this.logger.log(
      `${matchingRules.length} rules matched for ${context.trigger}:${context.contextId}`,
    );

    if (matchingRules.length > 0) {
      this.logger.debug(
        `Matching rules: ${matchingRules.map((r) => r.id).join(', ')}`,
      );
    }

    return matchingRules;
  }

  /**
   * Evaluate rules with org context from memory system.
   * Enriches TriggerContext metadata with org communication preferences
   * and team structure before running rule evaluation.
   */
  async evaluateRulesWithMemory(
    context: TriggerContext,
  ): Promise<SuggestionRule[]> {
    try {
      const memory = await this.gatewayMemory.getMemory({
        userId: context.userId,
        organizationId: context.organizationId,
        intentType: 'suggestion_ai',
      });

      const orgCtx = memory.structuredContext?.orgContext as
        | Record<string, unknown>
        | undefined;
      if (orgCtx) {
        context.metadata.orgContext = {
          communicationPreferences:
            (orgCtx.communicationPreferences as Record<string, unknown>) ??
            undefined,
          preferredChannels: (orgCtx.commonTopics as string[]) ?? undefined,
          teamStructure:
            (orgCtx.teamPatterns as Record<string, string>) ?? undefined,
        };
      }
    } catch (error) {
      this.logger.debug(
        `Could not fetch org context for rules: ${error instanceof Error ? error.message : 'Unknown'}`,
      );
    }

    return this.evaluateRules(context);
  }

  /**
   * Check if any rules would match a trigger context
   */
  hasMatchingRules(context: TriggerContext): boolean {
    return this.evaluateRules(context).length > 0;
  }

  /**
   * Get the highest priority matching rule for a context
   */
  getTopRule(context: TriggerContext): SuggestionRule | null {
    const rules = this.evaluateRules(context);
    return rules[0] ?? null;
  }

  /**
   * Validate that a context has the required metadata for a trigger
   */
  validateContext(context: TriggerContext): {
    valid: boolean;
    errors: string[];
  } {
    const errors: string[] = [];

    // Common validation
    if (!context.organizationId) {
      errors.push('organizationId is required');
    }
    if (!context.userId) {
      errors.push('userId is required');
    }
    if (!context.contextId) {
      errors.push('contextId is required');
    }

    // Trigger-specific validation
    switch (context.trigger) {
      case 'meeting.ended':
        if (!context.metadata.meetingId) {
          errors.push('meetingId required for meeting.ended trigger');
        }
        break;

      case 'task.created':
      case 'task.assigned':
        if (!context.metadata.taskId) {
          errors.push('taskId required for task triggers');
        }
        if (!context.metadata.taskTitle) {
          errors.push('taskTitle required for task triggers');
        }
        break;

      case 'action_items.extracted':
        if (
          !context.metadata.actionItems ||
          context.metadata.actionItems.length === 0
        ) {
          errors.push(
            'actionItems required for action_items.extracted trigger',
          );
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

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Get a human-readable description of what suggestions would be generated
   */
  describeMatchingRules(context: TriggerContext): string[] {
    const rules = this.evaluateRules(context);
    return rules.map((rule) => `${rule.name}: ${rule.description}`);
  }

  /**
   * Interpolate template variables in a rule's message template
   */
  interpolateTemplate(rule: SuggestionRule, context: TriggerContext): string {
    if (!rule.messageTemplate) {
      return `Would you like to share this via Slack?`;
    }

    let message = rule.messageTemplate;
    const { metadata } = context;

    // Replace template variables
    const replacements: Record<string, string> = {
      '{{assigneeName}}': metadata.assigneeName ?? 'the assignee',
      '{{priority}}': metadata.priority ?? '',
      '{{count}}': String(
        metadata.actionItems?.length ?? metadata.decisions?.length ?? 0,
      ),
      '{{channel}}': metadata.relevantChannels?.[0] ?? 'the team',
      '{{names}}': metadata.absentMentioned?.join(', ') ?? '',
      '{{managerName}}': metadata.escalationPath?.[0] ?? 'your manager',
    };

    for (const [key, value] of Object.entries(replacements)) {
      message = message.replace(key, value);
    }

    return message;
  }
}
