import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import {
  AiService,
  AI_GATEWAY_CHAT_MODEL,
  PosthogAnalyticsService,
} from '../../ai';
import { mergeBedrockGatewayProviderOptions } from '../../ai/ai-gateway-provider';
import {
  COMMUNICATION_ANALYTICS_EVENTS,
  trackCommunicationEvent,
} from '../../analytics/collabute-analytics';
import { GatewayMemoryClient } from '../../common';
import type {
  AIRefinementInput,
  AIRefinementOutput,
  SlackBlock,
  TriggerContext,
  SuggestionRule,
  Recipient,
} from './suggestion.types';

// Zod schema for AI refinement response
const AIRefinementResponseSchema = z.object({
  shouldSuggest: z.boolean(),
  relevanceScore: z.number().min(0).max(1),
  message: z.string(),
  reasoning: z.string(),
});

const SUGGESTION_SYSTEM_PROMPT = `You are Collabute's communications copilot that crafts polished Slack messages for workplace communication.

Given context about a trigger event (meeting ended, task assigned, etc.), craft a concise, friendly message suggesting what to share with teammates.

Rules:
- Keep messages under 200 characters
- Use appropriate emoji sparingly (1-2 max)
- Be professional, clear, and commercially polished
- Focus on the key information
- Don't be overly formal or stiff
- Lead with the point, not your reasoning
- Do not mention confidence, internal analysis, or why the model chose the message

Set shouldSuggest to false if the content isn't worth sharing (too trivial, no actionable info, etc.).`;

/**
 * AI Refinement Service
 *
 * Refines suggestion messages using AI when available, falling back
 * to template-based message generation when no LLM is configured.
 *
 * Uses Vercel AI SDK through AI Gateway.
 * Configure via AI_GATEWAY_API_KEY environment variable.
 */
@Injectable()
export class SuggestionAIService {
  private readonly logger = new Logger(SuggestionAIService.name);
  private readonly model: string;

  constructor(
    _configService: ConfigService,
    private readonly aiService: AiService,
    private readonly analytics: PosthogAnalyticsService,
    private readonly gatewayMemory: GatewayMemoryClient,
  ) {
    this.model = AI_GATEWAY_CHAT_MODEL;

    if (this.aiService.isAvailable()) {
      this.logger.log(`AI refinement enabled with model: ${this.model}`);
    } else {
      this.logger.log('AI refinement disabled, using template-based messages');
    }
  }

  /**
   * Refine a suggestion using AI or template fallback
   */
  async refineSuggestion(input: AIRefinementInput): Promise<AIRefinementOutput> {
    const { rule, context, recipients } = input;

    if (this.aiService.isAvailable()) {
      try {
        return await this.refineWithAI(rule, context, recipients);
      } catch (error) {
        this.logger.warn('AI refinement failed, falling back to template', error);
        return this.refineWithTemplate(rule, context, recipients);
      }
    }

    return this.refineWithTemplate(rule, context, recipients);
  }

  /**
   * AI-powered refinement using Vercel AI SDK
   */
  private async refineWithAI(
    rule: SuggestionRule,
    context: TriggerContext,
    recipients: Recipient[],
  ): Promise<AIRefinementOutput> {
    if (!this.aiService.getGateway()) {
      this.logger.warn('AI Gateway not available, falling back to template');
      return this.refineWithTemplate(rule, context, recipients);
    }

    this.logger.debug(`AI refinement for rule: ${rule.id}`);

    // Fetch org memory context for better suggestions
    const memory = await this.gatewayMemory.getMemory({
      userId: context.userId,
      organizationId: context.organizationId,
      intentType: 'suggestion_ai',
      channelId: (context.metadata as Record<string, unknown>).channelId as string | undefined,
    });

    const systemPrompt = memory.systemPromptAddendum
      ? `${SUGGESTION_SYSTEM_PROMPT}\n\nOrganizational Context:\n${memory.systemPromptAddendum}`
      : SUGGESTION_SYSTEM_PROMPT;

    const userPrompt = this.buildUserPrompt(rule, context, recipients);

    const traceId = `slack_suggestion_${context.trigger}_${Date.now()}`;
    const startedAt = Date.now();
    trackCommunicationEvent(this.analytics, {
      event: COMMUNICATION_ANALYTICS_EVENTS.WORKFLOW_STARTED,
      distinctId: context.userId,
      organizationId: context.organizationId,
      traceId,
      properties: {
        workflowType: 'slack_suggestion_ai_refinement',
        ruleId: rule.id,
        trigger: context.trigger,
      },
    });
    if (memory.systemPromptAddendum.trim().length > 0) {
      trackCommunicationEvent(this.analytics, {
        event: COMMUNICATION_ANALYTICS_EVENTS.PERSONALIZATION_PREFERENCE_APPLIED,
        distinctId: context.userId,
        organizationId: context.organizationId,
        traceId,
        properties: {
          workflowType: 'slack_suggestion_ai_refinement',
          ruleId: rule.id,
          trigger: context.trigger,
        },
      });
    }
    this.analytics.capture({
      event: 'ai_workflow_started',
      distinctId: context.userId,
      traceId,
      groups: { organization: context.organizationId },
      properties: {
        aiSurface: 'communication-slack-suggestion',
        ruleId: rule.id,
      },
    });

    let output: z.infer<typeof AIRefinementResponseSchema> | undefined = undefined;
    try {
      const result = await generateText({
        model: this.aiService.getLanguageModel(this.model, {
          distinctId: context.userId,
          traceId,
          groups: { organization: context.organizationId },
          privacyMode: true,
          properties: {
            aiSurface: 'communication-slack-suggestion',
            ruleId: rule.id,
          },
        }),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        allowSystemInMessages: true,
        output: Output.object({ schema: AIRefinementResponseSchema }),
        temperature: 0.5,
        providerOptions: mergeBedrockGatewayProviderOptions(),
      });
      output = result.output as z.infer<typeof AIRefinementResponseSchema>;
    } catch (error) {
      trackCommunicationEvent(this.analytics, {
        event: COMMUNICATION_ANALYTICS_EVENTS.WORKFLOW_FAILED,
        distinctId: context.userId,
        organizationId: context.organizationId,
        traceId,
        properties: {
          workflowType: 'slack_suggestion_ai_refinement',
          ruleId: rule.id,
          trigger: context.trigger,
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      this.analytics.capture({
        event: 'ai_workflow_failed',
        distinctId: context.userId,
        traceId,
        groups: { organization: context.organizationId },
        properties: {
          aiSurface: 'communication-slack-suggestion',
          ruleId: rule.id,
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }

    if (!output) {
      this.logger.warn('AI did not return structured output, falling back to template');
      return this.refineWithTemplate(rule, context, recipients);
    }

    const blocks = this.generateBlocks(rule, context, output.message);
    trackCommunicationEvent(this.analytics, {
      event: COMMUNICATION_ANALYTICS_EVENTS.WORKFLOW_COMPLETED,
      distinctId: context.userId,
      organizationId: context.organizationId,
      traceId,
      properties: {
        workflowType: 'slack_suggestion_ai_refinement',
        ruleId: rule.id,
        trigger: context.trigger,
        durationMs: Date.now() - startedAt,
        shouldSuggest: output.shouldSuggest,
        relevanceScore: output.relevanceScore,
      },
    });
    this.analytics.capture({
      event: 'ai_workflow_completed',
      distinctId: context.userId,
      traceId,
      groups: { organization: context.organizationId },
      properties: {
        aiSurface: 'communication-slack-suggestion',
        ruleId: rule.id,
        durationMs: Date.now() - startedAt,
        shouldSuggest: output.shouldSuggest,
        relevanceScore: output.relevanceScore,
      },
    });

    return {
      shouldSuggest: output.shouldSuggest,
      relevanceScore: output.relevanceScore,
      message: output.message,
      messageBlocks: blocks,
      refinedRecipients: recipients,
      reasoning: `AI: ${output.reasoning}`,
    };
  }

  /**
   * Build user prompt with context for AI
   */
  private buildUserPrompt(
    rule: SuggestionRule,
    context: TriggerContext,
    recipients: Recipient[],
  ): string {
    const recipientList = recipients.map((r) => `${r.type}: ${r.name}`).join(', ');

    return JSON.stringify(
      {
        trigger: context.trigger,
        ruleName: rule.name,
        ruleDescription: rule.description,
        suggestionType: rule.suggestionType,
        recipients: recipientList,
        context: {
          type: context.contextType,
          id: context.contextId,
          metadata: context.metadata,
        },
      },
      null,
      2,
    );
  }

  /**
   * Template-based refinement (fallback when no LLM)
   */
  private async refineWithTemplate(
    rule: SuggestionRule,
    context: TriggerContext,
    recipients: Recipient[],
  ): Promise<AIRefinementOutput> {
    const message = this.generateMessage(rule, context);
    const blocks = this.generateBlocks(rule, context, message);
    const relevanceScore = this.calculateRelevance(rule, context);

    return {
      shouldSuggest: relevanceScore > 0.3,
      relevanceScore,
      message,
      messageBlocks: blocks,
      refinedRecipients: recipients,
      reasoning: `Template-based: ${rule.name} triggered with score ${relevanceScore.toFixed(2)}`,
    };
  }

  /**
   * Generate human-readable message from rule and context
   */
  private generateMessage(rule: SuggestionRule, context: TriggerContext): string {
    const { metadata } = context;

    switch (rule.id) {
      case 'meeting-share-summary':
        return this.formatMeetingSummaryMessage(metadata);

      case 'meeting-notify-absent':
        return this.formatAbsentNotificationMessage(metadata);

      case 'meeting-announce-decisions':
        return this.formatDecisionsMessage(metadata);

      case 'task-notify-assignee':
        return this.formatTaskAssignmentMessage(metadata);

      case 'task-created-channel':
        return this.formatNewTaskMessage(metadata);

      case 'action-items-channel':
        return this.formatActionItemsMessage(metadata);

      case 'action-items-assignees':
        return this.formatActionItemAssigneeMessage(metadata);

      case 'blocker-alert-manager':
        return this.formatBlockerMessage(metadata);

      case 'chat-share-answer':
        return this.formatChatAnswerMessage(metadata);

      default:
        return rule.messageTemplate ?? 'Would you like to share this on Slack?';
    }
  }

  private formatMeetingSummaryMessage(metadata: TriggerContext['metadata']): string {
    const title = metadata.meetingTitle ?? 'Meeting';
    const participantCount = metadata.participants?.length ?? 0;
    const summary = metadata.summary ?? '';

    const preview = summary.length > 100 ? `${summary.slice(0, 100)}...` : summary;

    return `📋 *${title}* just wrapped up with ${participantCount} participants.\n\n${preview}`;
  }

  private formatAbsentNotificationMessage(metadata: TriggerContext['metadata']): string {
    const title = metadata.meetingTitle ?? 'the meeting';

    return `Hey! You were mentioned in *${title}* but couldn't make it. Here's what you missed...`;
  }

  private formatDecisionsMessage(metadata: TriggerContext['metadata']): string {
    const decisions = metadata.decisions ?? [];
    const title = metadata.meetingTitle ?? 'Meeting';

    if (decisions.length === 0) {
      return `Decisions from *${title}*`;
    }

    const decisionList = decisions
      .slice(0, 3)
      .map((d, i) => `${i + 1}. ${d}`)
      .join('\n');

    const moreText = decisions.length > 3 ? `\n_...and ${decisions.length - 3} more_` : '';

    return `📢 *Decisions from ${title}*\n\n${decisionList}${moreText}`;
  }

  private formatTaskAssignmentMessage(metadata: TriggerContext['metadata']): string {
    const taskTitle = metadata.taskTitle ?? 'New task';
    const priority = metadata.priority ?? '';
    const dueDate = metadata.dueDate ?? '';

    let message = `📌 You've been assigned: *${taskTitle}*`;

    if (priority === 'URGENT' || priority === 'HIGH') {
      message += ` ⚡️ _${priority} priority_`;
    }

    if (dueDate) {
      message += `\n📅 Due: ${dueDate}`;
    }

    return message;
  }

  private formatNewTaskMessage(metadata: TriggerContext['metadata']): string {
    const taskTitle = metadata.taskTitle ?? 'New task';
    const priority = metadata.priority ?? '';
    const assigneeName = metadata.assigneeName ?? '';

    let message = `🆕 *New ${priority} priority task*: ${taskTitle}`;

    if (assigneeName) {
      message += `\n👤 Assigned to: ${assigneeName}`;
    }

    return message;
  }

  private formatActionItemsMessage(metadata: TriggerContext['metadata']): string {
    const items = metadata.actionItems ?? [];
    const title = metadata.meetingTitle ?? 'Meeting';

    if (items.length === 0) {
      return `Action items from *${title}*`;
    }

    const itemList = items
      .slice(0, 5)
      .map((item) => {
        const assignee = item.assigneeName ? ` → ${item.assigneeName}` : '';
        return `• ${item.title}${assignee}`;
      })
      .join('\n');

    return `📝 *${items.length} action items from ${title}*\n\n${itemList}`;
  }

  private formatActionItemAssigneeMessage(metadata: TriggerContext['metadata']): string {
    const items = metadata.actionItems ?? [];
    const title = metadata.meetingTitle ?? 'the meeting';

    const assignedItem = items.find((i) => i.assigneeId);
    const itemTitle = assignedItem?.title ?? 'an action item';

    return `📝 From *${title}*: You've got an action item - "${itemTitle}"`;
  }

  private formatBlockerMessage(metadata: TriggerContext['metadata']): string {
    const blocker = metadata.blockerDescription ?? 'A blocker was identified';
    const taskTitle = metadata.taskTitle ?? '';

    let message = `🚧 *Blocker Alert*\n\n${blocker}`;

    if (taskTitle) {
      message += `\n\n_Blocking task: ${taskTitle}_`;
    }

    return message;
  }

  private formatChatAnswerMessage(metadata: TriggerContext['metadata']): string {
    const question = metadata.question ?? '';
    const answer = metadata.answer ?? '';

    const preview = answer.length > 200 ? `${answer.slice(0, 200)}...` : answer;

    if (question) {
      return `💡 *Q:* ${question}\n\n*A:* ${preview}`;
    }

    return preview;
  }

  /**
   * Generate Slack Block Kit blocks for rich formatting
   */
  private generateBlocks(
    rule: SuggestionRule,
    context: TriggerContext,
    message: string,
  ): SlackBlock[] {
    const blocks: SlackBlock[] = [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: message,
        },
      },
    ];

    // Add context block for metadata
    const contextElements = this.buildContextElements(context);
    if (contextElements.length > 0) {
      blocks.push({
        type: 'context',
        elements: contextElements,
      });
    }

    return blocks;
  }

  private buildContextElements(context: TriggerContext): Array<{ type: string; text: string }> {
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
        metadata.priority === 'URGENT' ? '🔴' : metadata.priority === 'HIGH' ? '🟠' : '🟢';
      elements.push({
        type: 'mrkdwn',
        text: `${emoji} ${metadata.priority}`,
      });
    }

    return elements.slice(0, 3); // Slack limits context elements
  }

  /**
   * Calculate relevance score for a suggestion (0-1)
   */
  private calculateRelevance(rule: SuggestionRule, context: TriggerContext): number {
    let score = 0.5; // Base score

    // Priority boost
    score += rule.priority / 200;

    // Content richness boost
    const { metadata } = context;

    if (metadata.summary && metadata.summary.length > 100) score += 0.1;
    if (metadata.decisions && metadata.decisions.length > 0) score += 0.1;
    if (metadata.actionItems && metadata.actionItems.length > 0) score += 0.1;
    if (metadata.priority === 'URGENT') score += 0.15;
    if (metadata.priority === 'HIGH') score += 0.1;

    // Cap at 1.0
    return Math.min(score, 1.0);
  }

  /**
   * Check if AI refinement is available
   */
  isAIEnabled(): boolean {
    return this.aiService.isAvailable();
  }
}
