import mongoose from 'mongoose';

import { env, isProduction } from './env.js';
import { logger } from './logger.js';

/**
 * Fail fast rather than letting Mongoose buffer operations for 30s when the
 * server is unreachable — a down database should surface as an error, not a
 * hanging request.
 */
mongoose.set('bufferCommands', false);
mongoose.set('strictQuery', true);

if (!isProduction) {
  mongoose.set('autoIndex', true);
}

const connection = mongoose.connection;

connection.on('connected', () => {
  logger.info({ db: connection.name }, 'MongoDB connected');
});

connection.on('error', (error: unknown) => {
  logger.error({ err: error }, 'MongoDB connection error');
});

connection.on('disconnected', () => {
  logger.warn('MongoDB disconnected');
});

export const connectDatabase = async (): Promise<void> => {
  await mongoose.connect(env.MONGODB_URI, {
    serverSelectionTimeoutMS: 10_000,
    // Index builds are explicit in production so a deploy never blocks on them.
    autoIndex: !isProduction,
  });
};

export const disconnectDatabase = async (): Promise<void> => {
  await mongoose.disconnect();
  logger.info('MongoDB disconnected');
};

/** Round-trips a ping so /health reflects real reachability, not cached state. */
export const pingDatabase = async (): Promise<boolean> => {
  if (connection.readyState !== 1 || !connection.db) return false;

  try {
    await connection.db.admin().command({ ping: 1 });
    return true;
  } catch {
    return false;
  }
};

export { connection, mongoose };
