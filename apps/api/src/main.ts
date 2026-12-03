import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { APP_CONFIG, AppConfig } from './common/config';
import { getRequestId, GlobalExceptionFilter } from './common/envelope';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    logger: ['log', 'warn', 'error'],
  });

  const config = app.get<AppConfig>(APP_CONFIG);

  app.enableCors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'X-Instance-Id', 'X-Audio-Sha256', 'X-Audio-Source-Node'],
  });

  // Correlation & instance headers on every HTTP response
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = getRequestId(req);
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Instance-Id', config.instanceId);
    next();
  });

  app.useGlobalFilters(new GlobalExceptionFilter(config.instanceId));
  app.enableShutdownHooks();

  await app.listen(config.port, '0.0.0.0');
  // eslint-disable-next-line no-console
  console.log(
    `[api] Listening on 0.0.0.0:${config.port} (instance_id=${config.instanceId}, env=${config.nodeEnv})`,
  );
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[api] Fatal startup error:', err);
  process.exit(1);
});
