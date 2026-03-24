import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule, {
    // Enable raw body for Slack signature verification
    rawBody: true,
  });

  // Log all incoming requests
  app.use((req: Request, res: Response, next: () => void) => {
    logger.log(`[HTTP] ${req.method} ${req.url}`);
    next();
  });

  // Global exception filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // CORS for API Gateway
  app.enableCors({
    origin: process.env.CORS_ORIGINS?.split(',') ?? ['http://localhost:3000'],
    credentials: true,
  });

  const port = process.env.PORT ?? 3003;
  await app.listen(port, '0.0.0.0');

  logger.log(`Communication Service running on port ${port}`);
}

bootstrap();
