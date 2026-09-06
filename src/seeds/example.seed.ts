import { registerSeeder, type SeedContext, type SeedResult } from '@/seeds/registry.js';

/**
 * A working example, and the pattern every real seeder should copy.
 *
 * There are no domain models yet, so this writes through the raw driver rather
 * than a Mongoose model. From B0.3 onward a seeder should use its module's
 * model instead, which gets schema validation and defaults for free — the
 * shape of the file stays the same.
 *
 * It exists mainly to prove the plumbing end to end: `npm run seed` connects,
 * discovers this, runs it, reports what it did, and disconnects; running it
 * again reports zero changes.
 */
const COLLECTION = 'app_settings';

/** Natural key. What makes the upsert below idempotent. */
const SETTINGS_KEY = 'business-profile';

async function run({ connection, log }: SeedContext): Promise<SeedResult> {
  const db = connection.db;

  if (db === undefined) {
    throw new Error('Seeder ran without an open database connection');
  }

  const collection = db.collection(COLLECTION);

  /**
   * The idempotency pattern, and the reason for the `$set`/`$setOnInsert` split.
   *
   * `$set` holds the values this seeder owns and should keep correcting on
   * every run — fix a typo here, re-run, and the fix lands. `$setOnInsert`
   * holds values that belong to whoever ran first: a creation timestamp, and
   * anything an administrator may have since edited in the UI. Putting an
   * edited field under `$set` would silently revert their change on the next
   * deploy that runs seeds.
   */
  const result = await collection.updateOne(
    { key: SETTINGS_KEY },
    {
      $set: {
        key: SETTINGS_KEY,
        businessName: 'Nirjara',
        timezone: 'Asia/Kathmandu',
        currency: 'NPR',
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true },
  );

  if (result.upsertedCount > 0) {
    log.info({ key: SETTINGS_KEY }, 'Created business profile settings');
    return { created: 1 };
  }

  /* modifiedCount is 0 when the document already held these exact values, which
     is the normal outcome of a re-run and is reported as "skipped" rather than
     "updated" so an unchanged run prints all zeros. */
  return result.modifiedCount > 0 ? { updated: 1 } : { skipped: 1 };
}

registerSeeder({
  name: 'app-settings',
  description: 'Business profile defaults (name, timezone, currency)',
  /* Negative so that this, and anything else foundational, runs before the
     domain seeders that will be registered with the default order of 0. */
  order: -100,
  run,
});
