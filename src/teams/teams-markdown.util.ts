/**
 * Escape user-controlled text before interpolating it into Teams markdown
 * messages (`textFormat: 'markdown'`) or Adaptive Card `TextBlock`s.
 *
 * Meeting titles, summaries, decisions, and action items originate from
 * meeting participants and are attacker-influenceable. Without escaping they
 * can inject markdown links (`[label](https://phishing)`), emphasis, code
 * spans, or HTML into bot-posted messages. This mirrors the Slack mrkdwn
 * hardening (`escapeSlackText`) for the Teams surface, which renders a
 * different markdown dialect.
 *
 * Only the variable, user-supplied portions of a message should be passed
 * through this — the surrounding structural markdown (`**`, `- `) is added by
 * us and must stay intact.
 */
export function escapeTeamsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\') // escape pre-existing backslashes first
    .replace(/&/g, '&amp;') // neutralize HTML entities / tags
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([`*_~[\]])/g, '\\$1'); // break markdown links / emphasis / code
}
