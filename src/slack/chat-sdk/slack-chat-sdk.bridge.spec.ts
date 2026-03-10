import { loadChatSdkModules } from './slack-chat-sdk.bridge';

describe('loadChatSdkModules', () => {
  it.skip(
    'loads the ESM Chat SDK packages through the bridge',
    async () => {
      const modules = await loadChatSdkModules();

      expect(typeof modules.chat.Chat).toBe('function');
      expect(typeof modules.slack.createSlackAdapter).toBe('function');
      expect(typeof modules.redisState.createRedisState).toBe('function');
    },
  );
});
