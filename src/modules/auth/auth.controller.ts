import type { CookieOptions, Request, Response } from 'express';

import { isProduction } from '../../config/env.js';
import { requireUser } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendNoContent, sendSuccess } from '../../utils/response.js';
import { authService } from './auth.service.js';

const REFRESH_COOKIE = 'nirjara_refresh';

const refreshCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? 'strict' : 'lax',
  path: '/api/v1/auth',
  maxAge: 7 * 24 * 60 * 60 * 1000,
});

export const authController = {
  register: asyncHandler(async (req: Request, res: Response) => {
    const user = await authService.register(req.body);

    sendSuccess(res, user, 201);
  }),

  login: asyncHandler(async (req: Request, res: Response) => {
    const { user, accessToken, refreshToken } = await authService.login(req.body);

    res.cookie(REFRESH_COOKIE, refreshToken, refreshCookieOptions());
    sendSuccess(res, { user, accessToken });
  }),

  refresh: asyncHandler(async (req: Request, res: Response) => {
    const presented = (req.cookies as Record<string, string | undefined>)[REFRESH_COOKIE];
    const { user, accessToken, refreshToken } = await authService.refresh(presented ?? '');

    res.cookie(REFRESH_COOKIE, refreshToken, refreshCookieOptions());
    sendSuccess(res, { user, accessToken });
  }),

  logout: asyncHandler(async (req: Request, res: Response) => {
    const presented = (req.cookies as Record<string, string | undefined>)[REFRESH_COOKIE];
    await authService.logout(presented);

    res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions(), maxAge: undefined });
    sendNoContent(res);
  }),

  logoutAll: asyncHandler(async (req: Request, res: Response) => {
    const user = requireUser(req);
    await authService.logoutAll(user.id);

    res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions(), maxAge: undefined });
    sendNoContent(res);
  }),

  me: asyncHandler(async (req: Request, res: Response) => {
    const user = requireUser(req);

    sendSuccess(res, await authService.me(user.id));
  }),
};
