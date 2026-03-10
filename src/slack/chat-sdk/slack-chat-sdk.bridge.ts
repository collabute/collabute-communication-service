type ChatModule = typeof import('chat');
type SlackAdapterModule = typeof import('@chat-adapter/slack');
type RedisStateModule = typeof import('@chat-adapter/state-redis');

interface ChatSdkModules {
  chat: ChatModule;
  redisState: RedisStateModule;
  slack: SlackAdapterModule;
}

const dynamicImport = new Function(
  'specifier',
  'return import(specifier)',
) as <T>(specifier: string) => Promise<T>;

let modulesPromise: Promise<ChatSdkModules> | null = null;

export function loadChatSdkModules(): Promise<ChatSdkModules> {
  modulesPromise ??= Promise.all([
    dynamicImport<ChatModule>('chat'),
    dynamicImport<SlackAdapterModule>('@chat-adapter/slack'),
    dynamicImport<RedisStateModule>('@chat-adapter/state-redis'),
  ]).then(([chat, slack, redisState]) => ({ chat, redisState, slack }));

  return modulesPromise;
}
