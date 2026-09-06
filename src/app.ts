import express, { type Express } from 'express';

import { config } from '@/config/index.js';
import { errorHandler, notFoundHandler } from '@/core/error-handler.js';
import { healthRouter } from '@/core/health.routes.js';
import { requestContext } from '@/middleware/request-context.js';
import { requestLogger } from '@/middleware/request-logger.js';
import { sanitizeRequest } from '@/middleware/sanitize.js';
import {
  compressionMiddleware,
  corsMiddleware,
  jsonBodyParser,
  securityHeaders,
  urlencodedBodyParser,
} from '@/middleware/security.js';
import { API_PREFIX, apiRouter } from '@/routes/index.js';

/**
 * Builds the Express application.
 *
 * Kept free of any I/O and of `listen` so that tests can import an app instance
 * without opening a port or requiring a database.
 */
export function createApp(): Express {
  const app = express();

  /* Advertising the framework and version helps nobody but an attacker.
     helmet strips this header too; both are kept because the setting is what
     stops Express generating it in the first place. */
  app.disable('x-powered-by');

  /* Behind a reverse proxy (nginx, a cloud load balancer) req.ip would
     otherwise be the proxy's address, making rate limiting and audit logs
     useless — every request would share one bucket. Trust exactly one hop in
     production; trust nothing locally, where a spoofed X-Forwarded-For should
     not be believed. */
  app.set('trust proxy', config.isProduction ? 1 : false);

  /**
   * Order matters, and this is the reasoning for it.
   *
   * 1. The request id is established first so every later log line and error
   *    response carries it — including CORS rejections and body-parser
   *    failures, which are exactly the ones somebody will ask about.
   * 2. Access logging next, so a request that is rejected by a later layer is
   *    still logged as having arrived.
   * 3. Security headers before anything can produce a response.
   * 4. CORS before the body parsers: a preflight carries no body, and answering
   *    it should not depend on parsing one.
   * 5. Compression before the routes, since it wraps the response writer and
   *    must be in place before anything writes.
   * 6. Body parsing, then sanitising — the sanitiser has nothing to do until
   *    there is a parsed body to walk.
   */
  app.use(requestContext);
  app.use(requestLogger);

  app.use(securityHeaders);
  app.use(corsMiddleware);
  app.use(compressionMiddleware);

  app.use(jsonBodyParser);
  app.use(urlencodedBodyParser);
  app.use(sanitizeRequest);

  /* Health endpoints sit outside /api deliberately: no rate limiting, and from
     B1 no authentication, because a load balancer's probe has neither a
     credential nor a budget. */
  app.use('/health', healthRouter);

  app.use(API_PREFIX, apiRouter);

  /* Registered with no path: Express 5 uses path-to-regexp v8, where a bare
     '*' route pattern is no longer valid. */
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
