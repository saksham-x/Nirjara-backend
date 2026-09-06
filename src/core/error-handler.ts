import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';

import { config } from '@/config/index.js';
import { ApiError, defaultCodeFor, type ErrorCode } from '@/core/api-error.js';
import { logger } from '@/core/logger.js';
import { buildErrorBody, type ErrorResponse } from '@/core/response.js';
import { formatZodError } from '@/core/validation-error.js';

interface NormalizedError {
  statusCode: number;
  code: ErrorCode;
  message: string;
  details?: unknown;
  /** False means "this is a bug", which changes both log level and what the client sees. */
  isOperational: boolean;
}

/**
 * MongoDB reports a unique-index violation as a driver-level MongoServerError
 * with code 11000, not as a mongoose.Error subclass, so it has to be recognised
 * structurally rather than with instanceof.
 */
interface DuplicateKeyError {
  code: number;
  keyPattern?: Record<string, unknown>;
  keyValue?: Record<string, unknown>;
}

function isDuplicateKeyError(error: unknown): error is DuplicateKeyError {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000
  );
}

function normalizeZodError(error: ZodError): NormalizedError {
  return {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'Request validation failed',
    /* Formatted by the same helper `validate()` uses, so a ZodError thrown deep
       in a service reaches the client in exactly the shape a client that has
       already learned to parse route validation failures expects. */
    details: formatZodError(error),
    isOperational: true,
  };
}

function normalizeMongooseValidationError(error: mongoose.Error.ValidationError): NormalizedError {
  return {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: 'Request validation failed',
    details: Object.values(error.errors).map((fieldError) => ({
      path: fieldError.path,
      message: fieldError.message,
    })),
    isOperational: true,
  };
}

function normalizeCastError(error: mongoose.Error.CastError): NormalizedError {
  return {
    statusCode: 400,
    code: 'INVALID_IDENTIFIER',
    /* The rejected value is not echoed back: it is unvalidated client input and
       reflecting it verbatim is a needless XSS/log-injection surface. */
    message: `Invalid value supplied for "${error.path}"`,
    details: { path: error.path, expectedType: error.kind },
    isOperational: true,
  };
}

function normalizeDuplicateKeyError(error: DuplicateKeyError): NormalizedError {
  const fields = Object.keys(error.keyPattern ?? error.keyValue ?? {});

  return {
    statusCode: 409,
    code: 'DUPLICATE_KEY',
    message:
      fields.length > 0
        ? `A record with this ${fields.join(' + ')} already exists`
        : 'A record with these values already exists',
    /* Field names only. The conflicting values are often personal data
       (phone number, email) and do not need to be repeated back. */
    details: { fields },
    isOperational: true,
  };
}

/**
 * body-parser rejects bad input by throwing an `http-errors` object rather than
 * anything mongoose- or Zod-shaped: a numeric `status`, an `expose` flag saying
 * whether the message is safe to show a client, and a `type` slug.
 *
 * Without this branch a malformed JSON body or an oversized upload would be
 * reported as a 500 — telling the client the server is broken when the request
 * was, and waking somebody up for a caller's typo.
 */
const BODY_PARSER_CODES: Record<string, ErrorCode> = {
  'entity.parse.failed': 'MALFORMED_BODY',
  'entity.too.large': 'PAYLOAD_TOO_LARGE',
  'encoding.unsupported': 'UNSUPPORTED_ENCODING',
  'charset.unsupported': 'UNSUPPORTED_CHARSET',
  'request.aborted': 'REQUEST_ABORTED',
};

function normalizeHttpError(error: unknown): NormalizedError | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }

  const candidate = error as Error & {
    status?: unknown;
    statusCode?: unknown;
    expose?: unknown;
    type?: unknown;
  };

  const status =
    typeof candidate.status === 'number'
      ? candidate.status
      : typeof candidate.statusCode === 'number'
        ? candidate.statusCode
        : undefined;

  /* Only 4xx is claimed here. A 5xx carrying a status is still a server fault
     and belongs in the catch-all branch, which hides its message in production. */
  if (status === undefined || status < 400 || status >= 500) {
    return undefined;
  }

  const type = typeof candidate.type === 'string' ? candidate.type : undefined;

  return {
    statusCode: status,
    code: (type === undefined ? undefined : BODY_PARSER_CODES[type]) ?? defaultCodeFor(status),
    /* `expose` is http-errors' own signal that the message is client-safe. */
    message: candidate.expose === true ? error.message : 'Request could not be processed',
    isOperational: true,
  };
}

/** Maps anything thrown anywhere in the stack onto a single predictable shape. */
export function normalizeError(error: unknown): NormalizedError {
  if (ApiError.isApiError(error)) {
    const normalized: NormalizedError = {
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
      isOperational: error.isOperational,
    };

    if (error.details !== undefined) {
      normalized.details = error.details;
    }

    return normalized;
  }

  if (error instanceof ZodError) {
    return normalizeZodError(error);
  }

  if (error instanceof mongoose.Error.ValidationError) {
    return normalizeMongooseValidationError(error);
  }

  if (error instanceof mongoose.Error.CastError) {
    return normalizeCastError(error);
  }

  if (isDuplicateKeyError(error)) {
    return normalizeDuplicateKeyError(error);
  }

  const httpError = normalizeHttpError(error);
  if (httpError !== undefined) {
    return httpError;
  }

  /* Unrecognised: assume a bug until proven otherwise. */
  return {
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'Internal server error',
    isOperational: false,
  };
}

/**
 * Terminal error middleware. Must be registered last, and must keep all four
 * parameters — Express identifies error handlers by arity.
 */
export const errorHandler: ErrorRequestHandler = (rawError, req, res, next) => {
  /* @types/express types an error handler's first parameter as `any`, which
     would let unchecked values leak into log payloads and responses. Pinning it
     to `unknown` here forces every branch below to narrow before using it. */
  const error: unknown = rawError;

  /* Once the response has started streaming we cannot replace it with JSON.
     Hand back to Express, which will destroy the socket. */
  if (res.headersSent) {
    next(error);
    return;
  }

  const normalized = normalizeError(error);

  const logPayload = {
    err: error,
    req: { method: req.method, path: req.path },
    res: { statusCode: normalized.statusCode },
    errorCode: normalized.code,
  };

  /* 5xx and non-operational errors are our problem and get a stack; 4xx is the
     client's problem and only needs to be visible, not alarming. */
  const isServerFailure = normalized.statusCode >= 500 || !normalized.isOperational;

  if (isServerFailure) {
    logger.error(logPayload, 'Request failed');
  } else {
    logger.warn(logPayload, 'Request rejected');
  }

  /* Never leak internal failure details (driver messages, file paths, SQL-ish
     fragments) to clients in production. Development keeps the real message. */
  const exposeMessage = normalized.isOperational || !config.isProduction;

  const body: ErrorResponse = buildErrorBody({
    code: normalized.code,
    message: exposeMessage ? normalized.message : 'Internal server error',
    ...(normalized.details === undefined ? {} : { details: normalized.details }),
  });

  if (
    config.isDevelopment &&
    isServerFailure &&
    error instanceof Error &&
    error.stack !== undefined
  ) {
    /* Development-only debugging aid, deliberately outside the documented
       response contract so clients never come to depend on it.
       Restricted to server failures: an expected 404 or validation error is
       already fully described by its code and details, and burying that under
       thirty frames of router internals makes the real 500s harder to spot. */
    (body.error as ErrorResponse['error'] & { stack?: string[] }).stack = error.stack
      .split('\n')
      .map((line) => line.trim());
  }

  res.status(normalized.statusCode).json(body);
};

/**
 * Catch-all for unmatched routes. Registered with `app.use(...)` and no path:
 * Express 5 uses path-to-regexp v8, where a bare '*' is no longer a legal
 * route pattern.
 */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  /* req.path, not req.originalUrl — the query string can carry tokens and
     should not be reflected back in an error message. */
  next(
    ApiError.notFound(`Cannot ${req.method} ${req.path}`, {
      code: 'ROUTE_NOT_FOUND',
    }),
  );
};
