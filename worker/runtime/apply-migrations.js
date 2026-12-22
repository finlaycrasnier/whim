// Runs before each test file: applies every migration in migrations/ to the local D1 database. The migrations are
// the real ones, applied the way wrangler applies them.
import { env } from 'cloudflare:test';
import { applyD1Migrations } from 'cloudflare:test';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
