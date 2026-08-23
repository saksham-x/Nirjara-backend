import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Types } from 'mongoose';

import type { Role } from '../constants/enums.js';
import { UserModel } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { verifyAccessToken } from '../utils/tokens.js';

const extractBearerToken = (header: string | undefined): string | null => {
  if (!header) return null;

  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return null;

  return token;
};

interface ActiveUser {
  id: string;
  email: string;
  role: Role;
}

/** Re-reads the user on every request so a deactivation takes effect at once. */
const loadActiveUser = async (userId: string): Promise<ActiveUser | null> => {
  if (!Types.ObjectId.isValid(userId)) return null;

  const user = await UserModel.findById(userId)
    .select({ email: 1, role: 1, isActive: 1 })
    .lean()
    .exec();

  if (!user || !user.isActive) return null;

  return { id: user._id.toString(), email: user.email, role: user.role };
};

export const authenticate: RequestHandler = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    throw AppError.unauthorized('Authentication required');
  }

  const payload = await verifyAccessToken(token);
  const user = await loadActiveUser(payload.sub);

  if (!user) {
    throw AppError.unauthorized('Account is no longer active');
  }

  req.user = user;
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
    const user = await loadActiveUser(payload.sub);

    if (user) {
      req.user = user;
    }
  } catch {
    void 0;
  }

  next();
});
