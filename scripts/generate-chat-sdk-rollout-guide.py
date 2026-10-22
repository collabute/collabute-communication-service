#!/usr/bin/env python3
"""Generate the Chat SDK per-organization rollout DOCX guide."""

from __future__ import annotations

from datetime import date
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Inches, Pt, RGBColor

OUTPUT = Path(__file__).resolve().parent.parent / "docs" / "chat-sdk-org-rollout-guide.docx"


def add_title(doc: Document, text: str) -> None:
    p = doc.add_heading(text, level=0)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER


def add_note(doc: Document, text: str) -> None:
    p = doc.add_paragraph()
    run = p.add_run("Note: ")
    run.bold = True
    p.add_run(text)


def add_bullet(doc: Document, text: str, level: int = 0) -> None:
    p = doc.add_paragraph(text, style="List Bullet")
    if level:
        p.paragraph_format.left_indent = Inches(0.25 * level)


def add_numbered(doc: Document, text: str) -> None:
    doc.add_paragraph(text, style="List Number")


def add_code(doc: Document, text: str) -> None:
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.font.name = "Menlo"
    run.font.size = Pt(9)
    p.paragraph_format.left_indent = Inches(0.25)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(4)


def build() -> Document:
    doc = Document()
    normal = doc.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)

    add_title(doc, "Collabute Chat SDK Rollout Guide")
    subtitle = doc.add_paragraph("Enable Teams or Slack agent features for one organization")
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    subtitle.runs[0].font.size = Pt(12)
    subtitle.runs[0].font.color.rgb = RGBColor(0x55, 0x55, 0x55)

    meta = doc.add_paragraph(f"Last updated: {date.today().isoformat()}")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta.runs[0].font.size = Pt(9)
    meta.runs[0].font.color.rgb = RGBColor(0x88, 0x88, 0x88)

    doc.add_paragraph()

    doc.add_heading("1. What this controls", level=1)
    doc.add_paragraph(
        "Chat SDK rollout is managed in PostHog using organization-scoped feature flags. "
        "This gates the interactive bot agent layer only — not the core integration."
    )
    doc.add_heading("Always on (no flag required)", level=2)
    for item in [
        "Connect / disconnect Teams or Slack in Collabute desktop settings",
        "Channel monitors and message buffering",
        "Inbox suggestions and proactive cards",
        "Share meeting summaries to Teams or Slack",
    ]:
        add_bullet(doc, item)

    doc.add_heading("Gated by PostHog flags", level=2)
    for item in [
        "teams-chat-sdk — @mentions, DMs, /collabute commands, Adaptive Card button actions",
        "slack-chat-sdk — @mentions, DMs, slash commands, interactive Slack actions",
    ]:
        add_bullet(doc, item)

    doc.add_heading("2. Prerequisites", level=1)
    add_numbered(doc, "The customer organization has already connected Microsoft Teams (or Slack) in Collabute.")
    add_numbered(doc, "collabute-communication-service is deployed with POSTHOG_PROJECT_API_KEY and POSTHOG_HOST set.")
    add_numbered(
        doc,
        "TEAMS_CHAT_SDK_FORCE_DISABLED (or SLACK_CHAT_SDK_FORCE_DISABLED) is false (or unset) in SSM Parameter Store "
        "for the communication process (/collabute/<prod|dev>/communication/).",
    )
    add_numbered(doc, "You know the Collabute organization UUID you want to enable.")
    add_note(
        doc,
        "Flag evaluation is cached for about 60 seconds in the communication service. "
        "After changing PostHog, wait up to one minute before re-testing.",
    )

    doc.add_heading("3. Find the Collabute organization ID", level=1)
    doc.add_paragraph("You need the internal Collabute organization UUID (not the Microsoft tenant ID).")

    doc.add_heading("Option A — Database (recommended)", level=2)
    doc.add_paragraph("After the org connects Teams, query teams_tenants:")
    add_code(
        doc,
        "SELECT organization_id, tenant_id, tenant_name\n"
        "FROM teams_tenants\n"
        "WHERE tenant_name ILIKE '%Acme%';\n",
    )
    doc.add_paragraph("For Slack workspaces, use the slack_workspaces table (or equivalent) and read organization_id.")

    doc.add_heading("Option B — Gateway / admin tooling", level=2)
    doc.add_paragraph(
        "Use your internal admin surface or API that returns the current user's organization.id "
        "when logged in as a member of that customer org."
    )

    doc.add_heading("Option C — Desktop logs", level=2)
    doc.add_paragraph(
        "During Teams connect, the communication service stores organization_id on the tenant record. "
        "Correlate the customer email with the organizations table if needed."
    )

    doc.add_heading("4. Roll out Teams Chat SDK to one organization", level=1)
    doc.add_paragraph("PostHog project: Collabute-Desktop (ID 305636)")
    add_bullet(doc, "Flag key: teams-chat-sdk")
    add_bullet(doc, "Flag URL: https://us.posthog.com/project/305636/feature_flags/715320")

    doc.add_heading("Step-by-step in PostHog", level=2)
    add_numbered(doc, "Open Feature flags → teams-chat-sdk → Edit.")
    add_numbered(doc, "Under Release conditions, click Add condition (add it above the default 0% rule).")
    add_numbered(doc, "Set Match by to Organization (not User).")
    add_numbered(
        doc,
        "Add a group filter targeting the specific organization. Use one of:",
    )
    add_bullet(doc, "Group key equals <organization-uuid> (if shown in your PostHog UI)", level=1)
    add_bullet(
        doc,
        "An organization property you already send to PostHog (for example name or slug) equals the customer value",
        level=1,
    )
    add_bullet(
        doc,
        "If no group properties exist yet, create a temporary 100% organization rollout for a single-org pilot, "
        "or identify the group in PostHog first (see Section 6).",
        level=1,
    )
    add_numbered(doc, "Set Rollout to 100% for that condition.")
    add_numbered(doc, "Keep the fallback condition at 0% rollout so all other organizations stay off.")
    add_numbered(doc, "Save the flag.")
    add_note(
        doc,
        "PostHog evaluates conditions top to bottom. Put the most specific organization rule first.",
    )

    doc.add_heading("5. Roll out Slack Chat SDK (optional)", level=1)
    doc.add_paragraph("Repeat the same steps for slack-chat-sdk:")
    add_bullet(doc, "Flag key: slack-chat-sdk")
    add_bullet(doc, "Flag URL: https://us.posthog.com/project/305636/feature_flags/715321")
    doc.add_paragraph(
        "Slack and Teams flags are independent. You can enable one integration's agent for an org without the other."
    )

    doc.add_heading("6. (Optional) Identify the organization group in PostHog", level=1)
    doc.add_paragraph(
        "If you want richer targeting in the PostHog UI (name, plan, slug), identify the group once from a backend script or admin action:"
    )
    add_code(
        doc,
        "posthog.groupIdentify({\n"
        "  groupType: 'organization',\n"
        "  groupKey: '<organization-uuid>',\n"
        "  properties: {\n"
        "    name: 'Acme Inc',\n"
        "    slug: 'acme',\n"
        "  },\n"
        "});\n",
    )
    doc.add_paragraph(
        "After that, you can target Release conditions with Organization property filters such as name equals Acme Inc."
    )

    doc.add_heading("7. Verify the rollout", level=1)
    doc.add_heading("Teams", level=2)
    for item in [
        "Wait up to 60 seconds after saving the flag (service cache TTL).",
        "In the customer's Teams tenant, @mention the Collabute bot in a channel or send a DM.",
        "Confirm the bot responds with agent streaming (not silence).",
        "Try a /collabute command and an Adaptive Card action from a suggestion.",
        "Confirm channel monitoring still works (suggestions should still appear in Collabute inbox).",
    ]:
        add_bullet(doc, item)

    doc.add_heading("Slack", level=2)
    for item in [
        "@mention the Collabute bot in a connected workspace.",
        "Confirm interactive buttons and slash commands route through the Chat SDK path.",
    ]:
        add_bullet(doc, item)

    doc.add_heading("PostHog", level=2)
    for item in [
        "Open the flag → Usage / Activity and confirm evaluations appear after test traffic.",
        "Check that last_called_at updates on the flag definition.",
    ]:
        add_bullet(doc, item)

    doc.add_heading("8. Roll back", level=1)
    doc.add_heading("Gradual (recommended)", level=2)
    for item in [
        "Remove or disable the organization-specific release condition in PostHog.",
        "Or set that condition's rollout to 0%.",
        "Wait up to 60 seconds, then re-test.",
    ]:
        add_bullet(doc, item)

    doc.add_heading("Emergency kill switch", level=2)
    doc.add_paragraph(
        "In AWS SSM Parameter Store, under /collabute/<prod|dev>/communication/, set the following, "
        "then redeploy collabute-communication-service:"
    )
    add_code(doc, "TEAMS_CHAT_SDK_FORCE_DISABLED=true")
    add_code(doc, "SLACK_CHAT_SDK_FORCE_DISABLED=true")
    doc.add_paragraph(
        "Once the redeploy finishes, this disables the agent path for all organizations, regardless of PostHog. "
        "Core monitoring, share, and suggestions keep working."
    )

    doc.add_heading("9. Troubleshooting", level=1)
    troubles = [
        (
            "Bot does not respond to @mentions",
            "Confirm teams-chat-sdk is enabled for the org in PostHog; confirm TEAMS_CHAT_SDK_FORCE_DISABLED is false; "
            "confirm POSTHOG_PROJECT_API_KEY is set in communication-service; verify the org connected Teams (teams_tenants row exists).",
        ),
        (
            "Flag change has no effect",
            "Wait 60s for cache expiry, or redeploy communication-service to clear in-memory cache.",
        ),
        (
            "Cannot find organization in PostHog UI",
            "Use the organization UUID from teams_tenants; optionally run groupIdentify (Section 6).",
        ),
        (
            "Core Teams works but agent does not",
            "Expected when flag is off. This is the Chat SDK gate working as designed.",
        ),
    ]
    for title, body in troubles:
        p = doc.add_paragraph()
        p.add_run(f"{title}. ").bold = True
        p.add_run(body)

    doc.add_heading("10. Reference", level=1)
    refs = [
        ("PostHog flag keys in code", "collabute-communication-service/src/analytics/posthog-feature-flag-keys.ts"),
        ("Flag evaluation service", "collabute-communication-service/src/ai/posthog-feature-flag.service.ts"),
        ("Teams gate", "collabute-communication-service/src/teams/chat-sdk/teams-chat-sdk-feature-flag.service.ts"),
        ("Slack gate", "collabute-communication-service/src/slack/chat-sdk/slack-chat-sdk-feature-flag.service.ts"),
        ("Create flags script", "pnpm run posthog:chat-sdk-flags (from collabute-communication-service)"),
        ("PostHog group targeting docs", "https://posthog.com/docs/feature-flags/user-and-group-targeting"),
    ]
    for label, value in refs:
        p = doc.add_paragraph(style="List Bullet")
        p.add_run(f"{label}: ").bold = True
        p.add_run(value)

    return doc


def main() -> None:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    doc = build()
    doc.save(OUTPUT)
    print(f"Wrote {OUTPUT}")


if __name__ == "__main__":
    main()
