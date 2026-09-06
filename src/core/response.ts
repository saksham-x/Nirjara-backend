import type { Response } from 'express';

import { getRequestId } from '@/core/request-context.js';
import type { ErrorCode } from '@/core/api-error.js';

/** Free-form response metadata. Pagination and requestId live here. */
export type ResponseMeta = Record<string, unknown>;

export interface PaginationInput {
  page: number;
  limit: number;
  total: number;
}

export interface PaginationMeta extends PaginationInput {
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface SuccessResponse<T> {
  success: true;
  data: T;
  meta?: ResponseMeta;
  message?: string;
}

export interface ErrorResponse {
  success: false;
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
  meta?: ResponseMeta;
}

export type ApiResponse<T> = SuccessResponse<T> | ErrorResponse;

/**
 * Metadata attached to every response.
 *
 * The requestId is echoed back so a user reporting "it failed at 3pm" can hand
 * over one id that finds the exact log line. It is pulled from
 * AsyncLocalStorage rather than passed in, so no call site has to remember it.
 */
function baseMeta(): ResponseMeta {
  const requestId = getRequestId();
  return requestId === undefined ? {} : { requestId };
}

function withBaseMeta(meta?: ResponseMeta): ResponseMeta {
  return { ...baseMeta(), ...meta };
}

export interface SuccessOptions {
  /** HTTP status. Defaults to 200. */
  status?: number;
  /** Human-readable note, e.g. "Invoice created". */
  message?: string;
  meta?: ResponseMeta;
}

/**
 * Sends `{ success: true, data, meta, message }`.
 *
 * `data` is `unknown` rather than a type parameter: the payload is only ever
 * serialised, never inspected, so a generic appearing in exactly one position
 * would document nothing that `unknown` does not. The generic stays on the
 * `SuccessResponse<T>` type itself, where clients and tests can put it to work.
 */
export function sendSuccess(res: Response, data: unknown, options: SuccessOptions = {}): Response {
  const body: SuccessResponse<unknown> = {
    success: true,
    data,
    meta: withBaseMeta(options.meta),
  };

  if (options.message !== undefined) {
    body.message = options.message;
  }

  return res.status(options.status ?? 200).json(body);
}

/** Sends 201 with the created resource. */
export function sendCreated(
  res: Response,
  data: unknown,
  options: Omit<SuccessOptions, 'status'> = {},
): Response {
  return sendSuccess(res, data, { ...options, status: 201 });
}

/** Computes the derived pagination fields so call sites only supply the raw three. */
export function buildPaginationMeta({ page, limit, total }: PaginationInput): PaginationMeta {
  const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;

  return {
    page,
    limit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1 && totalPages > 0,
  };
}

/**
 * Sends a list plus pagination metadata. `data` stays a bare array so clients
 * always read the payload from the same place, paginated or not.
 */
export function sendPaginated(
  res: Response,
  items: unknown[],
  pagination: PaginationInput,
  options: SuccessOptions = {},
): Response {
  return sendSuccess(res, items, {
    ...options,
    meta: { ...options.meta, pagination: buildPaginationMeta(pagination) },
  });
}

export interface ErrorBodyInput {
  code: ErrorCode;
  message: string;
  details?: unknown;
  meta?: ResponseMeta;
}

/**
 * Builds the error envelope without sending it.
 *
 * Exported because a few places (readiness probes, the error middleware) need
 * to control the response themselves but must still emit the standard shape.
 */
export function buildErrorBody({ code, message, details, meta }: ErrorBodyInput): ErrorResponse {
  const body: ErrorResponse = {
    success: false,
    error: { code, message },
    meta: withBaseMeta(meta),
  };

  if (details !== undefined) {
    body.error.details = details;
  }

  return body;
}

/** Sends `{ success: false, error: { code, message, details } }`. */
export function sendError(res: Response, status: number, input: ErrorBodyInput): Response {
  return res.status(status).json(buildErrorBody(input));
}
