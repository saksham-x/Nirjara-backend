import type mongoose from 'mongoose';

import type { Logger } from 'pino';

/** What a seeder is handed when it runs. */
export interface SeedContext {
  /** The live mongoose connection. Use `connection.db` for raw collection access. */
  connection: mongoose.Connection;
  /** A child logger namespaced to the seeder. Seeders must not use `console`. */
  log: Logger;
  /** True when the database was dropped immediately before this run (`--fresh`). */
  fresh: boolean;
}

/**
 * What a seeder reports back.
 *
 * Split three ways rather than returning a single count because the split is
 * how you tell an idempotent re-run from a broken one: a second `npm run seed`
 * against an unchanged database should print zero created and zero updated. If
 * it does not, that seeder is not idempotent and will be quietly duplicating
 * rows in staging.
 */
export interface SeedResult {
  created?: number;
  updated?: number;
  skipped?: number;
}

export interface Seeder {
  /** Stable identifier, also the `--only` filter value. Must be unique. */
  name: string;
  /** One line explaining what it inserts. Shown by `--list`. */
  description: string;
  /**
   * Sort key; lower runs first. Seeders that depend on another's output must
   * order after it — branches before staff, staff before appointments.
   * Ties run in registration order.
   */
  order?: number;
  /**
   * Inserts or updates the data.
   *
   * **Must be idempotent.** Running it twice against the same database must
   * leave the same result as running it once, so use upserts keyed on a natural
   * key (a branch code, a role name), never bare `insertOne`.
   */
  run: (context: SeedContext) => Promise<SeedResult>;
}

const seeders = new Map<string, Seeder>();

/**
 * Registers a seeder.
 *
 * A registry rather than a hardcoded list so that each feature module owns its
 * own seed data and adds it by importing one function — the alternative is a
 * central file that has to be edited by every module, which is exactly the
 * merge conflict nobody wants.
 */
export function registerSeeder(seeder: Seeder): void {
  if (seeders.has(seeder.name)) {
    throw new Error(
      `Seeder "${seeder.name}" is already registered. Seeder names must be unique — ` +
        'they are what --only matches on.',
    );
  }
  seeders.set(seeder.name, seeder);
}

/** Every registered seeder, in the order they should run. */
export function getSeeders(): Seeder[] {
  /* Stable sort: Array.prototype.sort is required to be stable, so seeders
     sharing an `order` keep their registration order. */
  return [...seeders.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Test seam. Not used by the CLI. */
export function clearSeeders(): void {
  seeders.clear();
}
