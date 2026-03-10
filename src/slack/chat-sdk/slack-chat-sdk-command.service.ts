import { Injectable, Logger } from '@nestjs/common';
import type { SlashCommandEvent } from 'chat';
import { SlackApiService } from '../slack-api.service';
import { SlackCommandsService } from '../slack-commands.service';
import {
  SlackCommandPayloadSchema,
  type SlackCommandPayload,
} from '../types/commands.types';
import type { SlackWorkspaceRef } from './slack-chat-sdk.types';

@Injectable()
export class SlackChatSdkCommandService {
  private readonly logger = new Logger(SlackChatSdkCommandService.name);

  constructor(
    private readonly commandsService: SlackCommandsService,
    private readonly slackApi: SlackApiService,
  ) {}

  async handleSlashCommand(
    workspace: SlackWorkspaceRef,
    event: SlashCommandEvent,
  ): Promise<void> {
    const payload = this.buildPayload(workspace.teamId, event);
    if (!payload) {
      return;
    }

    const response = await this.commandsService.handleCommand(payload);
    const text = response.text?.trim() || ' ';
    const blocks = response.blocks as Record<string, unknown>[] | undefined;

    if (response.response_type === 'in_channel') {
      await this.slackApi.sendMessage(
        workspace.organizationId,
        payload.channel_id,
        text,
        { blocks },
      );
      return;
    }

    await this.slackApi.sendEphemeralMessage(
      workspace.organizationId,
      payload.channel_id,
      payload.user_id,
      text,
      { blocks },
    );
  }

  private buildPayload(
    teamId: string,
    event: SlashCommandEvent,
  ): SlackCommandPayload | null {
    const raw =
      event.raw && typeof event.raw === 'object'
        ? (event.raw as Record<string, string>)
        : null;

    const channelId =
      raw?.channel_id ??
      event.channel.id.replace(/^slack:/, '').replace(/:.+$/, '');

    const parsed = SlackCommandPayloadSchema.safeParse({
      api_app_id: raw?.api_app_id ?? 'chat-sdk',
      channel_id: channelId,
      channel_name: raw?.channel_name ?? 'directmessage',
      command: event.command,
      response_url: raw?.response_url ?? '',
      team_domain: raw?.team_domain ?? 'slack',
      team_id: raw?.team_id ?? teamId,
      text: event.text,
      token: raw?.token ?? 'chat-sdk',
      trigger_id: raw?.trigger_id ?? event.triggerId ?? 'chat-sdk',
      user_id: raw?.user_id ?? event.user.userId,
      user_name: raw?.user_name ?? event.user.userName,
    });

    if (!parsed.success) {
      this.logger.warn('Failed to build slash command payload', parsed.error);
      return null;
    }

    return parsed.data;
  }
}
