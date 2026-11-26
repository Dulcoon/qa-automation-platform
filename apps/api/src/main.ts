import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { ApiExceptionFilter, newRequestId } from './common/http';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const origin = process.env.APP_ORIGIN ?? 'http://localhost:3000';
  app.enableCors({
    origin: [origin, 'http://127.0.0.1:3000'],
    credentials: true,
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Workspace-Id', 'Idempotency-Key'],
  });

  app.use((req: Request & { requestId?: string }, _res: Response, next: NextFunction) => {
    req.requestId = newRequestId();
    next();
  });

  app.useGlobalFilters(new ApiExceptionFilter());

  const port = Number(process.env.API_PORT ?? 3001);
  const host = process.env.API_HOST ?? '127.0.0.1';
  await app.listen(port, host);
  console.log(`[qa-api] listening on http://${host}:${port}`);
}

void bootstrap();
