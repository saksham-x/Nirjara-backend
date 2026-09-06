import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    /* The same `@/` alias tsconfig declares. Vite maps a `@/core/logger.js`
       specifier onto `src/core/logger.ts` on its own — it knows a `.js`
       specifier in a TypeScript file means the `.ts` source — so the imports
       here are byte-identical to the ones that ship. */
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],

    /**
     * Environment for the process under test, applied before any module loads.
     *
     * It has to be here rather than in a setup file because `src/config/index.ts`
     * validates `process.env` at import time and exits the process if it is
     * wrong — by the time a setup file could run, the import has already
     * happened.
     *
     * `TZ=UTC` is the important one. The machine this was written on is in
     * Asia/Kathmandu, where a naively implemented `startOfBusinessDay` passes
     * every test and then fails on a UTC server. Pinning the runtime to UTC
     * means the Kathmandu offset is actually exercised rather than accidentally
     * supplied by the host.
     */
    env: {
      NODE_ENV: 'test',
      TZ: 'UTC',
      LOG_LEVEL: 'silent',
      /* A URI that satisfies config validation. Nothing connects to it: the
         unit tests are pure, and the integration test only hits endpoints that
         touch no database. */
      MONGODB_URI: 'mongodb://127.0.0.1:27017/nirjara_test',
      CORS_ORIGINS: 'http://localhost:5173',
    },

    /* One process per test file. The app is full of module-level singletons —
       the logger, the rate limiter's in-memory store, the seeder registry — and
       sharing them across files would make results depend on file order. */
    isolate: true,

    /* Above vitest's 5s default. Nothing here is slow, but the first test in a
       cold run waits on transforming the whole dependency graph (mongoose and
       express are not small), and on a cold filesystem cache that alone has
       been measured past 5s on Windows. A timeout that fires on a machine's
       disk speed rather than on the code is worse than useless. */
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
