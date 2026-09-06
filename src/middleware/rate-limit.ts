import type { Request } from 'express';
import { rateLimit, type RateLimitInfo, type RateLimitRequestHandler } from 'express-rate-limit';

import { config } from '@/config/index.js';
import { ApiError } from '@/core/api-error.js';
import { createLogger } from '@/core/logger.js';

const log = createLogger('rate-limit');

/** Where express-rate-limit parks its per-request bookkeeping. */
const RATE_LIMIT_PROPERTY = 'rateLimit';

export interface RateLimitTierOptions {
  /** Rolling window length in milliseconds. */
  windowMs?: number;
  /** Requests allowed per key per window. */
  limit?: number;
  /** Message shown to the caller. */
  message?: string;
  /** Machine-readable code on the error envelope. */
  code?: string;
  /** Skips counting requests that match. Used to exempt health probes. */
  skip?: (req: Request) => boolean;
}

function readRateLimitInfo(req: Request): RateLimitInfo | undefined {
  /* express-rate-limit v8 does not augment Express's Request type — it exposes
     an `AugmentedRequest` with a string index signature instead — so the
     property has to be read through a narrow local cast rather than `any`. */
  return (req as Request & { [RATE_LIMIT_PROPERTY]?: RateLimitInfo })[RATE_LIMIT_PROPERTY];
}

/**
 * Builds a rate limiter tier.
 *
 * The one thing worth noticing here is `handler`: by default express-rate-limit
 * writes its own `429 Too many requests` plain-text body, which would be the
 * only response in the whole API that does not use the standard envelope — a
 * client's error parser would fall over on exactly the response it is most
 * likely to meet in production. Instead the rejection is turned into an
 * `ApiError` and handed to `next()`, so it travels through the normal error
 * middleware and comes out shaped like every other error, request id included.
 */
export function createRateLimiter(options: RateLimitTierOptions = {}): RateLimitRequestHandler {
  const {
    windowMs = config.rateLimit.windowMs,
    limit = config.rateLimit.max,
    message = 'Too many requests. Please wait and try again.',
    code = 'RATE_LIMIT_EXCEEDED',
    skip,
  } = options;

  return rateLimit({
    windowMs,
    limit,

    /* draft-7 emits the combined `RateLimit` and `RateLimit-Policy` headers.
       draft-8 is not used yet: it requires naming the partition, and its
       header format is still moving. The legacy `X-RateLimit-*` trio is off —
       two sets of headers saying the same thing is just bytes. */
    standardHeaders: 'draft-7',
    legacyHeaders: false,

    ...(skip === undefined ? {} : { skip }),

    handler: (req, _res, next) => {
      const info = readRateLimitInfo(req);
      const resetTime = info?.resetTime;
      const retryAfterSeconds =
        resetTime === undefined
          ? Math.ceil(windowMs / 1000)
          : Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000));

      /* warn, not error: being rate limited is the system working as designed.
         It is logged because a sustained run of these is how you notice either
         an abusive client or a limit that is set too low for real usage. */
      log.warn(
        { req: { method: req.method, path: req.path, ip: req.ip }, limit, windowMs },
        'Rate limit exceeded',
      );

      next(
        new ApiError(429, message, {
          code,
          details: { retryAfterSeconds, limit, windowMs },
        }),
      );
    },
  });
}

/**
 * Generous tier, for admin routes.
 *
 * From B1 these routes are authenticated, so this is a backstop against a
 * runaway client or a broken retry loop rather than the primary defence.
 */
export const defaultRateLimiter: RateLimitRequestHandler = createRateLimiter({
  limit: config.rateLimit.max,
});

/**
 * Strict tier, for unauthenticated public endpoints.
 *
 * Booking and enquiry forms are write endpoints reachable by anyone on the
 * internet, with no credential in front of them. A person filling in a form
 * needs a handful of attempts; anything past that is a script.
 */
export const strictRateLimiter: RateLimitRequestHandler = createRateLimiter({
  limit: config.rateLimit.strictMax,
  message: 'Too many attempts from this address. Please wait and try again.',
});
