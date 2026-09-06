/**
 * Machine-readable error codes.
 *
 * Clients switch on `error.code`, never on `error.message` — messages are for
 * humans and are free to change wording. Feature modules will add their own
 * codes (e.g. 'APPOINTMENT_SLOT_TAKEN'), which is why this is a widened string
 * type rather than a closed union.
 */
export type ErrorCode = string;

export interface ApiErrorOptions {
  /** Machine-readable code. Defaults to a sensible value for the status. */
  code?: ErrorCode;
  /** Structured extra information safe to return to the client. */
  details?: unknown;
  /**
   * True for expected failures (bad input, missing record) that the API is
   * designed to produce. False marks a bug or an unexpected system failure,
   * which is logged at error level with its stack and never echoed to clients.
   */
  isOperational?: boolean;
  /** Underlying cause, preserved for logs. Never sent to clients. */
  cause?: unknown;
}

const DEFAULT_CODES: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};

export function defaultCodeFor(statusCode: number): ErrorCode {
  return DEFAULT_CODES[statusCode] ?? (statusCode >= 500 ? 'INTERNAL_ERROR' : 'ERROR');
}

/**
 * The only error type route handlers and services should throw deliberately.
 *
 * Everything else that reaches the error middleware is treated as an unexpected
 * failure and reported as a generic 500.
 */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly isOperational: boolean;

  constructor(statusCode: number, message: string, options: ApiErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });

    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = options.code ?? defaultCodeFor(statusCode);
    this.isOperational = options.isOperational ?? true;

    if (options.details !== undefined) {
      this.details = options.details;
    }

    /* Drop the constructor frame so the stack points at the throw site. */
    Error.captureStackTrace(this, ApiError);
  }

  /** 400 — the request itself is malformed or fails validation. */
  static badRequest(message = 'Bad request', options?: ApiErrorOptions): ApiError {
    return new ApiError(400, message, { code: 'BAD_REQUEST', ...options });
  }

  /** 401 — not authenticated, or credentials are invalid/expired. */
  static unauthorized(message = 'Authentication required', options?: ApiErrorOptions): ApiError {
    return new ApiError(401, message, { code: 'UNAUTHORIZED', ...options });
  }

  /** 403 — authenticated, but not allowed to do this (wrong role or wrong branch). */
  static forbidden(
    message = 'You do not have permission to perform this action',
    options?: ApiErrorOptions,
  ): ApiError {
    return new ApiError(403, message, { code: 'FORBIDDEN', ...options });
  }

  /** 404 — the resource does not exist, or is not visible to this caller. */
  static notFound(message = 'Resource not found', options?: ApiErrorOptions): ApiError {
    return new ApiError(404, message, { code: 'NOT_FOUND', ...options });
  }

  /** 409 — conflicts with current state (duplicate key, double booking). */
  static conflict(
    message = 'Request conflicts with the current state',
    options?: ApiErrorOptions,
  ): ApiError {
    return new ApiError(409, message, { code: 'CONFLICT', ...options });
  }

  /**
   * 500 — something broke. Defaults to non-operational: unless the caller says
   * otherwise, reaching this means a bug worth alerting on.
   */
  static internal(message = 'Internal server error', options?: ApiErrorOptions): ApiError {
    return new ApiError(500, message, { code: 'INTERNAL_ERROR', isOperational: false, ...options });
  }

  /** Type guard usable across module boundaries. */
  static isApiError(value: unknown): value is ApiError {
    return value instanceof ApiError;
  }
}
