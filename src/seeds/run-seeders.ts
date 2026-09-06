import mongoose from 'mongoose';

import { config } from '@/config/index.js';
import { createLogger } from '@/core/logger.js';
import { getSeeders, type SeedResult } from '@/seeds/registry.js';

const log = createLogger('seed');

export interface SeedRunOptions {
  /** Drop the database first, then seed. Refused when NODE_ENV is production. */
  fresh?: boolean;
  /** Run only these seeders, by name. Empty or omitted runs all of them. */
  only?: readonly string[];
}

export interface SeedRunSummary {
  ran: string[];
  created: number;
  updated: number;
  skipped: number;
}

/**
 * The guard on `--fresh`.
 *
 * A thrown error rather than a prompt: this runs in CI and in deploy scripts
 * where nothing is there to answer a prompt, and a prompt that times out into
 * "yes" is worse than no prompt at all. `NODE_ENV` is the check because it is
 * the one signal that is already required to be correct for the process to
 * start — the config loader refuses to boot without it.
 */
export function assertFreshIsAllowed(): void {
  if (config.isProduction) {
    throw new Error(
      'Refusing to run --fresh with NODE_ENV=production. This drops the entire ' +
        'database. If you genuinely mean to reset a production database, do it ' +
        'deliberately with mongosh and a backup in hand, not with a seed script.',
    );
  }
}

async function dropDatabase(connection: mongoose.Connection): Promise<void> {
  assertFreshIsAllowed();

  const db = connection.db;

  if (db === undefined) {
    throw new Error('Cannot drop the database: no open connection');
  }

  /* Logged at warn, with the database name spelled out, immediately before the
     irreversible bit. If someone runs this against the wrong target, the log is
     the artefact that tells them which one. */
  log.warn({ database: db.databaseName, env: config.env }, 'Dropping database (--fresh)');

  await db.dropDatabase();

  log.info({ database: db.databaseName }, 'Database dropped');
}

/**
 * Runs the registered seeders in order.
 *
 * Assumes an open mongoose connection — the caller owns connecting and
 * disconnecting, which keeps this callable from a test or a future admin
 * endpoint and not only from the CLI.
 *
 * Seeders run sequentially, not in parallel: they are ordered because later
 * ones depend on what earlier ones wrote, and a seed run is not a hot path
 * worth the concurrency.
 */
export async function runSeeders(options: SeedRunOptions = {}): Promise<SeedRunSummary> {
  const { fresh = false, only } = options;
  const connection = mongoose.connection;

  const all = getSeeders();

  /* Everything that can be checked without touching the database is checked
     first. A typo in --only must not be discovered *after* --fresh has already
     dropped everything, which is what happens if this validation sits below
     the drop. */
  if (only !== undefined && only.length > 0) {
    const unknown = only.filter((name) => !all.some((seeder) => seeder.name === name));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown seeder(s): ${unknown.join(', ')}. Known seeders: ${all
          .map((seeder) => seeder.name)
          .join(', ')}`,
      );
    }
  }

  const selected =
    only === undefined || only.length === 0
      ? all
      : all.filter((seeder) => only.includes(seeder.name));

  if (fresh) {
    await dropDatabase(connection);
  }

  const summary: SeedRunSummary = { ran: [], created: 0, updated: 0, skipped: 0 };

  for (const seeder of selected) {
    const startedAt = Date.now();

    /* Not caught: a failing seeder should stop the run. Continuing would let a
       later seeder build on data its dependency never wrote, and the result is
       a half-seeded database that looks fine until something reads it. */
    const result: SeedResult = await seeder.run({
      connection,
      log: createLogger(`seed:${seeder.name}`),
      fresh,
    });

    const created = result.created ?? 0;
    const updated = result.updated ?? 0;
    const skipped = result.skipped ?? 0;

    summary.ran.push(seeder.name);
    summary.created += created;
    summary.updated += updated;
    summary.skipped += skipped;

    log.info(
      { seeder: seeder.name, created, updated, skipped, durationMs: Date.now() - startedAt },
      'Seeder finished',
    );
  }

  return summary;
}
