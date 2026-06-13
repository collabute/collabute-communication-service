type ChatModule = typeof import('chat');
type TeamsAdapterModule = typeof import('@chat-adapter/teams');
type RedisStateModule = typeof import('@chat-adapter/state-redis');

interface TeamsChatSdkModules {
  chat: ChatModule;
  redisState: RedisStateModule;
  teams: TeamsAdapterModule;
}

const dynamicImport = new Function('specifier', 'return import(specifier)') as <T>(
  specifier: string,
) => Promise<T>;

let modulesPromise: Promise<TeamsChatSdkModules> | null = null;

export function loadTeamsChatSdkModules(): Promise<TeamsChatSdkModules> {
  modulesPromise ??= Promise.all([
    dynamicImport<ChatModule>('chat'),
    dynamicImport<TeamsAdapterModule>('@chat-adapter/teams'),
    dynamicImport<RedisStateModule>('@chat-adapter/state-redis'),
  ]).then(([chat, teams, redisState]) => ({ chat, redisState, teams }));

  return modulesPromise;
}
