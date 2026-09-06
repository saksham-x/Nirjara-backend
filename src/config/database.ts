import mongoose from 'mongoose';

import { config } from '@/config/index.js';
import { createLogger } from '@/core/logger.js';

const log = createLogger('database');

/** Initial connection attempts before startup is abandoned. */
const MAX_CONNECT_ATTEMPTS = 5;
const BASE_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 10_000;

/**
 * Connection options chosen to be portable.
 *
 * Nothing here is Atlas-specific: the same options work against a local
 * single-node replica set and a hosted cluster, so promoting to a managed
 * deployment is a URI change and nothing else.
 */
const CONNECTION_OPTIONS: mongoose.ConnectOptions = {
  /* How long the driver hunts for a reachable node before giving up. Kept
     modest so a wrong URI fails fast at boot instead of hanging a deploy. */
  serverSelectionTimeoutMS: 10_000,
  socketTimeoutMS: 45_000,
  connectTimeoutMS: 10_000,

  maxPoolSize: 10,
  minPoolSize: 1,

  /* Index building is a schema migration in disguise. Convenient in dev,
     a source of surprise load and lock contention in production. */
  autoIndex: !config.isProduction,

  /* Fail a query outright rather than buffering it forever when the connection
     is down — a stalled request that eventually errors is far easier to debug
     than one that hangs until the client times out. */
  bufferCommands: false,
};

/**
 * Strips credentials from a connection string before it is logged.
 * Log aggregators are not a place for database passwords.
 */
function redactUri(uri: string): string {
  return uri.replace(/\/\/[^@/]*@/, '//<credentials>@');
}

/** Exponential backoff with jitter, so parallel replicas do not retry in lockstep. */
function backoffDelayMs(attempt: number): number {
  const exponential = Math.min(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
  const jitter = Math.random() * exponential * 0.2;
  return Math.round(exponential + jitter);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let listenersRegistered = false;

/**
 * Lifecycle logging.
 *
 * Registered once, on the connection rather than per attempt, so reconnections
 * that mongoose handles internally after startup are still visible.
 */
function registerConnectionListeners(): void {
  if (listenersRegistered) {
    return;
  }
  listenersRegistered = true;

  const connection = mongoose.connection;

  connection.on('connected', () => {
    log.info({ database: connection.name }, 'MongoDB connected');
  });

  connection.on('disconnected', () => {
    /* warn, not error: the driver retries on its own and this is frequently
       transient (a replica set election, a brief network blip). */
    log.warn('MongoDB disconnected');
  });

  connection.on('reconnected', () => {
    log.info('MongoDB reconnected');
  });

  connection.on('error', (error: Error) => {
    log.error({ err: error }, 'MongoDB connection error');
  });

  connection.on('close', () => {
    log.info('MongoDB connection closed');
  });
}

/**
 * Global mongoose settings.
 *
 * Applied at module load rather than inside `connectDatabase` so they are in
 * force for anything that touches mongoose without going through the server —
 * the seed CLI, a future migration script, a test that builds a query without
 * executing it.
 */

/* Reject queries against undeclared schema paths rather than silently
   dropping them — worth having in place before any model is written. */
mongoose.set('strictQuery', true);

/**
 * The last line of defence against NoSQL operator injection.
 *
 * Any object reaching a query filter with a key beginning with a dollar sign is
 * wrapped in an equality check, so a value that slipped past validation as
 * `{ $ne: null }` is compared as data instead of being executed as an operator.
 * The middleware in `middleware/sanitize.ts` strips those keys at the edge;
 * this catches whatever the edge did not see, which is the half that matters —
 * it needs nobody to remember to apply it per query.
 *
 * **The trade-off, and it is a real one:** legitimate operators written by us
 * get wrapped too. `Model.find({ visits: { $gt: 5 } })` becomes
 * `{ visits: { $eq: { $gt: 5 } } }` and silently matches nothing. Operators we
 * author must be marked as trusted:
 *
 * ```ts
 * Model.find({ visits: mongoose.trusted({ $gt: 5 }) });
 * ```
 *
 * That is the repository layer's problem from B0.3 onward, and it is the right
 * way round: forgetting `trusted()` produces an empty result set in
 * development, while the opposite default produces a data breach in production.
 */
mongoose.set('sanitizeFilter', true);

/**
 * Establishes the initial connection, retrying with exponential backoff.
 *
 * Throws if every attempt fails. The caller is expected to treat that as fatal:
 * an API that cannot reach its database has nothing useful to serve, and
 * starting anyway would turn a loud startup failure into a quiet stream of 500s.
 */
export async function connectDatabase(): Promise<void> {
  registerConnectionListeners();

  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
    try {
      log.info(
        { attempt, maxAttempts: MAX_CONNECT_ATTEMPTS, uri: redactUri(config.mongoUri) },
        'Connecting to MongoDB',
      );

      await mongoose.connect(config.mongoUri, CONNECTION_OPTIONS);
      return;
    } catch (error) {
      const isLastAttempt = attempt === MAX_CONNECT_ATTEMPTS;

      if (isLastAttempt) {
        log.error(
          { err: error, attempt, uri: redactUri(config.mongoUri) },
          'Could not connect to MongoDB — giving up',
        );

        throw new Error(
          `Failed to connect to MongoDB after ${String(MAX_CONNECT_ATTEMPTS)} attempts: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }

      const delay = backoffDelayMs(attempt);
      log.warn(
        { err: error, attempt, retryInMs: delay },
        'MongoDB connection attempt failed — retrying',
      );
      await sleep(delay);
    }
  }
}

/**
 * Readiness check. Returns false instead of throwing, because "not ready" is a
 * normal answer for a probe, not an exceptional condition.
 *
 * An actual ping is issued rather than trusting readyState: the socket can look
 * open while the server behind it is unresponsive.
 */
export async function pingDatabase(): Promise<boolean> {
  try {
    if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
      return false;
    }

    const db = mongoose.connection.db;
    if (db === undefined) {
      return false;
    }

    await db.admin().command({ ping: 1 });
    return true;
  } catch (error) {
    log.warn({ err: error }, 'MongoDB ping failed');
    return false;
  }
}

/** Closes the connection cleanly during shutdown. Safe to call more than once. */
export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.disconnected) {
    return;
  }

  await mongoose.disconnect();
}

/** Current driver state, surfaced for diagnostics in the readiness payload. */
export function getConnectionState(): string {
  return mongoose.ConnectionStates[mongoose.connection.readyState];
}
