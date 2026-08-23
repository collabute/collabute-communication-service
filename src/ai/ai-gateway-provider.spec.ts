import { AI_GATEWAY_CHAT_MODEL, mergeBedrockGatewayProviderOptions } from './ai-gateway-provider';
import { AiService } from './ai.service';

describe('AI Gateway provider', () => {
  it('uses Luna as the pinned chat model', () => {
    expect(AI_GATEWAY_CHAT_MODEL).toBe('openai/gpt-5.6-luna');
  });

  it('prefers Bedrock and fails over to OpenAI', () => {
    expect(mergeBedrockGatewayProviderOptions()).toEqual({
      gateway: {
        order: ['bedrock', 'openai'],
        only: ['bedrock', 'openai'],
      },
    });
  });

  it('enforces Luna via Bedrock when a caller requests a stale model', () => {
    const config = {
      get: jest.fn((key: string) =>
        key === 'AI_GATEWAY_API_KEY' ? 'test-ai-gateway-key' : undefined,
      ),
    };
    const service = new AiService(config as never);

    const model = service.getLanguageModel('anthropic/legacy-model') as { modelId: string };

    expect(model.modelId).toBe('openai/gpt-5.6-luna');
  });
});
