import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

const SLACK_SIGNATURE_VERSION = 'v0';
const MAX_TIMESTAMP_AGE_SECONDS = 300;

@Injectable()
export class SlackSignatureVerifierService {
  private readonly logger = new Logger(SlackSignatureVerifierService.name);

  constructor(private readonly configService: ConfigService) {}

  getSigningSecret(): string | undefined {
    return this.configService.get<string>('SLACK_SIGNING_SECRET');
  }

  getRequestBodyString(request: Request): string {
    const rawBody = (request as Request & { rawBody?: Buffer }).rawBody;
    if (rawBody) {
      return rawBody.toString('utf8');
    }

    if (typeof request.body === 'string') {
      return request.body;
    }

    if (Buffer.isBuffer(request.body)) {
      return request.body.toString('utf8');
    }

    return JSON.stringify(request.body ?? {});
  }

  assertValidRequest(request: Request): void {
    const signingSecret = this.getSigningSecret();
    if (!signingSecret) {
      this.logger.warn(
        'SLACK_SIGNING_SECRET not configured, rejecting request',
      );
      throw new UnauthorizedException('Slack integration not configured');
    }

    const signature = request.headers['x-slack-signature'] as
      | string
      | undefined;
    const timestamp = request.headers['x-slack-request-timestamp'] as
      | string
      | undefined;

    if (!signature || !timestamp) {
      this.logger.warn('Missing Slack signature headers');
      throw new UnauthorizedException('Missing Slack signature');
    }

    const timestampSeconds = parseInt(timestamp, 10);
    const currentTime = Math.floor(Date.now() / 1000);

    if (Math.abs(currentTime - timestampSeconds) > MAX_TIMESTAMP_AGE_SECONDS) {
      this.logger.warn(
        'Slack request timestamp too old, possible replay attack',
      );
      throw new UnauthorizedException('Request timestamp expired');
    }

    const bodyString = this.getRequestBodyString(request);
    const signatureBaseString = `${SLACK_SIGNATURE_VERSION}:${timestamp}:${bodyString}`;
    const expectedSignature = `${SLACK_SIGNATURE_VERSION}=${createHmac(
      'sha256',
      signingSecret,
    )
      .update(signatureBaseString)
      .digest('hex')}`;

    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);

    if (
      signatureBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
      this.logger.warn('Invalid Slack signature');
      throw new UnauthorizedException('Invalid signature');
    }
  }
}
