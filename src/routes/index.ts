import { Router } from 'express';

import { pingDatabase } from '../config/database.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { blogRouter } from '../modules/blog/blog.routes.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export const apiRouter = Router();

apiRouter.get(
  '/health',
  asyncHandler(async (_req, res) => {
    const databaseUp = await pingDatabase();

    if (!databaseUp) {
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Database is unreachable' },
      });
      return;
    }

    res.json({
      success: true,
      data: { status: 'ok', database: 'up', uptime: process.uptime() },
    });
  }),
);

apiRouter.use('/auth', authRouter);
apiRouter.use('/blogs', blogRouter);
