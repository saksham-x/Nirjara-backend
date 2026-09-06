import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * `Req` is a type parameter so a handler can declare a narrowed request — in
 * practice `ValidatedRequest<typeof schemas>`, which types `req.validated` from
 * the route's own Zod schemas. Without it, `strictFunctionTypes` would reject
 * such a handler where a plain `Request` is expected, since parameters are
 * checked contravariantly.
 */
export type AsyncRequestHandler<Req extends Request = Request> = (
  req: Req,
  res: Response,
  next: NextFunction,
) => Promise<unknown>;

/**
 * Forwards rejected promises from an async handler to the error middleware.
 *
 * Express 5 already does this for handlers that return a rejected promise, so
 * this is not strictly required. It is kept because it makes the intent
 * explicit at the call site, keeps handlers working if one is ever mounted
 * somewhere that does not have Express 5's behaviour (a custom router, an
 * Express 4 subapp), and gives us one obvious place to hang future
 * instrumentation such as per-handler timing.
 */
export function asyncHandler<Req extends Request = Request>(
  handler: AsyncRequestHandler<Req>,
): RequestHandler {
  return (req, res, next) => {
    /* The single cast that makes the narrowing above work, kept in exactly one
       place. It is sound at runtime because the only thing that narrows a
       request is middleware registered ahead of the handler — `validate()` for
       `ValidatedRequest`, authentication for the authenticated request in B1 —
       so by the time this runs the extra properties are really there. */
    void Promise.resolve(handler(req as Req, res, next)).catch(next);
  };
}
