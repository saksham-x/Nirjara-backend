import type { RequestHandler } from 'express';

import { logger } from '@/core/logger.js';

const HEALTH_PREFIX = '/health';

/**
 * Access log with duration.
 *
 * Timing uses hrtime rather than Date.now() because it is monotonic: a clock
 * adjustment mid-request cannot produce a negative or wildly wrong duration.
 */
export const requestLogger: RequestHandler = (req, res, next) => {
  const startedAt = process.hrtime.bigint();

  /* Captured now, because routing mutates req.url as it descends into routers,
     and by the time the response finishes req.path no longer reflects what was
     actually requested. Query strings are deliberately excluded — they can
     carry tokens or reset codes that should not land in a log aggregator. */
  const method = req.method;
  const path = req.path;

  let alreadyLogged = false;

  const logCompletion = (aborted: boolean): void => {
    if (alreadyLogged) {
      return;
    }
    alreadyLogged = true;

    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const statusCode = res.statusCode;

    const payload = {
      req: { method, path, ip: req.ip, userAgent: req.get('user-agent') },
      res: { statusCode, contentLength: res.getHeader('content-length') },
      durationMs: Number(durationMs.toFixed(2)),
      ...(aborted ? { aborted: true } : {}),
    };

    const message = aborted ? 'Request aborted by client' : 'Request completed';

    /* Health checks are polled every few seconds by orchestrators. At info level
       they would drown out real traffic, so they drop to debug unless something
       actually went wrong. */
    if (statusCode >= 500) {
      logger.error(payload, message);
    } else if (statusCode >= 400) {
      logger.warn(payload, message);
    } else if (path.startsWith(HEALTH_PREFIX)) {
      logger.debug(payload, message);
    } else {
      logger.info(payload, message);
    }
  };

  /* 'finish' fires on a complete response; 'close' also covers clients that
     hung up mid-flight, which would otherwise never be logged at all. */
  res.once('finish', () => {
    logCompletion(false);
  });
  res.once('close', () => {
    logCompletion(!res.writableEnded);
  });

  next();
};
