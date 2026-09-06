import { Router } from 'express';

import { config } from '@/config/index.js';
import { getConnectionState, pingDatabase } from '@/config/database.js';
import { asyncHandler } from '@/core/async-handler.js';
import { isShuttingDown } from '@/core/lifecycle.js';
import { sendError, sendSuccess } from '@/core/response.js';

/**
 * Health endpoints live in core rather than under src/modules because they are
 * infrastructure, not a feature of the business domain. Nothing here should
 * ever grow a service or a model.
 */
export const healthRouter = Router();

/**
 * Liveness: "is this process alive and able to answer?"
 *
 * Deliberately checks no dependencies. If this probe consulted MongoDB, a
 * database outage would make an orchestrator kill and restart every healthy API
 * container — turning a recoverable dependency failure into a total outage.
 */
healthRouter.get('/', (_req, res) => {
  sendSuccess(res, {
    status: 'ok',
    env: config.env,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

/**
 * Readiness: "should this instance receive traffic right now?"
 *
 * Fails while draining and when the database is unreachable, which lets a load
 * balancer route around this instance without the process being restarted.
 *
 * Responds directly instead of throwing an ApiError: a failing readiness probe
 * is an expected, routine answer, and routing it through the error middleware
 * would fill the error logs with noise every polling interval.
 */
healthRouter.get(
  '/ready',
  asyncHandler(async (_req, res) => {
    const draining = isShuttingDown();
    const databaseConnected = draining ? false : await pingDatabase();

    const checks = {
      database: { connected: databaseConnected, state: getConnectionState() },
    };

    if (draining) {
      sendError(res, 503, {
        code: 'SHUTTING_DOWN',
        message: 'Server is shutting down and is no longer accepting traffic',
        details: checks,
      });
      return;
    }

    if (!databaseConnected) {
      sendError(res, 503, {
        code: 'NOT_READY',
        message: 'Server is not ready to accept traffic',
        details: checks,
      });
      return;
    }

    sendSuccess(res, { status: 'ready', checks });
  }),
);
