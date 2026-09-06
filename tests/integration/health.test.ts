import type { Express } from 'express';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '@/app.js';

/**
 * The one integration test for B0.2: it exercises the real middleware stack
 * end to end — request id, security headers, compression, body parsing,
 * sanitising, routing and the error envelope — through the actual Express app.
 *
 * `/health` is the endpoint it hits because it is the only one that exists and
 * touches no database, which is deliberate: `createApp()` performs no I/O, so
 * this runs anywhere, including CI with no MongoDB.
 */
describe('the application', () => {
  let app: Express;

  beforeAll(() => {
    app = createApp();
  });

  describe('GET /health', () => {
    it('reports liveness in the standard envelope', async () => {
      const response = await request(app).get('/health').expect(200);

      expect(response.body).toMatchObject({
        success: true,
        data: {
          status: 'ok',
          env: 'test',
          uptimeSeconds: expect.any(Number) as number,
          timestamp: expect.any(String) as string,
        },
      });
    });

    it('echoes a request id so a caller can quote it in a support ticket', async () => {
      const response = await request(app).get('/health').expect(200);

      const header = response.headers['x-request-id'];
      expect(header).toEqual(expect.any(String));
      expect((response.body as { meta: { requestId: string } }).meta.requestId).toBe(header);
    });

    it('reuses a safe inbound request id so one trace spans services', async () => {
      const response = await request(app)
        .get('/health')
        .set('x-request-id', 'gateway-abc-123')
        .expect(200);

      expect(response.headers['x-request-id']).toBe('gateway-abc-123');
    });

    it('sets the helmet security headers', async () => {
      const response = await request(app).get('/health').expect(200);

      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(response.headers).not.toHaveProperty('x-powered-by');
      /* HSTS is production-only: pinning localhost to HTTPS in development
         breaks unrelated local work in a way that is hard to diagnose. */
      expect(response.headers).not.toHaveProperty('strict-transport-security');
    });

    it('is not rate limited, so a load balancer probe cannot exhaust a budget', async () => {
      const responses = await Promise.all(
        Array.from({ length: 25 }, () => request(app).get('/health')),
      );

      expect(responses.every((response) => response.status === 200)).toBe(true);
      expect(responses[0]?.headers).not.toHaveProperty('ratelimit');
    });
  });

  describe('GET /health/ready', () => {
    it('reports 503 in the error envelope when MongoDB is unreachable', async () => {
      /* Nothing connects to MongoDB in this suite, so readiness must fail —
         and it must fail as a normal, well-shaped answer rather than a 500. */
      const response = await request(app).get('/health/ready').expect(503);

      expect(response.body).toMatchObject({
        success: false,
        error: { code: 'NOT_READY' },
      });
    });
  });

  describe('404 handling', () => {
    it('returns the standard envelope for an unknown route', async () => {
      const response = await request(app).get('/nope').expect(404);

      expect(response.body).toMatchObject({
        success: false,
        error: { code: 'ROUTE_NOT_FOUND', message: 'Cannot GET /nope' },
      });
      expect(response.body).toHaveProperty('meta.requestId');
    });

    it('404s inside the admin namespace, with the namespace in the message', async () => {
      const response = await request(app).get('/api/admin/branches').expect(404);

      expect(response.body).toMatchObject({
        success: false,
        error: { code: 'ROUTE_NOT_FOUND', message: 'Cannot GET /api/admin/branches' },
      });
      /* Proves the request really passed through the namespace's own stack
         rather than falling through to the app-level handler. */
      expect(response.headers).toHaveProperty('ratelimit');
    });

    it('404s inside the public namespace under the strict rate limit tier', async () => {
      const response = await request(app).get('/api/public/bookings').expect(404);

      expect(response.body).toMatchObject({
        error: { code: 'ROUTE_NOT_FOUND', message: 'Cannot GET /api/public/bookings' },
      });
      expect(response.headers).toHaveProperty('ratelimit');
    });
  });

  describe('body handling', () => {
    it('reports malformed JSON as a 400, not a 500', async () => {
      const response = await request(app)
        .post('/api/admin/anything')
        .set('content-type', 'application/json')
        .send('{"broken":')
        .expect(400);

      expect(response.body).toMatchObject({
        success: false,
        error: { code: 'MALFORMED_BODY' },
      });
    });
  });
});
