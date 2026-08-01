import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common';
import { safeRequestPath } from './common/utils/safe-request-path';
import helmet from 'helmet';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule, {
    // Enable raw body for Slack signature verification
    rawBody: true,
  });

  app.use(helmet());

  // Log all incoming requests
  app.use((req: Request, res: Response, next: () => void) => {
    logger.log(`[HTTP] ${req.method} ${safeRequestPath(req.url)}`);
    next();
  });

  // Global exception filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // CORS for API Gateway
  const corsOrigins = process.env.CORS_ORIGINS?.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (process.env.NODE_ENV === 'production' && !corsOrigins?.length) {
    throw new Error('CORS_ORIGINS is required in production');
  }
  app.enableCors({
    origin: corsOrigins ?? ['http://localhost:3000'],
    credentials: true,
  });

  const port = process.env.PORT ?? 3003;
  await app.listen(port, '0.0.0.0');

  logger.log(`Communication Service running on port ${port}`);
}

bootstrap();
