import {
  Injectable,
  CanActivate,
  ExecutionContext,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import { SlackSignatureVerifierService } from '../services/slack-signature-verifier.service';

@Injectable()
export class SlackSignatureGuard implements CanActivate {
  private readonly logger = new Logger(SlackSignatureGuard.name);

  constructor(private readonly verifier: SlackSignatureVerifierService) {}

  canActivate(context: ExecutionContext): boolean {
    this.logger.log('SlackSignatureGuard.canActivate() called');

    const request = context.switchToHttp().getRequest<Request>();
    this.verifier.assertValidRequest(request);
    this.logger.debug('Slack signature verified successfully');
    return true;
  }
}
