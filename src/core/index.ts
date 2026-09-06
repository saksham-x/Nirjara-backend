/**
 * Public surface of the core layer.
 *
 * Feature modules import from '@/core/index.js'; modules inside core import
 * each other by exact path, so this barrel can never introduce a cycle.
 */
export { ApiError, type ApiErrorOptions, type ErrorCode } from '@/core/api-error.js';
export { asyncHandler, type AsyncRequestHandler } from '@/core/async-handler.js';
export { errorHandler, normalizeError, notFoundHandler } from '@/core/error-handler.js';
export { isShuttingDown, markShuttingDown } from '@/core/lifecycle.js';
export { createLogger, flushLogger, logger } from '@/core/logger.js';
export { registerProcessErrorHandlers } from '@/core/process-handlers.js';
export {
  getRequestContext,
  getRequestId,
  runWithRequestContext,
  type RequestContext,
} from '@/core/request-context.js';
export {
  buildFieldErrors,
  formatZodError,
  validationFailed,
  type ValidationDetails,
  type ValidationIssue,
  type ValidationSource,
} from '@/core/validation-error.js';
export {
  buildErrorBody,
  buildPaginationMeta,
  sendCreated,
  sendError,
  sendPaginated,
  sendSuccess,
  type ApiResponse,
  type ErrorResponse,
  type PaginationInput,
  type PaginationMeta,
  type ResponseMeta,
  type SuccessResponse,
} from '@/core/response.js';
