// Workspaces connected before `slackWorkspaces.installerUserId` was switched
// to store the Collabute user id (it previously held Slack's
// `authed_user.id`) may still have a raw Slack user id on file until the
// workspace is reconnected. Slack user ids look like "U0123ABCDE" — all
// uppercase letters/digits starting with "U" — while Collabute ids (cuid2)
// are lowercase. Use this to avoid sending the gateway a notification
// addressed to a Slack id, which fails FK validation.
const SLACK_USER_ID_PATTERN = /^U[A-Z0-9]+$/;

export function looksLikeSlackUserId(value: string): boolean {
  return SLACK_USER_ID_PATTERN.test(value);
}
