import { Router } from 'express';

import { ApiError } from '@/core/api-error.js';
import { defaultRateLimiter } from '@/middleware/rate-limit.js';

/**
 * The `/api/admin` namespace: everything the staff-facing dashboard calls.
 *
 * It exists as its own root router, rather than as a path prefix on one shared
 * router, because the two namespaces need genuinely different middleware and
 * the difference should be visible in one place instead of repeated per route:
 *
 *  - **B1 mounts authentication here**, once, at the top of this stack. Every
 *    router added below it is then authenticated by construction — you cannot
 *    forget the guard on a new route, because the route physically cannot be
 *    reached without passing through it. That property is the whole reason for
 *    the split.
 *  - Rate limiting is the generous tier: these callers are known and
 *    authenticated, so the limiter is a backstop against a runaway client, not
 *    the front line.
 */
export const adminRouter = Router();

adminRouter.use(defaultRateLimiter);

/* B1:  adminRouter.use(authenticate);
   B1+: adminRouter.use('/branches', branchRouter); ...and the rest. */

/**
 * Namespace-local 404.
 *
 * The app-level handler would also produce a correct envelope, but this one
 * runs *inside* the namespace, so the response still carries the namespace's
 * rate-limit headers and (from B1) is only reachable by an authenticated
 * caller — which stops `/api/admin/<guess>` from being a way to map out which
 * routes exist without credentials.
 */
adminRouter.use((req, _res, next) => {
  next(
    ApiError.notFound(`Cannot ${req.method} /api/admin${req.path}`, {
      code: 'ROUTE_NOT_FOUND',
    }),
  );
});
