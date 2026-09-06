import { Router } from 'express';

import { adminRouter } from '@/routes/admin.routes.js';
import { publicRouter } from '@/routes/public.routes.js';

/** Mount point for the whole API. Health endpoints deliberately sit outside it. */
export const API_PREFIX = '/api';

/**
 * The API router, split into two namespaces with separate middleware stacks.
 *
 * Health endpoints are **not** mounted here. `/health` and `/health/ready` are
 * polled every few seconds by orchestrators and load balancers, and putting
 * them behind this router would mean a probe spending rate-limit budget and,
 * from B1, needing a credential — which is exactly how a deploy ends up in a
 * restart loop that has nothing to do with the application being unhealthy.
 */
export const apiRouter = Router();

apiRouter.use('/admin', adminRouter);
apiRouter.use('/public', publicRouter);

export { adminRouter, publicRouter };
