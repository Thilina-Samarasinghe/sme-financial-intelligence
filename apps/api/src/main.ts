import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadEnv } from './config/env';

async function bootstrap(): Promise<void> {
  // Same apps/api/.env file the Prisma CLI reads. Real env vars take precedence.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env = loadEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app, env);

  await app.listen(env.API_PORT);
  Logger.log(
    `API listening on http://localhost:${env.API_PORT}${(env.DOCS_ENABLED ?? env.NODE_ENV !== 'production') ? ' (docs at /docs)' : ''}`,
    'Bootstrap',
  );
}

void bootstrap();
