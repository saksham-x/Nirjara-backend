import type { Role } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { prisma } from '../config/prisma.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { verifyAccessToken } from '../utils/tokens.js';

const extractBearerToken = (header: string | undefined): string | null => {
  if (!header) return null;

  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return null;

  return token;
};

export const authenticate: RequestHandler = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    throw AppError.unauthorized('Authentication required');
  }

  const payload = await verifyAccessToken(token);

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { id: true, email: true, role: true, isActive: true },
  });

  if (!user || !user.isActive) {
    throw AppError.unauthorized('Account is no longer active');
  }

  req.user = { id: user.id, email: user.email, role: user.role };
  next();
});

export const authorize =
  (...roles: Role[]): RequestHandler =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      next(AppError.unauthorized('Authentication required'));
      return;
    }

    if (roles.length > 0 && !roles.includes(req.user.role)) {
      next(AppError.forbidden('Your role does not permit this action'));
      return;
    }

    next();
  };

export const requireUser = (req: Request): Express.AuthenticatedUser => {
  if (!req.user) {
    throw AppError.unauthorized('Authentication required');
  }
  return req.user;
};

export const optionalAuthenticate: RequestHandler = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) return next();

  try {
    const payload = await verifyAccessToken(token);
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, role: true, isActive: true },
    });

    if (user?.isActive) {
      req.user = { id: user.id, email: user.email, role: user.role };
    }
  } catch {
    void 0;
  }

  next();
});
