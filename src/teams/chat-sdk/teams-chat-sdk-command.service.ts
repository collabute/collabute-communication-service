import { Injectable } from '@nestjs/common';
import type { Thread } from 'chat';
import { TeamsApiService } from '../teams-api.service';

const HELP_TEXT = [
  '**Collabute commands**',
  '',
  '- `help` — show this help',
  '- `status` — check the Collabute connection for this tenant',
  '',
  'Anything else you type is handled by the Collabute assistant — ask about meetings, tasks, or action items in plain language.',
].join('\n');

/**
 * Text commands typed at the Collabute bot in Teams.
 * Teams has no slash commands, so commands are plain keywords. Returns true
 * when the message was consumed as a command; otherwise the caller should
 * route it to the agent.
 */
@Injectable()
export class TeamsChatSdkCommandService {
  constructor(private readonly teamsApi: TeamsApiService) {}

  async maybeHandleCommand(
    tenant: { organizationId: string },
    thread: Thread,
    text: string,
  ): Promise<boolean> {
    const normalized = text
      .trim()
      .replace(/^\/?collabute\s*/i, '')
      .trim()
      .toLowerCase();

    if (normalized === 'help' || normalized === '?') {
      await thread.post(HELP_TEXT);
      return true;
    }

    if (normalized === 'status') {
      const status = await this.teamsApi.getTenantConnectionStatus(tenant.organizationId);
      await thread.post(
        status
          ? `Connected to Collabute as **${status.tenantName ?? status.tenantId}**. Bot installed: ${status.botInstalled ? 'yes' : 'no'}.`
          : 'This tenant is not connected to Collabute. An admin can connect it from the Collabute desktop app settings.',
      );
      return true;
    }

    return false;
  }
}
