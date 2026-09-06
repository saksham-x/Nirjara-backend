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
  getRequestActor,
  getRequestContext,
  getRequestId,
  isInRequestContext,
  runWithRequestContext,
  setRequestActor,
  type ActorScope,
  type RequestActor,
  type RequestContext,
  type RequestContextInput,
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
  type PaginationInput as PaginationEnvelopeInput,
  type PaginationMeta,
  type ResponseMeta,
  type SuccessResponse,
} from '@/core/response.js';

/* --- data layer (B0.3) ---------------------------------------------------- */

export {
  readAggregateFlags,
  readQueryFlags,
  setAggregateFlags,
  setQueryFlags,
  type FlaggableAggregate,
  type FlaggableQuery,
  type ScopeFlags,
} from '@/core/query-flags.js';

export {
  onlyDeleted,
  prependPipelineMatch,
  softDeletePlugin,
  withDeleted,
  withDeletedAggregate,
  type SoftDeleteFields,
  type SoftDeleteMethods,
  type SoftDeletePluginOptions,
} from '@/core/plugins/softDelete.js';

export {
  AuditLog,
  auditLogPlugin,
  auditTrailFor,
  type AuditAction,
  type AuditChange,
  type AuditLogFields,
  type AuditLogPluginOptions,
} from '@/core/plugins/auditLog.js';

export {
  branchFilter,
  branchScopePlugin,
  crossBranch,
  crossBranchAggregate,
  forBranch,
  resolveScope,
  runAcrossBranches,
  runWithBranchScope,
  type BranchScopeFields,
  type BranchScopePluginOptions,
  type EffectiveScope,
} from '@/core/branchScope.js';

export {
  BaseRepository,
  toObjectId,
  withTransaction,
  type IdLike,
  type PaginatedResult,
  type PaginationInput,
  type PopulateInput,
  type ReadOptions,
  type ScopeOptions,
  type SessionOptions,
  type WriteOptions,
} from '@/core/BaseRepository.js';

export {
  buildListQuery,
  businessDayFilter,
  dateRangeFilter,
  listQuerySchema,
  type BuiltListQuery,
  type FilterableField,
  type FilterableType,
  type ListQueryInput,
  type QuerySpec,
} from '@/core/queryBuilder.js';
