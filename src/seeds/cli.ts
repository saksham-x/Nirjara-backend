import { parseArgs } from 'node:util';

import { config } from '@/config/index.js';
import { connectDatabase, disconnectDatabase } from '@/config/database.js';
import { flushLogger, createLogger } from '@/core/logger.js';
import { getSeeders } from '@/seeds/registry.js';
import { assertFreshIsAllowed, runSeeders } from '@/seeds/run-seeders.js';

/* Importing the barrel is what registers the seeders — see the note there. */
import '@/seeds/index.js';

const log = createLogger('seed-cli');

/**
 * `npm run seed` — the CLI entry point.
 *
 * ```
 * npm run seed                      # run everything, idempotent, safe to repeat
 * npm run seed -- --list            # show what is registered, run nothing
 * npm run seed -- --only=app-settings
 * npm run seed -- --fresh           # DROP the database, then seed
 * ```
 *
 * The `--` before the flags is npm's, not ours: without it npm eats them.
 *
 * Uses `node:util`'s `parseArgs` rather than a CLI library. Four flags do not
 * justify a dependency, and this one ships with the runtime.
 */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      fresh: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      only: { type: 'string', multiple: true, default: [] },
    },
    /* Reject unknown flags. A typo'd `--frsh` that silently seeds without
       dropping is a confusing half-hour; an error is a second. */
    strict: true,
  });

  if (values.list) {
    for (const seeder of getSeeders()) {
      log.info(
        { seeder: seeder.name, order: seeder.order ?? 0 },
        `${seeder.name} — ${seeder.description}`,
      );
    }
    return;
  }

  /* The --fresh guard is checked twice, and deliberately. `dropDatabase` is
     where it is enforced, because that is the function that cannot be reached
     around; here it is checked *before connecting*, so a --fresh aimed at a
     production database fails in milliseconds without so much as opening a
     socket to it. */
  if (values.fresh) {
    assertFreshIsAllowed();
  }

  /* Connected here rather than inside runSeeders so the same function can be
     driven from a test that already has a connection open. */
  await connectDatabase();

  try {
    log.info({ env: config.env, fresh: values.fresh }, 'Seeding');

    const summary = await runSeeders({
      fresh: values.fresh,
      only: values.only,
    });

    log.info(
      {
        seeders: summary.ran.length,
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped,
      },
      'Seeding complete',
    );
  } finally {
    await disconnectDatabase();
  }
}

main()
  .then(async () => {
    await flushLogger();
    process.exit(0);
  })
  .catch(async (error: unknown) => {
    log.fatal({ err: error }, 'Seeding failed');
    await flushLogger();
    process.exit(1);
  });
