import { ConfigService } from '@nestjs/config';
import { createGateway, generateText, streamText } from 'ai';
import { AiService, type StreamEvent } from './ai.service';

jest.mock('ai', () => ({
  createGateway: jest.fn(),
  generateText: jest.fn(),
  streamText: jest.fn(),
  stepCountIs: jest.fn(() => ({ type: 'step-count' })),
}));
jest.mock('@posthog/ai', () => ({ withTracing: (model: unknown) => model }));
jest.mock('posthog-node', () => ({ PostHog: jest.fn() }));

const mockedCreateGateway = jest.mocked(createGateway);
const mockedGenerateText = jest.mocked(generateText);
const mockedStreamText = jest.mocked(streamText);

async function* streamParts(parts: unknown[]): AsyncGenerator<unknown> {
  for (const part of parts) yield part;
}

describe('AiService streaming contract', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedCreateGateway.mockReturnValue({
      languageModel: jest.fn().mockReturnValue({ modelId: 'test-model' }),
    } as never);
  });

  function createService(): AiService {
    return new AiService({
      get: jest.fn((key: string, fallback?: unknown) =>
        key === 'AI_GATEWAY_API_KEY' ? 'test-key' : fallback,
      ),
    } as unknown as ConfigService);
  }

  it('forwards AI SDK v6 text deltas', async () => {
    mockedStreamText.mockReturnValue({
      fullStream: streamParts([{ type: 'text-delta', id: 'text-1', text: 'Hello' }]),
    } as never);
    const events: StreamEvent[] = [];
    for await (const event of createService().streamWithTools({
      model: 'gateway/test',
      messages: [{ role: 'user', content: 'Say hello' }],
      tools: {},
    })) {
      events.push(event);
    }
    expect(events).toContainEqual({ type: 'chunk', content: 'Hello' });
  });

  it('synthesizes a final answer after a tool-only completion', async () => {
    mockedStreamText.mockReturnValue({
      fullStream: streamParts([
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
      model: 'gateway/test',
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
