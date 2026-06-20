#!/usr/bin/env bash
# Create or verify Collabute Chat SDK PostHog feature flags via the REST API.
#
# Requires:
#   POSTHOG_CLI_API_KEY  — personal API key with feature_flag:write
#   POSTHOG_CLI_PROJECT_ID — defaults to 305636 (Collabute-Desktop)
#
# Usage:
#   ./scripts/posthog-chat-sdk-flags.sh
#   POSTHOG_CLI_PROJECT_ID=305636 ./scripts/posthog-chat-sdk-flags.sh

set -euo pipefail

API_KEY="${POSTHOG_CLI_API_KEY:-${POSTHOG_PERSONAL_API_KEY:-}}"
PROJECT_ID="${POSTHOG_CLI_PROJECT_ID:-305636}"
HOST="${POSTHOG_CLI_HOST:-https://us.posthog.com}"

if [[ -z "$API_KEY" ]]; then
  echo "Set POSTHOG_CLI_API_KEY (or POSTHOG_PERSONAL_API_KEY) with feature_flag:write scope." >&2
  exit 1
fi

create_org_flag() {
  local key="$1"
  local name="$2"
  shift 2
  local tags_json
  tags_json=$(printf '%s\n' "$@" | jq -R . | jq -s .)

  local existing
  existing=$(curl -fsS \
    -H "Authorization: Bearer ${API_KEY}" \
    "${HOST}/api/projects/${PROJECT_ID}/feature_flags/?search=${key}")

  if echo "$existing" | jq -e --arg key "$key" '.results[] | select(.key == $key)' >/dev/null; then
    echo "Flag already exists: ${key}"
    return 0
  fi

  curl -fsS -X POST \
    -H "Authorization: Bearer ${API_KEY}" \
    -H "Content-Type: application/json" \
    "${HOST}/api/projects/${PROJECT_ID}/feature_flags/" \
    -d "$(jq -n \
      --arg key "$key" \
      --arg name "$name" \
      --argjson tags "$tags_json" \
      '{
        key: $key,
        name: $name,
        active: true,
        tags: $tags,
        filters: {
          aggregation_group_type_index: 0,
          groups: [
            {
              properties: [],
              rollout_percentage: 0,
              aggregation_group_type_index: 0
            }
          ]
        }
      }')" | jq '{id, key, active, _posthogUrl: ("'"${HOST}"'/project/'"${PROJECT_ID}"'/feature_flags/" + (.id | tostring))}'

  echo "Created flag: ${key}"
}

create_org_flag "teams-chat-sdk" \
  "Microsoft Teams Chat SDK agent (@mentions, DMs, commands, card actions)" \
  integrations teams chat-sdk

create_org_flag "slack-chat-sdk" \
  "Slack Chat SDK agent (@mentions, DMs, commands, interactive actions)" \
  integrations slack chat-sdk

echo "Done. Roll out per Collabute organization in PostHog (group type: organization)."
