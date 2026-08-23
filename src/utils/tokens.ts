import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { SignJWT, jwtVerify } from 'jose';
import type { Role } from '../constants/enums.js';

import { env } from '../config/env.js';
import { AppError } from './AppError.js';

const accessSecret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);

const ISSUER = 'nirjara-backend';
const AUDIENCE = 'nirjara-app';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
}

export const signAccessToken = async (payload: AccessTokenPayload): Promise<string> =>
  new SignJWT({ email: payload.email, role: payload.role })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(payload.sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(env.JWT_ACCESS_TTL)
    .sign(accessSecret);

export const verifyAccessToken = async (token: string): Promise<AccessTokenPayload> => {
  try {
    const { payload } = await jwtVerify(token, accessSecret, {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'],
    });

    if (!payload.sub || typeof payload.email !== 'string' || typeof payload.role !== 'string') {
      throw AppError.unauthorized('Malformed token payload');
    }

    return {
      sub: payload.sub,
      email: payload.email,
      role: payload.role as Role,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw AppError.unauthorized('Invalid or expired token');
  }
};

export const generateRefreshToken = (): { token: string; tokenHash: string } => {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token) };
};

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export const safeCompare = (a: string, b: string): boolean => {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
};

export const refreshTokenExpiry = (): Date =>
  new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000);
