import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

const SLACK_SIGNATURE_VERSION = 'v0';
const MAX_TIMESTAMP_AGE_SECONDS = 300; // 5 minutes

@Injectable()
export class SlackSignatureGuard implements CanActivate {
  private readonly logger = new Logger(SlackSignatureGuard.name);
  private readonly signingSecret: string | undefined;

  constructor(private readonly configService: ConfigService) {
    this.signingSecret = this.configService.get<string>('SLACK_SIGNING_SECRET');
  }

  canActivate(context: ExecutionContext): boolean {
    this.logger.log('SlackSignatureGuard.canActivate() called');

    if (!this.signingSecret) {
      this.logger.warn('SLACK_SIGNING_SECRET not configured, rejecting request');
      throw new UnauthorizedException('Slack integration not configured');
    }

    const request = context.switchToHttp().getRequest<Request>();
    const signature = request.headers['x-slack-signature'] as string | undefined;
    const timestamp = request.headers['x-slack-request-timestamp'] as string | undefined;

    if (!signature || !timestamp) {
      this.logger.warn('Missing Slack signature headers');
      throw new UnauthorizedException('Missing Slack signature');
    }

    // Prevent replay attacks - reject requests older than 5 minutes
    const timestampSeconds = parseInt(timestamp, 10);
    const currentTime = Math.floor(Date.now() / 1000);

    if (Math.abs(currentTime - timestampSeconds) > MAX_TIMESTAMP_AGE_SECONDS) {
      this.logger.warn('Slack request timestamp too old, possible replay attack');
      throw new UnauthorizedException('Request timestamp expired');
    }

    // Get raw body - NestJS stores it if rawBody option is enabled
    const rawBody = (request as Request & { rawBody?: Buffer }).rawBody;

    this.logger.debug(`Raw body available: ${!!rawBody}, type: ${typeof rawBody}`);
    this.logger.debug(`Request body type: ${typeof request.body}`);
    this.logger.debug(`Headers: ${JSON.stringify({
      'content-type': request.headers['content-type'],
      'x-slack-signature': signature?.substring(0, 20) + '...',
      'x-slack-request-timestamp': timestamp,
    })}`);

    if (!rawBody) {
      this.logger.error('Raw body not available - ensure rawBody: true in NestFactory');
      throw new UnauthorizedException('Unable to verify signature');
    }

    // Compute expected signature: v0=HMAC_SHA256(signing_secret, "v0:timestamp:body")
    const signatureBaseString = `${SLACK_SIGNATURE_VERSION}:${timestamp}:${rawBody.toString()}`;
    const expectedSignature = `${SLACK_SIGNATURE_VERSION}=${createHmac('sha256', this.signingSecret)
      .update(signatureBaseString)
      .digest('hex')}`;

    // Use timing-safe comparison to prevent timing attacks
    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);

    if (
      signatureBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
      this.logger.warn('Invalid Slack signature');
      throw new UnauthorizedException('Invalid signature');
    }

    this.logger.debug('Slack signature verified successfully');
    return true;
  }
}
