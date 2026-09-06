/**
 * Public surface of the middleware layer.
 *
 * Mirrors `@/core/index.js`: app assembly and feature routers import from here,
 * while modules inside `middleware/` import each other by exact path so this
 * barrel can never introduce a cycle.
 */
export { requestContext } from '@/middleware/request-context.js';
export { requestLogger } from '@/middleware/request-logger.js';
export {
  createRateLimiter,
  defaultRateLimiter,
  strictRateLimiter,
  type RateLimitTierOptions,
} from '@/middleware/rate-limit.js';
export { sanitizeRequest } from '@/middleware/sanitize.js';
export {
  BODY_LIMIT,
  compressionMiddleware,
  corsMiddleware,
  jsonBodyParser,
  securityHeaders,
  urlencodedBodyParser,
} from '@/middleware/security.js';
export {
  validate,
  type InferValidated,
  type ValidatedData,
  type ValidatedRequest,
  type ValidationSchemas,
} from '@/middleware/validate.js';
