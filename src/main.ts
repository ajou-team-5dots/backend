import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module.js';
import { APP_OPTIONS, configureApp } from './app.setup.js';
import type { Env } from './config/env.schema.js';

async function bootstrap(): Promise<void> {
  const app = configureApp(
    await NestFactory.create<NestExpressApplication>(AppModule, APP_OPTIONS),
  );
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  await app.listen(config.get('PORT', { infer: true }));
}

// No top-level await: Vercel's launcher loads this file with require(), which refuses an ESM graph
// with top-level await (ERR_REQUIRE_ASYNC_MODULE). A failed start is thrown again outside the
// promise, so it still ends the process as an uncaught exception, as before.
bootstrap().catch((error: unknown) => {
  queueMicrotask(() => {
    throw error;
  });
});
