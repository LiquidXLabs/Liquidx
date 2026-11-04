import 'reflect-metadata';

import { existsSync } from 'node:fs';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap(): Promise<void> {
  const envFile = process.env.ENV_FILE ?? '.env';
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  const { corsOrigins } = loadConfig();
  if (corsOrigins.length > 0) app.enableCors({ origin: corsOrigins, methods: ['GET', 'POST'] });
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  Logger.log(`orchestrator listening on :${port}`, 'Bootstrap');
}

void bootstrap();
