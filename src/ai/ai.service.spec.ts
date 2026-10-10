import { ConfigService } from '@nestjs/config';
import { generateText, streamText } from 'ai';
import { AiService, type StreamEvent } from './ai.service';

jest.mock('ai', () => ({
  generateText: jest.fn(),
  streamText: jest.fn(),
  isStepCount: jest.fn(() => ({ type: 'step-count' })),
}));
jest.mock('@ai-sdk/openai', () => ({
  createOpenAI: jest.fn(() => ({
    chat: jest.fn(() => ({ modelId: 'anthropic/claude-haiku-5.5' })),
  })),
}));
jest.mock('@posthog/ai', () => ({ withTracing: (model: unknown) => model }));
jest.mock('posthog-node', () => ({ PostHog: jest.fn() }));

const mockedGenerateText = jest.mocked(generateText);
const mockedStreamText = jest.mocked(streamText);

async function* streamParts(parts: unknown[]): AsyncGenerator<unknown> {
  for (const part of parts) yield part;
}

describe('AiService streaming contract', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  function createService(): AiService {
    return new AiService({
      get: jest.fn((key: string, fallback?: unknown) =>
        key === 'OPENROUTER_API_KEY' ? 'test-key' : fallback,
      ),
    } as unknown as ConfigService);
  }

  it('forwards AI SDK v6 text deltas', async () => {
    mockedStreamText.mockReturnValue({
      stream: streamParts([{ type: 'text-delta', id: 'text-1', text: 'Hello' }]),
    } as never);
    const events: StreamEvent[] = [];
    for await (const event of createService().streamWithTools({
      model: 'anthropic/claude-haiku-5.5',
      messages: [{ role: 'user', content: 'Say hello' }],
      tools: {},
    })) {
      events.push(event);
    }
    expect(events).toContainEqual({ type: 'chunk', content: 'Hello' });
  });

  it('synthesizes a final answer after a tool-only completion', async () => {
    mockedStreamText.mockReturnValue({
      stream: streamParts([
        {
          type: 'tool-result',
          toolCallId: 'tool-1',
          toolName: 'searchSlackMessages',
          output: { message: 'Three messages matched the release topic.' },
        },
      ]),
    } as never);
    mockedGenerateText.mockResolvedValue({
      text: 'Three Slack messages matched the release topic.',
    } as never);
    const events: StreamEvent[] = [];
    for await (const event of createService().streamWithTools({
      model: 'anthropic/claude-haiku-5.5',
      messages: [{ role: 'user', content: 'Check Slack for release updates' }],
      tools: {
        searchSlackMessages: {
          description: 'Search Slack',
          inputSchema: {} as never,
          execute: jest.fn(),
        },
      },
    })) {
      events.push(event);
    }
    expect(events).toContainEqual({
      type: 'chunk',
      content: 'Three Slack messages matched the release topic.',
    });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });
});
