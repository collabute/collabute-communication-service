import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ImessageModule } from './imessage.module';
import { ImessageRuntimeService } from './imessage-runtime.service';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(ImessageModule);
  const runtime = app.get(ImessageRuntimeService);

  const started = await runtime.runWorker();
  if (!started) {
    await app.close();
    return;
  }

  process.once('SIGINT', () => void app.close());
  process.once('SIGTERM', () => void app.close());
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger('ImessageWorker');
  logger.error('iMessage worker crashed', error);
  process.exit(1);
});
