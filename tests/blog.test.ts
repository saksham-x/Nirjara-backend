import { BlogStatus, PrismaClient, Role } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { hashPassword } from '../src/utils/password.js';

const prisma = new PrismaClient();
const app = createApp();

const ADMIN = { email: 'test-admin@nirjara.test', password: 'TestPassword123' };
const EDITOR = { email: 'test-editor@nirjara.test', password: 'TestPassword123' };

let adminToken: string;
let editorToken: string;
let editorId: string;

const login = async (credentials: { email: string; password: string }): Promise<string> => {
  const response = await request(app).post('/api/v1/auth/login').send(credentials).expect(200);
  return response.body.data.accessToken as string;
};

const cleanup = async (): Promise<void> => {
  await prisma.blog.deleteMany({ where: { author: { email: { endsWith: '@nirjara.test' } } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@nirjara.test' } } });
};

beforeAll(async () => {
  await cleanup();

  await prisma.user.create({
    data: {
      email: ADMIN.email,
      name: 'Test Admin',
      passwordHash: await hashPassword(ADMIN.password),
      role: Role.ADMIN,
    },
  });

  const editor = await prisma.user.create({
    data: {
      email: EDITOR.email,
      name: 'Test Editor',
      passwordHash: await hashPassword(EDITOR.password),
      role: Role.EDITOR,
    },
  });

  editorId = editor.id;
  adminToken = await login(ADMIN);
  editorToken = await login(EDITOR);
});

afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

const validPost = {
  title: 'A Test Post About Hair Care',
  excerpt: 'An excerpt long enough to satisfy the validation rules for this field.',
  content:
    'Body content that comfortably exceeds the twenty character minimum required by the schema.',
  category: 'Hair Care',
  tags: ['test'],
};

const bearer = (token: string): string => 'Bearer ' + token;

describe('POST /api/v1/blogs', () => {
  it('rejects an unauthenticated request', async () => {
    const response = await request(app).post('/api/v1/blogs').send(validPost).expect(401);

    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects a payload that fails validation', async () => {
    const response = await request(app)
      .post('/api/v1/blogs')
      .set('Authorization', bearer(editorToken))
      .send({ ...validPost, title: 'no' })
      .expect(422);

    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.issues[0].field).toBe('title');
  });

  it('refuses unknown fields instead of persisting them', async () => {
    const response = await request(app)
      .post('/api/v1/blogs')
      .set('Authorization', bearer(editorToken))
      .send({ ...validPost, viewCount: 99999, authorId: 'someone-else' })
      .expect(422);

    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('creates a draft and generates a slug', async () => {
    const response = await request(app)
      .post('/api/v1/blogs')
      .set('Authorization', bearer(editorToken))
      .send(validPost)
      .expect(201);

    expect(response.body.data.slug).toBe('a-test-post-about-hair-care');
    expect(response.body.data.status).toBe(BlogStatus.DRAFT);
    expect(response.body.data.authorId).toBe(editorId);
    expect(response.body.data.readMinutes).toBeGreaterThan(0);
  });

  it('deduplicates a colliding slug', async () => {
    const response = await request(app)
      .post('/api/v1/blogs')
      .set('Authorization', bearer(editorToken))
      .send(validPost)
      .expect(201);

    expect(response.body.data.slug).toBe('a-test-post-about-hair-care-2');
  });
});

describe('GET /api/v1/blogs', () => {
  it('hides drafts from anonymous callers', async () => {
    const response = await request(app).get('/api/v1/blogs').expect(200);

    const statuses = response.body.data.map((blog: { status: string }) => blog.status);
    expect(statuses.every((status: string) => status === BlogStatus.PUBLISHED)).toBe(true);
    expect(response.body.meta).toHaveProperty('totalPages');
  });

  it('shows an editor their own drafts', async () => {
    const response = await request(app)
      .get('/api/v1/blogs')
      .set('Authorization', bearer(editorToken))
      .expect(200);

    const mine = response.body.data.filter(
      (blog: { authorId: string }) => blog.authorId === editorId,
    );

    expect(mine.length).toBeGreaterThan(0);
  });

  it('rejects an unknown query parameter', async () => {
    await request(app).get('/api/v1/blogs?limit=10&bogus=1').expect(422);
  });
});

describe('PATCH and DELETE /api/v1/blogs/:id', () => {
  it('stops an editor modifying another author post', async () => {
    const created = await request(app)
      .post('/api/v1/blogs')
      .set('Authorization', bearer(adminToken))
      .send({ ...validPost, title: 'An Admin Owned Post' })
      .expect(201);

    const response = await request(app)
      .patch('/api/v1/blogs/' + created.body.data.id)
      .set('Authorization', bearer(editorToken))
      .send({ title: 'Hijacked Title Attempt' })
      .expect(403);

    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('stamps publishedAt on the first publish', async () => {
    const created = await request(app)
      .post('/api/v1/blogs')
      .set('Authorization', bearer(editorToken))
      .send({ ...validPost, title: 'A Post To Publish' })
      .expect(201);

    expect(created.body.data.publishedAt).toBeNull();

    const updated = await request(app)
      .patch('/api/v1/blogs/' + created.body.data.id)
      .set('Authorization', bearer(editorToken))
      .send({ status: BlogStatus.PUBLISHED })
      .expect(200);

    expect(updated.body.data.publishedAt).not.toBeNull();
  });

  it('returns 404 for a well-formed but unknown id', async () => {
    await request(app)
      .patch('/api/v1/blogs/00000000-0000-4000-8000-000000000000')
      .set('Authorization', bearer(adminToken))
      .send({ title: 'Does Not Matter' })
      .expect(404);
  });

  it('rejects a malformed id before touching the database', async () => {
    await request(app)
      .delete('/api/v1/blogs/not-a-uuid')
      .set('Authorization', bearer(adminToken))
      .expect(422);
  });

  it('lets an admin delete any post', async () => {
    const created = await request(app)
      .post('/api/v1/blogs')
      .set('Authorization', bearer(editorToken))
      .send({ ...validPost, title: 'A Post To Delete' })
      .expect(201);

    await request(app)
      .delete('/api/v1/blogs/' + created.body.data.id)
      .set('Authorization', bearer(adminToken))
      .expect(204);

    await request(app)
      .get('/api/v1/blogs/' + created.body.data.id)
      .expect(404);
  });
});
