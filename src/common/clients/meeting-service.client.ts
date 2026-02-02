import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InternalServiceClient,
  type InternalCallContext,
} from './internal-service-client';

/**
 * Stream events from Meeting Service agent-stream endpoint
 */
export interface AgentStreamEvent {
  type: 'chunk' | 'tool_call' | 'tool_result' | 'done' | 'error';
  content?: string;
  error?: string;
  toolCall?: {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  };
  toolResult?: {
    id: string;
    result: unknown;
  };
}

export interface CalendarEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  location?: string;
  meetLink?: string;
  attendees?: Array<{ email: string; name?: string }>;
}

export interface Meeting {
  id: string;
  title: string;
  status: string;
  startTime?: string;
  endTime?: string;
  duration?: number;
  hasTranscript: boolean;
  hasSummary: boolean;
}

export interface MeetingSummary {
  id: string;
  title: string;
  summary?: string;
  keyPoints?: string[];
  actionItems?: Array<{
    text: string;
    assignee?: string;
  }>;
  decisions?: string[];
  participants?: string[];
}

export interface EmailResult {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
}

/**
 * Client for Meeting Service internal APIs.
 * Provides access to calendar, meetings, email, and AI chat.
 */
@Injectable()
export class MeetingServiceClient {
  private readonly logger = new Logger(MeetingServiceClient.name);
  private readonly baseUrl: string;
  private readonly serviceKey: string | undefined;

  constructor(
    private readonly client: InternalServiceClient,
    private readonly configService: ConfigService,
  ) {
    this.baseUrl =
      this.configService.get<string>('MEETING_SERVICE_URL') ??
      'http://localhost:3001';
    this.serviceKey = this.configService.get<string>('INTERNAL_SERVICE_KEY');
  }

  /** Stream read timeout in milliseconds */
  private readonly STREAM_TIMEOUT_MS = 60_000;

  /**
   * Stream AI agent chat from Meeting Service
   * Returns AsyncGenerator of stream events
   */
  async *streamAgentChat(
    ctx: InternalCallContext,
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    conversationId?: string,
  ): AsyncGenerator<AgentStreamEvent> {
    const url = `${this.baseUrl}/chat/agent-stream`;

    this.logger.debug(
      `Starting agent stream: conversationId=${conversationId ?? 'new'}`,
    );

    // 7b: AbortController for stream timeout
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const resetTimeout = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        this.logger.warn('Stream timeout reached, aborting');
        controller.abort();
      }, this.STREAM_TIMEOUT_MS);
    };

    try {
      resetTimeout();

      const response = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'x-user-id': ctx.userId,
          'x-organization-id': ctx.organizationId,
          ...(ctx.userEmail && { 'x-user-email': ctx.userEmail }),
          ...(this.serviceKey && { 'x-internal-service-key': this.serviceKey }),
        },
        body: JSON.stringify({
          message,
          history,
          conversationId,
        }),
      });

      if (!response.ok) {
        this.logger.error(`Agent stream failed: ${response.status}`);
        yield {
          type: 'error',
          error: `Meeting service error: ${response.status}`,
        };
        return;
      }

      if (!response.body) {
        yield { type: 'error', error: 'No response body' };
        return;
      }

      // Parse SSE stream
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        // Reset timeout on each chunk received
        resetTimeout();

        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6).trim();
            if (data) {
              try {
                const event = JSON.parse(data) as AgentStreamEvent;
                yield event;
                if (event.type === 'done' || event.type === 'error') {
                  return;
                }
              } catch (e) {
                this.logger.warn(`Failed to parse SSE event: ${data}`);
              }
            }
          }
        }
      }
    } catch (error) {
      if (controller.signal.aborted) {
        this.logger.error('Agent stream timed out after 60s');
        yield { type: 'error', error: 'Stream timed out. Please try again.' };
        return;
      }

      const message =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Agent stream error: ${message}`);
      yield { type: 'error', error: `Connection failed: ${message}` };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  /**
   * Get upcoming calendar events
   */
  async getUpcomingEvents(
    ctx: InternalCallContext,
    hoursAhead = 48,
  ): Promise<{ type: string; events: CalendarEvent[] }> {
    try {
      const events = await this.client.call<CalendarEvent[]>(
        this.baseUrl,
        '/calendar/events',
        ctx,
        {
          query: {
            timeMin: new Date().toISOString(),
            timeMax: new Date(
              Date.now() + hoursAhead * 60 * 60 * 1000,
            ).toISOString(),
          },
        },
      );
      return { type: 'calendar_events', events };
    } catch (error) {
      return {
        type: 'calendar_events',
        events: [],
      };
    }
  }

  /**
   * Get calendar events for a specific date
   */
  async getEventsForDate(
    ctx: InternalCallContext,
    date: string,
  ): Promise<{ type: string; events: CalendarEvent[] }> {
    try {
      const targetDate = new Date(date);
      const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
      const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));

      const events = await this.client.call<CalendarEvent[]>(
        this.baseUrl,
        '/calendar/events',
        ctx,
        {
          query: {
            timeMin: startOfDay.toISOString(),
            timeMax: endOfDay.toISOString(),
          },
        },
      );
      return { type: 'calendar_events', events };
    } catch (error) {
      return { type: 'calendar_events', events: [] };
    }
  }

  /**
   * Get recent recorded meetings
   */
  async getRecentMeetings(
    ctx: InternalCallContext,
    limit = 5,
  ): Promise<{ type: string; meetings: Meeting[] }> {
    try {
      const response = await this.client.call<{ meetings: Meeting[] }>(
        this.baseUrl,
        '/meetings',
        ctx,
        {
          query: { limit: String(limit) },
        },
      );
      return { type: 'meetings', meetings: response.meetings ?? [] };
    } catch (error) {
      return { type: 'meetings', meetings: [] };
    }
  }

  /**
   * Get meeting summary by ID or most recent
   */
  async getMeetingSummary(
    ctx: InternalCallContext,
    meetingId?: string,
  ): Promise<{ type: string; meeting: MeetingSummary | null; error?: string }> {
    try {
      const path = meetingId ? `/meetings/${meetingId}` : '/meetings/recent';
      const meeting = await this.client.call<MeetingSummary>(
        this.baseUrl,
        path,
        ctx,
      );
      return { type: 'meeting_summary', meeting };
    } catch (error) {
      return {
        type: 'meeting_summary',
        meeting: null,
        error: 'Could not fetch meeting summary',
      };
    }
  }

  /**
   * Search emails in Gmail
   */
  async searchEmails(
    ctx: InternalCallContext,
    query: string,
    maxResults = 10,
  ): Promise<{ type: string; emails: EmailResult[]; error?: string }> {
    try {
      const response = await this.client.call<{ messages: EmailResult[] }>(
        this.baseUrl,
        '/gmail/search',
        ctx,
        {
          query: {
            q: query,
            maxResults: String(maxResults),
          },
        },
      );
      return { type: 'emails', emails: response.messages ?? [] };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown error';
      if (message.includes('not connected') || message.includes('401')) {
        return {
          type: 'emails',
          emails: [],
          error:
            'Gmail is not connected. Please connect your Gmail account in Settings.',
        };
      }
      return { type: 'emails', emails: [], error: 'Could not search emails' };
    }
  }
}
