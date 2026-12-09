import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AdminModule } from './admin/admin.module.js';
import { QueryCacheModule } from './cache/query-cache.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { validateEnv } from './config/env.schema.js';
import { DailyModule } from './daily/daily.module.js';
import { DungeonsModule } from './dungeons/dungeons.module.js';
import { EncountersModule } from './encounters/encounters.module.js';
import { HealthModule } from './health/health.module.js';
import { MonstersModule } from './monsters/monsters.module.js';
import { OverviewModule } from './overview/overview.module.js';
import { SecurityModule } from './security/security.module.js';

@Module({
  imports: [
    // Reads .env (if present) and process.env, then validates once at startup.
    // A missing or malformed key stops the app before it listens.
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    SecurityModule,
    QueryCacheModule,
    DailyModule,
    HealthModule,
    EncountersModule,
    CatalogModule,
    OverviewModule,
    DungeonsModule,
    MonstersModule,
    AdminModule,
  ],
})
export class AppModule {}
