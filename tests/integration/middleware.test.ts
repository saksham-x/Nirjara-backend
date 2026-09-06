import express, { type Express } from 'express';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { asyncHandler } from '@/core/async-handler.js';
import { errorHandler, notFoundHandler } from '@/core/error-handler.js';
import { sendSuccess } from '@/core/response.js';
import { createRateLimiter } from '@/middleware/rate-limit.js';
import { sanitizeRequest } from '@/middleware/sanitize.js';
import { jsonBodyParser } from '@/middleware/security.js';
import { validate, type ValidatedRequest, type ValidationSchemas } from '@/middleware/validate.js';

/**
 * These cover the parts of B0.2 that exist specifically because Express 5
 * changed the rules. They are integration tests rather than unit tests on
 * purpose: the claims being checked are about how Express itself behaves, and a
 * mocked `req` would happily agree with a wrong implementation.
 */

const listSchemas = {
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().min(1).optional(),
  }),
} satisfies ValidationSchemas;

const createSchemas = {
  params: z.object({ branchId: z.string().min(3) }),
  body: z.object({
    name: z.string().min(2),
    email: z.email(),
    visits: z.number().int().min(0).default(0),
  }),
} satisfies ValidationSchemas;

function buildTestApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(jsonBodyParser);
  app.use(sanitizeRequest);

  app.get(
    '/list',
    validate(listSchemas),
    asyncHandler(async (req: ValidatedRequest<typeof listSchemas>, res) => {
      /* If any of these were not properly typed this file would not compile,
         which is half the point of the test. `page` is a number here even
         though every query string value arrives as a string. */
      const { page, limit, search } = req.validated.query;
      sendSuccess(res, {
        page,
        limit,
        search: search ?? null,
        pageType: typeof page,
        rawPageType: typeof req.query.page,
      });
    }),
  );

  app.post(
    '/branches/:branchId/clients',
    validate(createSchemas),
    asyncHandler(async (req: ValidatedRequest<typeof createSchemas>, res) => {
      const { name, email, visits } = req.validated.body;
      sendSuccess(res, { branchId: req.validated.params.branchId, name, email, visits });
    }),
  );

  /* Echoes the body after sanitising, so a test can see exactly what survived. */
  app.post('/echo', (req, res) => {
    sendSuccess(res, req.body);
  });

  app.use('/limited', createRateLimiter({ windowMs: 60_000, limit: 3 }), (_req, res) => {
    sendSuccess(res, { ok: true });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe('validate()', () => {
  let app: Express;

  beforeAll(() => {
    app = buildTestApp();
  });

  it('coerces query values and applies defaults onto req.validated', async () => {
    const response = await request(app).get('/list?page=3&limit=50').expect(200);

    expect(response.body.data).toStrictEqual({
      page: 3,
      limit: 50,
      search: null,
      pageType: 'number',
      /* The raw query is untouched and still stringly typed — which is exactly
         why handlers must read from req.validated. */
      rawPageType: 'string',
    });
  });

  it('applies defaults when the query is absent entirely', async () => {
    const response = await request(app).get('/list').expect(200);
    expect(response.body.data).toMatchObject({ page: 1, limit: 20 });
  });

  it('drops undeclared query keys, so a bolted-on filter cannot reach a handler', async () => {
    const response = await request(app).get('/list?page=1&role=admin&$where=evil').expect(200);
    expect(response.body.data).not.toHaveProperty('role');
    expect(response.body.data).not.toHaveProperty('$where');
  });

  it('rejects bad query values with field-level details', async () => {
    const response = await request(app).get('/list?page=0').expect(400);

    expect(response.body).toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
    });
    expect(response.body.error.details.issues[0]).toMatchObject({
      source: 'query',
      path: 'page',
    });
    /* Prefixed with the source, because a query field and a body field can
       share a name. */
    expect(response.body.error.details.fieldErrors).toHaveProperty('query.page');
  });

  it('reports body errors under a bare field name, which is what forms bind to', async () => {
    const response = await request(app)
      .post('/branches/ktm-01/clients')
      .send({ name: 'x', email: 'not-an-email' })
      .expect(400);

    const { fieldErrors } = response.body.error.details;
    expect(fieldErrors).toHaveProperty('name');
    expect(fieldErrors).toHaveProperty('email');
    expect(fieldErrors.name[0]).toEqual(expect.any(String));
  });

  it('reports every source in one response instead of one per round trip', async () => {
    const response = await request(app)
      .post('/branches/xx/clients')
      .send({ name: 'x', email: 'nope' })
      .expect(400);

    const sources = new Set<string>(
      response.body.error.details.issues.map((issue: { source: string }) => issue.source),
    );
    expect(sources).toStrictEqual(new Set(['params', 'body']));
  });

  it('parses params and body together on a valid request', async () => {
    const response = await request(app)
      .post('/branches/ktm-01/clients')
      .send({ name: 'Sita Rai', email: 'sita@example.com' })
      .expect(200);

    expect(response.body.data).toStrictEqual({
      branchId: 'ktm-01',
      name: 'Sita Rai',
      email: 'sita@example.com',
      visits: 0,
    });
  });
});

describe('sanitizeRequest()', () => {
  let app: Express;

  beforeAll(() => {
    app = buildTestApp();
  });

  it('strips MongoDB operator keys from the body', async () => {
    const response = await request(app)
      .post('/echo')
      .send({ email: 'a@b.com', $where: 'this.password', password: { $ne: null } })
      .expect(200);

    expect(response.body.data).toStrictEqual({ email: 'a@b.com', password: {} });
  });

  it('strips dotted keys, which reach into nested fields', async () => {
    const response = await request(app)
      .post('/echo')
      .send({ name: 'ok', 'role.name': 'admin' })
      .expect(200);

    expect(response.body.data).toStrictEqual({ name: 'ok' });
  });

  it('strips prototype pollution keys that JSON.parse leaves as own properties', async () => {
    const response = await request(app)
      .post('/echo')
      .set('content-type', 'application/json')
      .send('{"name":"ok","__proto__":{"isAdmin":true},"constructor":{"x":1}}')
      .expect(200);

    expect(response.body.data).toStrictEqual({ name: 'ok' });
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
  });

  it('recurses into nested objects and arrays', async () => {
    const response = await request(app)
      .post('/echo')
      .send({
        items: [
          { sku: 'a', $set: 1 },
          { sku: 'b', nested: { ok: true, $gt: 5 } },
        ],
      })
      .expect(200);

    expect(response.body.data).toStrictEqual({
      items: [{ sku: 'a' }, { sku: 'b', nested: { ok: true } }],
    });
  });

  it('leaves legitimate values, including dotted strings, alone', async () => {
    const payload = { email: 'a.b@example.com', note: 'costs $50', amountPaisa: 5000 };
    const response = await request(app).post('/echo').send(payload).expect(200);
    expect(response.body.data).toStrictEqual(payload);
  });
});

describe('Express 5 request constraints', () => {
  it('req.query cannot be reassigned, which is why req.validated exists', () => {
    /* The reason express-mongo-sanitize and hpp are not used. Asserted rather
       than assumed, so that an Express upgrade which changes this is noticed
       here rather than in production. */
    const app = express();
    let outcome = 'not run';

    app.get('/probe', (req, res) => {
      try {
        (req as unknown as { query: unknown }).query = { replaced: true };
        outcome = 'assignable';
      } catch (error) {
        outcome = error instanceof TypeError ? 'throws-typeerror' : 'throws-other';
      }
      res.json({ outcome });
    });

    return request(app)
      .get('/probe?a=1')
      .expect(200)
      .then((response) => {
        expect(response.body.outcome).toBe('throws-typeerror');
      });
  });

  it('deleting a key from req.query is silently undone by the next read', async () => {
    /* The getter recomputes, so even in-place mutation is not an option. */
    const app = express();

    app.get('/probe', (req, res) => {
      const before = Object.keys(req.query);
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete req.query[before[0] ?? ''];
      res.json({ before, after: Object.keys(req.query) });
    });

    const response = await request(app).get('/probe?a=1&b=2').expect(200);
    expect(response.body.after).toStrictEqual(response.body.before);
  });

  it('parses query strings with the simple parser, so no operator object is built', async () => {
    /* Express 5 defaults `query parser` to 'simple', so `?a[$gt]=5` arrives as
       the flat string key "a[$gt]" rather than { a: { $gt: '5' } }. This is
       most of why query sanitising is unnecessary. */
    const app = express();
    app.get('/probe', (req, res) => {
      res.json({ parser: app.get('query parser'), query: req.query });
    });

    const response = await request(app).get('/probe?a[$gt]=5').expect(200);
    expect(response.body.parser).toBe('simple');
    expect(response.body.query).toStrictEqual({ 'a[$gt]': '5' });
  });
});

describe('rate limiting', () => {
  it('rejects through ApiError, so a 429 keeps the standard envelope', async () => {
    const app = buildTestApp();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await request(app).get('/limited').expect(200);
    }

    const blocked = await request(app).get('/limited').expect(429);

    expect(blocked.body).toMatchObject({
      success: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        details: { limit: 3, windowMs: 60_000 },
      },
    });
    expect(blocked.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.body).toHaveProperty('meta');
    expect(blocked.headers).toHaveProperty('ratelimit');
  });
});
