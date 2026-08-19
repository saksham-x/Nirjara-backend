import { Prisma } from '@prisma/client';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

import { isProduction } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/AppError.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(AppError.notFound(`Route ${req.method} ${req.originalUrl} does not exist`));
};

const translatePrismaError = (error: Prisma.PrismaClientKnownRequestError): AppError => {
  switch (error.code) {
    case 'P2002': {
      const target = error.meta?.['target'];
      const field = Array.isArray(target) ? target.join(', ') : 'field';
      return AppError.conflict(`A record with this ${field} already exists`);
    }
    case 'P2025':
      return AppError.notFound('The requested record does not exist');
    case 'P2003':
      return AppError.badRequest('Related record does not exist');
    case 'P2014':
      return AppError.badRequest('This change would break a required relation');
    default:
      return AppError.internal();
  }
};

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

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return translatePrismaError(error);
  }

  if (error instanceof Prisma.PrismaClientValidationError) {
    return AppError.badRequest('Malformed database query');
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
