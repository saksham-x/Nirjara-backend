import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

import { runWithRequestContext } from '@/core/request-context.js';

const REQUEST_ID_HEADER = 'x-request-id';
const MAX_INCOMING_ID_LENGTH = 128;

/**
 * User-Agent strings are attacker-controlled and unbounded. Every audit row
 * stores one, so a cap is the difference between a few bytes per row and
 * whatever a client feels like sending. 256 keeps every real browser and
 * mobile client intact.
 */
const MAX_USER_AGENT_LENGTH = 256;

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
 * The client IP and User-Agent are captured here as well. They are not needed
 * for logging — pino gets them from the request object — but the audit trail in
 * B0.3 records them on every write, and by the time a mongoose post-save hook
 * runs there is no request object left to read them from.
 *
 * Must be registered before any middleware whose logs should carry the id, and
 * before anything that authenticates: the auth middleware fills the actor into
 * the context this establishes.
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

  const userAgent = req.get('user-agent');

  /* Everything downstream of this next() runs inside the AsyncLocalStorage
     scope, including async continuations, so the logger can pick the id up
     without any handler passing it around. */
  runWithRequestContext(
    {
      requestId,
      /* req.ip is undefined when Express cannot determine one (a unix socket,
         a synthetic request in a test). Null, not undefined, so an audit row
         records "we did not know" rather than dropping the field. */
      ip: req.ip ?? null,
      userAgent: userAgent === undefined ? null : userAgent.slice(0, MAX_USER_AGENT_LENGTH),
    },
    () => {
      next();
    },
  );
};
