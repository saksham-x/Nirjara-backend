import { Role } from '../../constants/enums.js';
import { Router } from 'express';

import { authenticate, authorize } from '../../middleware/auth.middleware.js';
import { authRateLimiter } from '../../middleware/rateLimit.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { authController } from './auth.controller.js';
import { loginSchema, registerSchema } from './auth.schema.js';

export const authRouter = Router();

authRouter.post(
  '/login',
  authRateLimiter,
  validate({ body: loginSchema }),
  authController.login,
);

authRouter.post('/refresh', authRateLimiter, authController.refresh);

authRouter.post('/logout', authController.logout);

authRouter.post('/logout-all', authenticate, authController.logoutAll);

authRouter.get('/me', authenticate, authController.me);

authRouter.post(
  '/users',
  authenticate,
  authorize(Role.ADMIN),
  validate({ body: registerSchema }),
  authController.register,
);
