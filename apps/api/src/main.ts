import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadEnv } from './config/env';

async function bootstrap(): Promise<void> {
  // Same apps/api/.env file the Prisma CLI reads. Real env vars take precedence.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env = loadEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app, env);

  const swagger = new DocumentBuilder()
    .setTitle('FinSight SME API')
    .setDescription(
      'Core financial API: ledger, invoicing, payments and reporting.\n\n' +
        'Money amounts are decimal strings. Errors use `{ "error": { "code", "message", "details" } }`.',
    )
    .setVersion('0.2.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));

  await app.listen(env.API_PORT);
  Logger.log(`API listening on http://localhost:${env.API_PORT} (docs at /docs)`, 'Bootstrap');
}

void bootstrap();
