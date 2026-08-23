import { logger } from '../config/logger.js';
import { BlogModel, RefreshTokenModel, UserModel } from '../models/index.js';

const models = [UserModel, RefreshTokenModel, BlogModel];

/**
 * Builds every index declared on the schemas.
 *
 * Mongoose's own autoIndex is not relied on: models are compiled at import
 * time, before connect() runs, and with bufferCommands disabled those queued
 * index builds are dropped silently. Since the unique email and slug indexes
 * are what turn a duplicate into a 409, they are built explicitly instead.
 */
export const syncAllIndexes = async (): Promise<void> => {
  for (const model of models) {
    await model.syncIndexes();
    logger.debug({ model: model.modelName }, 'Indexes synced');
  }
};
