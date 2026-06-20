import {
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Public } from '../common';
import { getRawRequestBody, toFetchRequest } from '../slack/chat-sdk/slack-chat-sdk-request';
import { TeamsChatSdkFeatureFlagService } from './chat-sdk/teams-chat-sdk-feature-flag.service';
import { TeamsChatSdkRuntimeService } from './chat-sdk/teams-chat-sdk-runtime.service';
import { TeamsEventsService } from './teams-events.service';
import type { BotActivity } from './teams.types';

const BOT_CONNECTOR_JWKS_URL = 'https://login.botframework.com/v1/.well-known/keys';
const BOT_CONNECTOR_ISSUER = 'https://api.botframework.com';

/**
 * Bot Framework messaging endpoint for the Collabute Teams app.
 * Configured as the Azure Bot "Messaging endpoint":
 *   https://<gateway>/api/teams/webhook
 */
@Controller('teams')
export class TeamsWebhookController {
  private readonly logger = new Logger(TeamsWebhookController.name);
  private readonly jwks = createRemoteJWKSet(new URL(BOT_CONNECTOR_JWKS_URL));
  private readonly appId: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly eventsService: TeamsEventsService,
    private readonly featureFlags: TeamsChatSdkFeatureFlagService,
    private readonly chatSdkRuntime: TeamsChatSdkRuntimeService,
  ) {
    this.appId = this.configService.get<string>('TEAMS_APP_ID') ?? '';
  }

  @Public()
  @Post('webhook')
  @HttpCode(200)
  async handleWebhook(
    @Headers('authorization') authorization: string | undefined,
    @Req() request: ExpressRequest,
    @Res() response: ExpressResponse,
  ): Promise<void> {
    await this.verifyBotFrameworkToken(authorization);

    const activity = this.parseActivity(request);
    const tenantId = activity?.channelData?.tenant?.id ?? activity?.conversation?.tenantId;

    // Channel-message monitoring and channel sync always run, regardless of
    // whether the Chat SDK also handles the activity as an agent conversation.
    if (activity) {
      void this.eventsService.handleActivity(activity).catch((error) => {
        this.logger.error('Teams activity processing failed', error);
      });
    }

    // Agent-style activities (personal/group chat messages, mentions, card
    // actions) go through the Chat SDK runtime when enabled for the tenant.
    if (
      tenantId &&
      this.chatSdkRuntime.isConfigured() &&
      (await this.featureFlags.isEnabledForTenant(tenantId))
    ) {
      try {
        const sdkResponse = await this.chatSdkRuntime.handleWebhook(toFetchRequest(request));
        if (sdkResponse) {
          response.status(sdkResponse.status);
          sdkResponse.headers.forEach((value, key) => response.setHeader(key, value));
          response.send(await sdkResponse.text());
          return;
        }
      } catch (error) {
        this.logger.error('Teams Chat SDK webhook handling failed', error);
      }
    }

    response.status(200).json({});
  }

  private parseActivity(request: ExpressRequest): BotActivity | null {
    try {
      const raw = getRawRequestBody(request).toString('utf8');
      return raw ? (JSON.parse(raw) as BotActivity) : null;
    } catch {
      return null;
    }
  }

  private async verifyBotFrameworkToken(authorization: string | undefined): Promise<void> {
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing Bot Framework token');
    }

    const token = authorization.slice('Bearer '.length);
    try {
      await jwtVerify(token, this.jwks, {
        issuer: BOT_CONNECTOR_ISSUER,
        audience: this.appId,
      });
    } catch (error) {
      this.logger.warn(
        `Bot Framework token verification failed: ${error instanceof Error ? error.message : error}`,
      );
      throw new UnauthorizedException('Invalid Bot Framework token');
    }
  }
}
