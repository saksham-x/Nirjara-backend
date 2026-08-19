import { Router } from 'express';

import { prisma } from '../config/prisma.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { blogRouter } from '../modules/blog/blog.routes.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export const apiRouter = Router();

apiRouter.get(
  '/health',
  asyncHandler(async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        success: true,
        data: { status: 'ok', database: 'up', uptime: process.uptime() },
      });
    } catch {
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Database is unreachable' },
      });
    }
  }),
);

apiRouter.use('/auth', authRouter);
apiRouter.use('/blogs', blogRouter);
