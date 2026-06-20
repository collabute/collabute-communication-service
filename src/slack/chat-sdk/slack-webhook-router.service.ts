import { Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SlackSignatureVerifierService } from '../../common';
import {
  CHAT_SDK_SUPPORTED_EVENT_TYPES,
  CHAT_SDK_SUPPORTED_INTERACTIVE_TYPES,
  type SlackWebhookRequestSummary,
} from './slack-chat-sdk.types';
import { parseSlackWebhookRequest, toFetchRequest } from './slack-chat-sdk-request';
import { SlackChatSdkFeatureFlagService } from './slack-chat-sdk-feature-flag.service';
import { SlackChatSdkRuntimeService } from './slack-chat-sdk-runtime.service';
import { SlackLegacyWebhookService } from './slack-legacy-webhook.service';
import { SlackPrincipalResolverService } from './slack-principal-resolver.service';

@Injectable()
export class SlackWebhookRouterService {
  private readonly logger = new Logger(SlackWebhookRouterService.name);

  constructor(
    private readonly featureFlags: SlackChatSdkFeatureFlagService,
    private readonly legacyWebhook: SlackLegacyWebhookService,
    private readonly principalResolver: SlackPrincipalResolverService,
    private readonly runtimeService: SlackChatSdkRuntimeService,
    private readonly signatureVerifier: SlackSignatureVerifierService,
  ) {}

  async handle(request: Request, response: Response): Promise<void> {
    const summary = parseSlackWebhookRequest(request);

    if (summary.kind === 'url_verification') {
      this.signatureVerifier.assertValidRequest(request);
      response.status(200).json({ challenge: summary.challenge });
      return;
    }

    // Verify the Slack signature before dispatching anywhere (SDK runtime or
    // legacy). Forged/unsigned requests must never reach a handler.
    this.signatureVerifier.assertValidRequest(request);

    let shouldUseChatSdk = false;
    try {
      shouldUseChatSdk = await this.shouldUseChatSdk(summary);
    } catch (error) {
      this.logger.error(
        'Failed to evaluate Slack Chat SDK routing; falling back to legacy webhook handling',
        error,
      );
    }

    if (shouldUseChatSdk) {
      const teamId = summary.teamId;
      if (teamId) {
        try {
          const runtimeResponse = await this.runtimeService.handleWebhook(
            teamId,
            toFetchRequest(request),
          );
          if (runtimeResponse) {
            await this.writeFetchResponse(response, runtimeResponse);
            return;
          }
        } catch (error) {
          this.logger.error(
            `Slack Chat SDK runtime failed for team ${teamId}; falling back to legacy webhook handling`,
            error,
          );
        }
      }
    }

    const legacyResponse = await this.legacyWebhook.handle(summary);
    response.status(legacyResponse.status);

    if (legacyResponse.headers) {
      for (const [key, value] of Object.entries(legacyResponse.headers)) {
        response.setHeader(key, value);
      }
    }

    if (typeof legacyResponse.body === 'string') {
      response.send(legacyResponse.body);
      return;
    }

    response.json(legacyResponse.body);
  }

  private async shouldUseChatSdk(summary: SlackWebhookRequestSummary): Promise<boolean> {
    if (!summary.teamId) {
      return false;
    }

    const workspace = await this.principalResolver.getWorkspace(summary.teamId);
    const enabled = await this.featureFlags.isEnabledFor({
      organizationId: workspace?.organizationId,
      teamId: summary.teamId,
    });
    if (!enabled) {
      return false;
    }

    switch (summary.kind) {
      case 'event_callback':
        return Boolean(summary.eventType && CHAT_SDK_SUPPORTED_EVENT_TYPES.has(summary.eventType));

      case 'interactive': {
        const interactiveType =
          summary.payload && typeof summary.payload.type === 'string'
            ? summary.payload.type
            : undefined;
        return Boolean(
          interactiveType && CHAT_SDK_SUPPORTED_INTERACTIVE_TYPES.has(interactiveType),
        );
      }

      case 'slash_command':
        return true;

      default:
        return false;
    }
  }

  private async writeFetchResponse(
    response: Response,
    runtimeResponse: globalThis.Response,
  ): Promise<void> {
    response.status(runtimeResponse.status);
    runtimeResponse.headers.forEach((value: string, key: string) => {
      response.setHeader(key, value);
    });

    const body = Buffer.from(await runtimeResponse.arrayBuffer());
    response.send(body);
  }
}
