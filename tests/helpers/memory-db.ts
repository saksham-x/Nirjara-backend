import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * An in-memory MongoDB for the data-layer tests.
 *
 * ## Why a replica set and not a standalone server
 *
 * Two reasons, and the second one matters more than the first.
 *
 * 1. Transactions only exist on a replica set. `BaseRepository` promises that
 *    every write method takes a session, and a promise that is never exercised
 *    is a promise nobody should rely on in B6's bill finalisation.
 *
 * 2. It is what production is. Atlas is a replica set and the development setup
 *    is a single-node one, so testing against a standalone would mean the test
 *    environment is the only place in the project where the topology differs —
 *    which is exactly where an assumption goes unnoticed.
 *
 * A one-member set costs a couple of seconds to start, once per test file.
 * `vitest.config.ts` already allows for that in its timeouts.
 *
 * Nothing here touches Atlas. The server is downloaded on first use, started on
 * a random port, and thrown away.
 */
let replSet: MongoMemoryReplSet | undefined;

/** Starts the server and connects mongoose to it. Call from `beforeAll`. */
export async function startMemoryDatabase(): Promise<void> {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });

  await mongoose.connect(replSet.getUri(), {
    /* The real connection options live in `config/database.ts` and are aimed at
       a network. The only one that matters here is autoIndex, so that the
       partial index the soft-delete plugin declares is actually built and any
       problem with its definition surfaces in a test rather than in a deploy. */
    autoIndex: true,
  });
}

/** Disconnects and shuts the server down. Call from `afterAll`. */
export async function stopMemoryDatabase(): Promise<void> {
  await mongoose.disconnect();
  await replSet?.stop();
  replSet = undefined;
}

/**
 * Empties every collection between tests.
 *
 * Collections are emptied rather than dropped: dropping would take the indexes
 * with it, and rebuilding them per test is both slow and a different shape of
 * database than the one under test.
 */
export async function clearCollections(): Promise<void> {
  const db = mongoose.connection.db;

  if (db === undefined) {
    return;
  }

  const collections = await db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}
