import type { Request, RequestHandler } from 'express';
import type { z, ZodType } from 'zod';

import {
  buildFieldErrors,
  formatZodError,
  validationFailed,
  type ValidationIssue,
  type ValidationSource,
} from '@/core/validation-error.js';

/** Zod schemas for a route. Any subset; anything omitted is left unvalidated. */
export interface ValidationSchemas {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

/**
 * The parsed request, as seen by a handler that did not name its schemas.
 *
 * Each field is `unknown` rather than `any`: a handler reaching for
 * `req.validated.query` without going through `ValidatedRequest` should be made
 * to narrow, not handed a value the compiler will not check.
 */
export interface ValidatedData {
  body?: unknown;
  params?: unknown;
  query?: unknown;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /**
       * Output of `validate()`. Present only on routes that ran it, which is
       * why it is optional — see `ValidatedRequest` for the typed view.
       */
      validated?: ValidatedData;
    }
  }
}

/** Maps a set of schemas to the shape `req.validated` will have. */
export type InferValidated<S extends ValidationSchemas> = {
  -readonly [K in Extract<keyof S, ValidationSource>]-?: NonNullable<S[K]> extends ZodType
    ? z.output<NonNullable<S[K]>>
    : unknown;
};

/**
 * A `Request` whose `validated` is typed from the schemas the route declared.
 *
 * ```ts
 * const schemas = { params: idParams, body: createBranch } satisfies ValidationSchemas;
 *
 * router.post(
 *   '/',
 *   validate(schemas),
 *   asyncHandler(async (req: ValidatedRequest<typeof schemas>, res) => {
 *     req.validated.body.name; // string
 *   }),
 * );
 * ```
 */
export type ValidatedRequest<S extends ValidationSchemas> = Request & {
  validated: InferValidated<S>;
};

const SOURCES = ['params', 'query', 'body'] as const satisfies readonly ValidationSource[];

function readSource(req: Request, source: ValidationSource): unknown {
  switch (source) {
    case 'body':
      return req.body;
    case 'params':
      return req.params;
    case 'query':
      return req.query;
  }
}

/**
 * Parses and coerces request input with Zod, then puts the result on
 * `req.validated`.
 *
 * ## Read from `req.validated`, not from `req.query` / `req.body`
 *
 * This is the convention every route in this codebase follows, and it is forced
 * by Express 5 rather than chosen for taste. On Express 5 `req.query` is a
 * prototype getter with no setter: assigning to it throws, and because the
 * getter recomputes on each access, deleting a key from the object it returns
 * is silently undone by the next read. There is therefore no way to write
 * coerced values back where a handler would normally look for them.
 *
 * Rather than have `body` work one way and `query` another, all three sources
 * land in the same place. `req.body` and `req.params` are deliberately left
 * untouched too: one source of truth beats two that agree most of the time.
 *
 * What you get from `req.validated` and not from the raw request:
 *
 *  - **Coerced types.** Everything in a query string is a string. A schema of
 *    `z.coerce.number().int().min(1)` gives a handler an actual `number`.
 *  - **Defaults applied.** `page` is `1`, not `undefined`.
 *  - **Unknown keys dropped.** Zod object schemas strip undeclared keys, so a
 *    `?role=admin` a client bolts on never reaches a query filter.
 *  - **Real types.** `req.validated.body.name` is `string`; `req.body.name` is
 *    `any`.
 *
 * ## Errors
 *
 * Every source is checked before anything is thrown, so a form with a bad
 * `body` field and a bad `query` field reports both in one round trip instead of
 * one per submit. The failure is an `ApiError` with `code: 'VALIDATION_ERROR'`
 * and details carrying `issues` plus a `fieldErrors` map keyed by field path,
 * which is what form libraries want.
 */
export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req, _res, next) => {
    const validated: ValidatedData = {};
    const issues: ValidationIssue[] = [];

    for (const source of SOURCES) {
      const schema: ZodType | undefined = schemas[source];
      if (schema === undefined) {
        continue;
      }

      /* safeParse, not parse: a throw here would abandon the remaining sources
         and report only the first one that failed. */
      const result = schema.safeParse(readSource(req, source));

      if (result.success) {
        validated[source] = result.data;
      } else {
        issues.push(...formatZodError(result.error, source).issues);
      }
    }

    if (issues.length > 0) {
      next(validationFailed({ issues, fieldErrors: buildFieldErrors(issues) }));
      return;
    }

    req.validated = validated;
    next();
  };
}
