import { Router } from 'express';

import {
  authenticate,
  optionalAuthenticate,
} from '../../middleware/auth.middleware.js';
import { writeRateLimiter } from '../../middleware/rateLimit.middleware.js';
import { idParamSchema, validate } from '../../middleware/validate.middleware.js';
import { blogController } from './blog.controller.js';
import {
  createBlogSchema,
  listBlogsQuerySchema,
  slugParamSchema,
  updateBlogSchema,
} from './blog.schema.js';

export const blogRouter = Router();

blogRouter.get(
  '/',
  optionalAuthenticate,
  validate({ query: listBlogsQuerySchema }),
  blogController.list,
);

blogRouter.get(
  '/slug/:slug',
  optionalAuthenticate,
  validate({ params: slugParamSchema }),
  blogController.getBySlug,
);

blogRouter.get(
  '/:id',
  optionalAuthenticate,
  validate({ params: idParamSchema }),
  blogController.getById,
);

blogRouter.post(
  '/',
  authenticate,
  writeRateLimiter,
  validate({ body: createBlogSchema }),
  blogController.create,
);

blogRouter.patch(
  '/:id',
  authenticate,
  writeRateLimiter,
  validate({ params: idParamSchema, body: updateBlogSchema }),
  blogController.update,
);

blogRouter.delete(
  '/:id',
  authenticate,
  writeRateLimiter,
  validate({ params: idParamSchema }),
  blogController.remove,
);
