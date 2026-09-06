import { Router } from 'express';

import { ApiError } from '@/core/api-error.js';
import { strictRateLimiter } from '@/middleware/rate-limit.js';

/**
 * The `/api/public` namespace: the handful of endpoints the marketing site and
 * booking widget call with no credential at all.
 *
 * Unauthenticated and reachable by anyone, so it gets the strict rate limit
 * tier. Everything mounted here is expected to be either read-only or a narrow,
 * heavily validated write (a booking request, an enquiry form) — never anything
 * that can read another customer's data.
 */
export const publicRouter = Router();

publicRouter.use(strictRateLimiter);

/* B2+: publicRouter.use('/bookings', publicBookingRouter);
        publicRouter.use('/enquiries', enquiryRouter); */

/** Namespace-local 404. See the note on the admin router. */
publicRouter.use((req, _res, next) => {
  next(
    ApiError.notFound(`Cannot ${req.method} /api/public${req.path}`, {
      code: 'ROUTE_NOT_FOUND',
    }),
  );
});
