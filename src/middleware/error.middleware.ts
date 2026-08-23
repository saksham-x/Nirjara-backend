import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';

import { isProduction } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/AppError.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(AppError.notFound(`Route ${req.method} ${req.originalUrl} does not exist`));
};

/** MongoDB duplicate-key errors carry code 11000 and name the offending index. */
interface MongoServerLikeError extends Error {
  code?: number;
  keyPattern?: Record<string, unknown>;
  keyValue?: Record<string, unknown>;
}

const isDuplicateKeyError = (error: unknown): error is MongoServerLikeError =>
  error instanceof Error && (error as MongoServerLikeError).code === 11000;

const translateDuplicateKey = (error: MongoServerLikeError): AppError => {
  const fields = Object.keys(error.keyPattern ?? error.keyValue ?? {});
  const field = fields.length > 0 ? fields.join(', ') : 'field';

  return AppError.conflict(`A record with this ${field} already exists`);
};

const translateMongooseValidation = (error: mongoose.Error.ValidationError): AppError =>
  AppError.validation(
    'The request did not pass validation',
    Object.values(error.errors).map((issue) => ({
      field: issue.path,
      message: issue.message,
    })),
  );

const normalise = (error: unknown): AppError => {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return AppError.validation(
      'The request did not pass validation',
      error.issues.map((issue) => ({
        field: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    );
  }

  if (isDuplicateKeyError(error)) {
    return translateDuplicateKey(error);
  }

  if (error instanceof mongoose.Error.ValidationError) {
    return translateMongooseValidation(error);
  }

  // A malformed ObjectId reaching a query means the resource cannot exist.
  if (error instanceof mongoose.Error.CastError) {
    return AppError.notFound('The requested record does not exist');
  }

  if (error instanceof mongoose.Error.DocumentNotFoundError) {
    return AppError.notFound('The requested record does not exist');
  }

  // Raised when the driver cannot reach the server within its selection window.
  if (error instanceof mongoose.Error.MongooseServerSelectionError) {
    return AppError.serviceUnavailable('The database is currently unreachable');
  }

  if (error instanceof SyntaxError && 'body' in error) {
    return AppError.badRequest('Request body is not valid JSON');
  }

  return AppError.internal();
};

export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  const appError = normalise(error);

  const context = {
    requestId: req.id,
    method: req.method,
    path: req.originalUrl,
    statusCode: appError.statusCode,
    code: appError.code,
  };

  if (appError.statusCode >= 500) {
    logger.error({ ...context, err: error }, 'Unhandled error');
  } else {
    logger.warn({ ...context, message: appError.message }, 'Request rejected');
  }

  res.status(appError.statusCode).json({
    success: false,
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.issues ? { issues: appError.issues } : {}),
      ...(isProduction || appError.statusCode < 500
        ? {}
        : { stack: error instanceof Error ? error.stack : undefined }),
    },
  });
};
