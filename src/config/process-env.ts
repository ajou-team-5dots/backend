import { type Env, validateEnv } from './env.schema.js';

/**
 * The validated env for scripts run outside Nest (`pnpm snapshot:dump`). The app itself reads
 * env through ConfigModule; process.env is read only in src/config/.
 */
export const readProcessEnv = (): Env => validateEnv({ ...process.env });
