import { Injectable, Logger } from '@nestjs/common';
import { AiService } from '../../ai';
import type {
  AgentIntent,
  ConversationMessage,
} from './agent.types';

const INTENT_SYSTEM_PROMPT = `You are an intent classifier for a meeting and task management assistant.
Given a user message, classify the intent and extract relevant entities.

Available intents:
- meeting_summary: User wants to see meeting summaries. Extract: query (search term), timeframe (today/yesterday/this_week/last_week)
- task_list: User wants to see their tasks. Extract: filter (assigned/created/all/overdue)
- task_create: User wants to create a task. Extract: title (required), assignee, dueDate
- search_meetings: User wants to search meetings. Extract: query (required)
- share_to_channel: User wants to share content to a channel. Extract: content, channel, contentType (meeting_summary/action_items/custom)
- general_question: General question about meetings/tasks. Extract: query
- greeting: User is greeting (hi, hello, hey, etc.)
- help: User wants help or asks what you can do

Respond with JSON only:
{
  "type": "<intent_type>",
  // Include relevant extracted fields based on intent type
}

Examples:
- "What happened in today's standup?" -> {"type":"meeting_summary","query":"standup","timeframe":"today"}
- "Show my tasks" -> {"type":"task_list","filter":"assigned"}
- "Create a task: Review PR #123" -> {"type":"task_create","title":"Review PR #123"}
- "Hi!" -> {"type":"greeting"}
- "What can you do?" -> {"type":"help"}`;

@Injectable()
export class IntentParserService {
  private readonly logger = new Logger(IntentParserService.name);

  constructor(private readonly aiService: AiService) {}

  async parseIntent(
    text: string,
    conversationHistory: ConversationMessage[] = [],
  ): Promise<AgentIntent> {
    // Fast path for common patterns
    const fastIntent = this.tryFastParse(text);
    if (fastIntent) {
      return fastIntent;
    }

    // Use AI for complex intent classification
    if (!this.aiService.isAvailable()) {
      this.logger.warn('AI not available, falling back to basic parsing');
      return this.fallbackParse(text);
    }

    try {
      const messages = this.buildMessages(text, conversationHistory);
      const response = await this.aiService.generateText({
        model: 'groq/llama-3.1-8b-instant',
        messages,
        temperature: 0.1,
      });

      const intent = this.parseJsonResponse(response);
      this.logger.debug(`Parsed intent: ${intent.type}`);
      return intent;
    } catch (error) {
      this.logger.error('Failed to parse intent with AI', error);
      return this.fallbackParse(text);
    }
  }

  private tryFastParse(text: string): AgentIntent | null {
    const lower = text.toLowerCase().trim();

    // Greetings
    if (/^(hi|hello|hey|greetings|good\s*(morning|afternoon|evening))[\s!.]*$/i.test(lower)) {
      return { type: 'greeting' };
    }

    // Help
    if (/^(help|what can you do|how do you work|what are you|commands)[\s?!.]*$/i.test(lower)) {
      return { type: 'help' };
    }

    // Simple task list requests
    if (/^(show|list|get|my)\s*(my\s*)?(tasks?|todos?)[\s?.!]*$/i.test(lower)) {
      return { type: 'task_list', filter: 'assigned' };
    }

    // Simple meeting requests
    if (/^(what|any)\s*(happened|meetings?).*today/i.test(lower)) {
      return { type: 'meeting_summary', timeframe: 'today' };
    }

    if (/^(what|any)\s*(happened|meetings?).*yesterday/i.test(lower)) {
      return { type: 'meeting_summary', timeframe: 'yesterday' };
    }

    return null;
  }

  private fallbackParse(text: string): AgentIntent {
    const lower = text.toLowerCase();

    if (lower.includes('task') && (lower.includes('create') || lower.includes('add'))) {
      const titleMatch = text.match(/(?:create|add)\s*(?:a\s*)?(?:task)?[:\s]+(.+)/i);
      return {
        type: 'task_create',
        title: titleMatch?.[1]?.trim() ?? text,
      };
    }

    if (lower.includes('task') || lower.includes('todo')) {
      return { type: 'task_list', filter: 'assigned' };
    }

    if (lower.includes('meeting') || lower.includes('summary') || lower.includes('standup')) {
      return { type: 'meeting_summary', query: text };
    }

    if (lower.includes('share') && lower.includes('channel')) {
      return { type: 'share_to_channel', content: text, channel: '', contentType: 'custom' };
    }

    return { type: 'general_question', query: text };
  }

  private buildMessages(
    text: string,
    history: ConversationMessage[],
  ): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: INTENT_SYSTEM_PROMPT },
    ];

    // Add recent conversation history for context (last 3 messages)
    const recentHistory = history.slice(-3);
    for (const msg of recentHistory) {
      messages.push({ role: msg.role, content: msg.content });
    }

    messages.push({ role: 'user', content: text });

    return messages;
  }

  private parseJsonResponse(response: string): AgentIntent {
    try {
      // Extract JSON from potential markdown code blocks
      const jsonMatch = response.match(/```(?:json)?\s*([\s\S]*?)\s*```/) ?? [null, response];
      const jsonStr = jsonMatch[1] ?? response;

      const parsed = JSON.parse(jsonStr.trim());

      // Validate and normalize the intent
      const intentType = parsed.type as AgentIntent['type'];

      switch (intentType) {
        case 'meeting_summary':
          return {
            type: 'meeting_summary',
            meetingId: parsed.meetingId,
            query: parsed.query,
            timeframe: parsed.timeframe,
          };
        case 'task_list':
          return {
            type: 'task_list',
            filter: parsed.filter ?? 'assigned',
          };
        case 'task_create':
          return {
            type: 'task_create',
            title: parsed.title ?? 'New Task',
            assignee: parsed.assignee,
            dueDate: parsed.dueDate,
          };
        case 'search_meetings':
          return {
            type: 'search_meetings',
            query: parsed.query ?? '',
          };
        case 'share_to_channel':
          return {
            type: 'share_to_channel',
            content: parsed.content ?? '',
            channel: parsed.channel ?? '',
            contentType: parsed.contentType ?? 'custom',
          };
        case 'greeting':
          return { type: 'greeting' };
        case 'help':
          return { type: 'help' };
        default:
          return {
            type: 'general_question',
            query: parsed.query ?? '',
          };
      }
    } catch (error) {
      this.logger.warn(`Failed to parse JSON response: ${response}`, error);
      return { type: 'general_question', query: '' };
    }
  }
}
