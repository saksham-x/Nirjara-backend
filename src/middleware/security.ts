import compression from 'compression';
import cors, { type CorsOptions } from 'cors';
import express, { type RequestHandler } from 'express';
import helmet from 'helmet';

import { config } from '@/config/index.js';

/**
 * Cap on request body size.
 *
 * Generous for JSON (a large invoice with many line items is still kilobytes),
 * small enough that a single request cannot exhaust memory. File uploads will
 * get their own route and their own, larger, limit rather than raising this one
 * for every endpoint in the API.
 */
export const BODY_LIMIT = '1mb';

/**
 * Ceiling on the number of fields in a urlencoded body.
 *
 * `hpp` is the usual answer to parameter pollution but it does not work on
 * Express 5 (see `sanitize.ts`), so the exposure is bounded here instead: a
 * body with thousands of repeated keys is rejected by the parser before any
 * handler sees it. The remaining half of the problem — `?a=1&a=2` arriving as
 * an array where a handler expected a string — is handled by Zod in
 * `validate.ts`, which is a better answer anyway because it is per-field and
 * declared at the route.
 */
const URLENCODED_PARAMETER_LIMIT = 100;

/**
 * Compression is skipped below this size. Below roughly a kilobyte gzip usually
 * costs more CPU and header bytes than it saves.
 */
const COMPRESSION_THRESHOLD_BYTES = 1024;

function buildCorsOptions(): CorsOptions {
  const origins = [...config.corsOrigins];

  /* "*" allows any origin, but then credentials must stay off: a browser
     rejects a credentialed response whose allowed origin is a wildcard, and
     reflecting arbitrary origins *with* credentials would let any site call
     this API as a logged-in user. Convenience for local tooling only. */
  if (origins.includes('*')) {
    return {
      origin: true,
      credentials: false,
      exposedHeaders: ['x-request-id'],
      maxAge: 86_400,
    };
  }

  return {
    /* An empty list means no browser origin is allowed, which is the correct
       default for an API with no configured front end yet. */
    origin: origins.length > 0 ? origins : false,
    credentials: true,
    exposedHeaders: ['x-request-id', 'ratelimit', 'ratelimit-policy', 'retry-after'],
    maxAge: 86_400,
  };
}

/**
 * Security response headers.
 *
 * Helmet's defaults are kept almost intact — they are chosen well and this is a
 * JSON API, so the browser-facing ones (CSP, frameguard, referrer policy) cost
 * nothing and still protect the occasional non-JSON response. Two are
 * overridden:
 */
export const securityHeaders: RequestHandler = helmet({
  /**
   * `same-origin` (the default) would block a browser on the admin SPA's origin
   * from loading anything this API serves as a subresource. The whole point of
   * a separate API host is that another origin talks to it, and which origins
   * those are is already decided — once, in `CORS_ORIGINS` — by the CORS layer
   * below. Duplicating that decision here in a weaker, non-configurable form
   * only creates a second place to get it wrong.
   */
  crossOriginResourcePolicy: { policy: 'cross-origin' },

  /**
   * HSTS is production-only. It is a browser-side commitment with a long memory:
   * one visit to `http://localhost:4000` in development pins *every* service on
   * localhost to HTTPS for the max-age, which then breaks unrelated local work
   * in a way that is genuinely hard to diagnose.
   */
  hsts: config.isProduction
    ? { maxAge: 31_536_000, includeSubDomains: true, preload: false }
    : false,
});

/** CORS, configured from `CORS_ORIGINS`. */
export const corsMiddleware: RequestHandler = cors(buildCorsOptions());

/** gzip/deflate for responses above the threshold. */
export const compressionMiddleware: RequestHandler = compression({
  threshold: COMPRESSION_THRESHOLD_BYTES,
});

/** `Content-Type: application/json` bodies, size-capped. */
export const jsonBodyParser: RequestHandler = express.json({ limit: BODY_LIMIT });

/** `Content-Type: application/x-www-form-urlencoded` bodies, size- and field-capped. */
export const urlencodedBodyParser: RequestHandler = express.urlencoded({
  extended: true,
  limit: BODY_LIMIT,
  parameterLimit: URLENCODED_PARAMETER_LIMIT,
});
