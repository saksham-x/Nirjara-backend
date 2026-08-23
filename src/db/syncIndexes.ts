import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { syncAllIndexes } from './indexes.js';

/**
 * Deploy-time index build. Production starts with autoIndex off so that boot
 * never blocks on an index build; run this once before traffic arrives.
 */
const main = async (): Promise<void> => {
  await connectDatabase();
  await syncAllIndexes();
  console.log('All indexes are in sync');
};

main()
  .then(() => disconnectDatabase())
  .catch(async (error: unknown) => {
    console.error(error);
    await disconnectDatabase().catch(() => undefined);
    process.exit(1);
  });
