export interface SlackChannelAccessCapabilities {
  canReadPublicChannels: boolean;
  canReadPrivateChannels: boolean;
}

export const CHANNEL_ACCESS_UNVERIFIED_WARNING =
  'Slack connected, but channel access could not be verified right now.';

export function normalizeSlackScopes(scopes: Iterable<string>): string[] {
  return Array.from(
    new Set(
      Array.from(scopes)
        .map((scope) => scope.trim())
        .filter((scope) => scope.length > 0),
    ),
  ).sort();
}

export function parseSlackScopeString(scopeString?: string | null): string[] | null {
  if (!scopeString) {
    return null;
  }

  return normalizeSlackScopes(scopeString.split(','));
}

export function deriveChannelAccessCapabilities(
  scopes: readonly string[],
): SlackChannelAccessCapabilities {
  return {
    canReadPublicChannels: scopes.includes('channels:read'),
    canReadPrivateChannels: scopes.includes('groups:read'),
  };
}

export function buildChannelAccessWarnings(capabilities: SlackChannelAccessCapabilities): string[] {
  if (!capabilities.canReadPublicChannels) {
    return ['Channel access unavailable; reconnect Slack with channels:read and groups:read.'];
  }

  if (!capabilities.canReadPrivateChannels) {
    return ['Private channel access unavailable; public channels only.'];
  }

  return [];
}
