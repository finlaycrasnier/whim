// Config for the Workers runtime tests (npm run test:runtime). The tests run inside workerd, the runtime that
// Cloudflare runs, with a real local D1 database and real key-value stores. Each test file starts from the
// migrations in migrations/, applied by runtime/apply-migrations.js. The bindings are set here, not read from
// wrangler.jsonc, so the tests never touch the live ids, the remote AI binding or the secrets in .dev.vars.
// The node --test suite in test/ stays as it is. The files here end in .spec.js, so node --test skips them.
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrations = await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url)));
      return {
        main: './src/index.js',
        miniflare: {
          // The same date and flag as wrangler.jsonc.
          compatibilityDate: '2026-11-01',
          compatibilityFlags: ['global_fetch_strictly_public'],
          d1Databases: { DB: 'whim-runtime-test' },
          kvNamespaces: ['LOG', 'OAUTH_KV', 'CARDS'],
          // Made-up values. They only make the sign-in layer count as set up, so the Worker answers as it does live.
          bindings: {
            TEST_MIGRATIONS: migrations,
            GOOGLE_CLIENT_ID: 'runtime-test-client-id',
            GOOGLE_CLIENT_SECRET: 'runtime-test-client-secret',
            COOKIE_ENCRYPTION_KEY: 'runtime-test-cookie-key-runtime-test-cookie-key',
          },
        },
      };
    }),
  ],
  test: {
    include: ['runtime/**/*.spec.js'],
    setupFiles: ['./runtime/apply-migrations.js'],
  },
});
