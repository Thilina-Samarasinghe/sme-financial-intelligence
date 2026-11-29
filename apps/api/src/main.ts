import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { loadEnv } from './config/env';

async function bootstrap(): Promise<void> {
  // Same apps/api/.env file the Prisma CLI reads. Real env vars take precedence.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env = loadEnv();
  const app = await NestFactory.create(AppModule);

  app.use(helmet());
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true });
  app.setGlobalPrefix('api/v1', { exclude: ['health/live', 'health/ready'] });
  app.enableShutdownHooks();

  const swagger = new DocumentBuilder()
    .setTitle('FinSight SME API')
    .setDescription('Core financial API: ledger, invoicing, payments and reporting')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));

  await app.listen(env.API_PORT);
  Logger.log(`API listening on http://localhost:${env.API_PORT} (docs at /docs)`, 'Bootstrap');
}

void bootstrap();
