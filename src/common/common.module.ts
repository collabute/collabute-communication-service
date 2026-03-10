import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { InternalAuthGuard } from './guards/internal-auth.guard';
import { HttpExceptionFilter } from './filters/http-exception.filter';
import { TokenEncryptionService } from './services/token-encryption.service';
import { PinoLoggerService } from './services/pino-logger.service';
import { SlackSignatureVerifierService } from './services/slack-signature-verifier.service';

@Global()
@Module({
  providers: [
    TokenEncryptionService,
    PinoLoggerService,
    SlackSignatureVerifierService,
    {
      provide: APP_GUARD,
      useClass: InternalAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
  ],
  exports: [
    TokenEncryptionService,
    PinoLoggerService,
    SlackSignatureVerifierService,
  ],
})
export class CommonModule {}
