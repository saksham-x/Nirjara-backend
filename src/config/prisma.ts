import { PrismaClient } from '@prisma/client';

import { env, isProduction } from './env.js';
import { logger } from './logger.js';

const createPrismaClient = (): PrismaClient =>
  new PrismaClient({
    datasources: { db: { url: env.DATABASE_URL } },
    log: isProduction ? ['warn', 'error'] : ['warn', 'error'],
  });

type PrismaGlobal = typeof globalThis & { __prisma?: PrismaClient };
const globalForPrisma = globalThis as PrismaGlobal;

export const prisma: PrismaClient = globalForPrisma.__prisma ?? createPrismaClient();

if (!isProduction) {
  globalForPrisma.__prisma = prisma;
}

export const connectDatabase = async (): Promise<void> => {
  await prisma.$connect();
  logger.info('Database connected');
};

export const disconnectDatabase = async (): Promise<void> => {
  await prisma.$disconnect();
  logger.info('Database disconnected');
};
