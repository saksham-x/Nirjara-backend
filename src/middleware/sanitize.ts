import type { RequestHandler } from 'express';

import { createLogger } from '@/core/logger.js';

const log = createLogger('sanitize');

/**
 * How deep to walk. A JSON body nested deeper than this is not a legitimate
 * request from our own front end, and an unbounded recursive walk over
 * attacker-supplied structure is itself a denial-of-service surface.
 */
const MAX_DEPTH = 12;

/**
 * Keys that never belong in client input.
 *
 * - A leading `$` is a MongoDB query operator. Reaching a filter it turns
 *   `{ email }` into `{ email: { $ne: null } }`, which matches every document.
 * - A dot is MongoDB's path separator, so `{ "role.name": "admin" }` can reach
 *   into a nested field the caller was never meant to touch.
 * - `__proto__`, `constructor` and `prototype` are prototype pollution.
 *   `JSON.parse` produces `__proto__` as a plain own property, so it survives
 *   into `req.body` intact and then poisons `Object.prototype` the moment the
 *   body is spread into anything.
 */
const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isForbiddenKey(key: string): boolean {
  return key.startsWith('$') || key.includes('.') || POLLUTION_KEYS.has(key);
}

/**
 * Only plain objects and arrays are walked.
 *
 * Dates, Buffers and streams are left alone: they have no user-controlled keys
 * and recursing into a Buffer would walk it byte by byte.
 */
function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return true;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Strips forbidden keys in place, collecting what was removed.
 *
 * In place, because the containers cannot always be replaced: `req.query` on
 * Express 5 is a getter with no setter, and even `req.params` is reassigned by
 * the router on the way into each layer. Mutating what is already there is the
 * only approach that works everywhere.
 */
function stripInPlace(value: unknown, path: string, removed: string[], depth: number): void {
  if (depth > MAX_DEPTH || !isPlainContainer(value)) {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      stripInPlace(entry, `${path}[${String(index)}]`, removed, depth + 1);
    });
    return;
  }

  /* Own keys only, and snapshotted before the loop so deleting during
     iteration cannot skip an entry. */
  for (const key of Object.keys(value)) {
    const childPath = path === '' ? key : `${path}.${key}`;

    if (isForbiddenKey(key)) {
      /* `delete` rather than assigning undefined: an own property whose value
         is undefined still serialises into a Mongo filter as a key. */
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete value[key];
      removed.push(childPath);
      continue;
    }

    stripInPlace(value[key], childPath, removed, depth + 1);
  }
}

/**
 * Removes MongoDB operator, path-traversal and prototype-pollution keys from
 * request input.
 *
 * ## Why this exists instead of `express-mongo-sanitize` and `hpp`
 *
 * Neither package runs on Express 5. Both work by reassigning `req.query`, and
 * on Express 5 `req.query` is a prototype getter with no setter, so the
 * assignment throws `Cannot set property query of #<IncomingMessage> which has
 * only a getter` on the first request. That is not a version-bump away from
 * being fixed: it is how Express 5 chose to make query parsing lazy.
 *
 * `Object.defineProperty(req, 'query', ...)` does succeed and is the workaround
 * that circulates, but it replaces a documented accessor with a data property
 * on one specific request object, and anything downstream that expects Express's
 * own lazy re-parse silently stops getting it. Not worth it.
 *
 * ## What is covered, and what covers the rest
 *
 * `req.body` is the real target and is fully covered: it is the one container
 * whose keys come straight from the client.
 *
 * `req.params` is walked too, but honestly it is belt and braces. Registered at
 * app level this middleware runs before routing, so `req.params` is still empty;
 * and even inside a route stack its *keys* are the parameter names we wrote into
 * the route pattern, never the caller's. A caller controls param *values*, and a
 * URL path segment is always a string — `/branches/$ne` yields the string
 * `'$ne'`, not an operator object. The walk is kept anyway: it costs one pass
 * over an object with a handful of keys, and it is the correct behaviour if this
 * is ever mounted inside a route stack.
 *
 * `req.query` is deliberately **not** walked, and does not need to be:
 *
 *  1. Express 5's default query parser is `simple` (Node's `querystring`), not
 *     `extended` (`qs`). It produces no nested objects at all, so
 *     `?email[$ne]=` arrives as the flat string key `"email[$ne]"` with the
 *     value `""` — never as `{ email: { $ne: '' } }`. There is no operator
 *     object to strip. (Verified against express 5.2.1, not assumed.)
 *  2. Even if there were, the getter recomputes on every read, so a `delete`
 *     against it is silently undone by the next access.
 *  3. Query input reaches handlers through `req.validated.query` (see
 *     `validate.ts`), and Zod's `.parse` returns a newly built object holding
 *     only declared keys — a stray `email[$ne]` is dropped by construction.
 *
 * Together with `mongoose.set('sanitizeFilter', true)` in `config/database.ts`,
 * which wraps any operator object that still reaches a filter in `$eq`, that is
 * defence at the edge, at the schema, and at the driver.
 */
export const sanitizeRequest: RequestHandler = (req, _res, next) => {
  const removed: string[] = [];

  stripInPlace(req.body, 'body', removed, 0);
  stripInPlace(req.params, 'params', removed, 0);

  if (removed.length > 0) {
    /* Worth a warning rather than silence: a legitimate front end never sends
       these keys, so every occurrence is either an attack or a bug, and both
       are things somebody should find out about. The key names are logged, the
       values are not. */
    log.warn(
      { req: { method: req.method, path: req.path, ip: req.ip }, removedKeys: removed },
      'Stripped forbidden keys from request input',
    );
  }

  next();
};
