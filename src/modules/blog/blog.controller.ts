import type { Request, Response } from 'express';

import { requireUser } from '../../middleware/auth.middleware.js';
import { getValidatedQuery } from '../../middleware/validate.middleware.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendNoContent, sendSuccess } from '../../utils/response.js';
import { listBlogsQuerySchema } from './blog.schema.js';
import { blogService, type Caller } from './blog.service.js';

const callerFrom = (req: Request): Caller | undefined =>
  req.user ? { id: req.user.id, role: req.user.role } : undefined;

export const blogController = {
  list: asyncHandler(async (req: Request, res: Response) => {
    const query = getValidatedQuery(req, listBlogsQuerySchema);
    const { blogs, meta } = await blogService.list(query, callerFrom(req));

    sendSuccess(res, blogs, 200, meta);
  }),

  getById: asyncHandler(async (req: Request, res: Response) => {
    const blog = await blogService.getById(req.params.id as string, callerFrom(req));

    sendSuccess(res, blog);
  }),

  getBySlug: asyncHandler(async (req: Request, res: Response) => {
    const blog = await blogService.getBySlug(req.params.slug as string, callerFrom(req));

    sendSuccess(res, blog);
  }),

  create: asyncHandler(async (req: Request, res: Response) => {
    const user = requireUser(req);
    const blog = await blogService.create(req.body, { id: user.id, role: user.role });

    sendSuccess(res, blog, 201);
  }),

  update: asyncHandler(async (req: Request, res: Response) => {
    const user = requireUser(req);
    const blog = await blogService.update(req.params.id as string, req.body, {
      id: user.id,
      role: user.role,
    });

    sendSuccess(res, blog);
  }),

  remove: asyncHandler(async (req: Request, res: Response) => {
    const user = requireUser(req);
    await blogService.remove(req.params.id as string, { id: user.id, role: user.role });

    sendNoContent(res);
  }),
};
