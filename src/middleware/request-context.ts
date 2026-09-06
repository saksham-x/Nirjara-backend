import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

import { runWithRequestContext } from '@/core/request-context.js';

const REQUEST_ID_HEADER = 'x-request-id';
const MAX_INCOMING_ID_LENGTH = 128;

/**
 * Only simple, printable ids are accepted from clients. An inbound header is
 * attacker-controlled: without this it could carry newlines and forge extra
 * lines in the log stream, or run to megabytes.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Assigns a request id and makes it ambiently available for the whole request.
 *
 * An id supplied by an upstream gateway or another internal service is reused
 * when it looks safe, so a single trace can be followed across services;
 * otherwise a fresh UUID is generated. It is echoed back in the response header
 * so a client that hits an error can quote it in a support ticket.
 *
 * Must be registered before any middleware whose logs should carry the id.
 */
export const requestContext: RequestHandler = (req, res, next) => {
  const incoming = req.get(REQUEST_ID_HEADER);

  const requestId =
    incoming !== undefined &&
    incoming.length <= MAX_INCOMING_ID_LENGTH &&
    SAFE_REQUEST_ID.test(incoming)
      ? incoming
      : randomUUID();

  res.setHeader(REQUEST_ID_HEADER, requestId);

  /* Everything downstream of this next() runs inside the AsyncLocalStorage
     scope, including async continuations, so the logger can pick the id up
     without any handler passing it around. */
  runWithRequestContext({ requestId }, () => {
    next();
  });
};
