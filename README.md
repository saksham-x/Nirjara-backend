# Nirjara Backend — TypeScript

A security-first REST API for the Nirjara Beauty platform.
**TypeScript · Express 5 · Prisma · PostgreSQL · Zod · Argon2id**

This is a rebuild of the original JavaScript/MongoDB backend, structured so that
security is a property of the architecture rather than something remembered per
route.

---

## Quick start

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
#    then edit .env — at minimum, set DATABASE_URL and two distinct JWT secrets.
#    Generate secrets with:  openssl rand -base64 48

# 3. Start PostgreSQL (Docker route)
docker compose up -d

# 4. Create the schema
npm run db:migrate

# 5. Create the first admin + sample posts
SEED_ADMIN_PASSWORD="ChangeThisPassword1" npm run db:seed

# 6. Run
npm run dev
```

The API is then at `http://localhost:5000`, health at `/api/v1/health`.

### Using a locally installed PostgreSQL instead of Docker

```sql
CREATE ROLE nirjara WITH LOGIN PASSWORD 'nirjara_dev_password';
CREATE DATABASE nirjara OWNER nirjara;
CREATE DATABASE nirjara_test OWNER nirjara;
```

Then point `DATABASE_URL` at it.

---

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Watch mode via tsx |
| `npm run build` | Compile to `dist/` |
| `npm start` | Run the compiled build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` / `lint:fix` | ESLint |
| `npm run format` | Prettier |
| `npm test` | Vitest integration suite |
| `npm run db:migrate` | Create/apply a dev migration |
| `npm run db:deploy` | Apply migrations in production |
| `npm run db:studio` | Prisma Studio GUI |
| `npm run db:seed` | Seed admin + sample content |
| `npm run db:reset` | Drop, re-migrate, re-seed |

---

## Folder structure

```
backend/
├── prisma/
│   ├── schema.prisma          # Data model, enums, indexes
│   ├── migrations/            # Version-controlled SQL history
│   └── seed.ts                # First admin + sample posts
├── src/
│   ├── server.ts              # Entry: DB connect, listen, graceful shutdown
│   ├── app.ts                 # Express assembly — middleware order lives here
│   ├── config/
│   │   ├── env.ts             # Zod-validated environment, fails fast
│   │   ├── logger.ts          # Pino, with credential redaction
│   │   └── prisma.ts          # PrismaClient singleton
│   ├── middleware/
│   │   ├── auth.middleware.ts         # authenticate / authorize / optionalAuthenticate
│   │   ├── validate.middleware.ts     # Zod request validation
│   │   ├── rateLimit.middleware.ts    # Global, auth and write tiers
│   │   ├── requestContext.middleware.ts # Request id + HTTP logging
│   │   └── error.middleware.ts        # Central error translation
│   ├── modules/
│   │   ├── auth/              # routes → controller → service
│   │   └── blog/              # routes → controller → service → repository
│   ├── routes/index.ts        # /api/v1 aggregation + health
│   ├── types/express.d.ts     # req.user augmentation
│   └── utils/                 # AppError, tokens, password, slug, response
└── tests/                     # Vitest + supertest integration tests
```

### Why this shape

**Feature modules, not type folders.** Everything about blogs lives in
`modules/blog`. Adding services, bookings or products means adding one folder,
not editing five. Contrast the previous backend, where a single feature was
smeared across `models/`, `routes/` and `controllers/`.

**Four layers with one direction of dependency.**

```
routes  →  controller  →  service  →  repository  →  Prisma
```

- **routes** — the security contract: which middleware guards what.
- **controller** — HTTP only. Read validated input, call service, shape response.
- **service** — business rules. Knows nothing about `req`/`res`, so it is testable.
- **repository** — the only place Prisma appears for a given model.

A rule worth keeping: if a controller contains an `if` about business meaning,
it belongs in the service.

---

## Security

Each item below is enforced by the framework, not by remembering to do it.

| Control | Implementation |
|---|---|
| **No open registration** | `POST /auth/users` requires an authenticated ADMIN. The first admin comes from the seed script. |
| **Password hashing** | Argon2id at OWASP-recommended parameters (19 MiB, t=2, p=1). |
| **Access tokens** | Short-lived (15 min) HS256 JWTs with issuer and audience claims, verified on every request. |
| **Refresh tokens** | Opaque 256-bit random values — not JWTs — stored as SHA-256 hashes, delivered in an httpOnly `sameSite` cookie scoped to `/api/v1/auth`. |
| **Refresh rotation + reuse detection** | Every refresh invalidates the old token. Replaying a spent token revokes the user's entire token family. |
| **Live authorization** | `authenticate` re-reads the user, so deactivating an account takes effect immediately rather than at token expiry. |
| **Input validation** | Zod schemas on body, query and params. `.strict()` rejects unknown keys, which closes mass assignment. |
| **Ownership checks** | An EDITOR may only modify posts they authored; ADMIN may modify any. |
| **Enumeration resistance** | Login hashes a dummy password when the account is missing, so timing does not reveal registration. Unpublished posts return 404, not 403. |
| **Security headers** | Helmet with a restrictive CSP, `frameAncestors: none`, no-referrer, and HSTS in production. |
| **CORS** | Explicit origin allowlist from env; wildcard is rejected outright in production. |
| **Rate limiting** | Three tiers — global, strict on auth (successful requests not counted), and a write tier. |
| **Body size limits** | 1 MB cap on JSON and urlencoded payloads. |
| **SQL injection** | Prisma parameterises everything; no string-built SQL anywhere. |
| **Error hygiene** | Only `AppError` messages reach clients. Everything else is logged in full and answered with a generic 500 — no stack traces, no constraint names. |
| **Log hygiene** | Pino redacts `authorization`, `cookie`, `set-cookie`, and any `password`/`token` field. |
| **Fail-fast config** | A missing or weak secret stops the process at boot instead of at first request. |
| **Proxy awareness** | `trust proxy` is set, so rate limiting sees real client IPs behind Render/Railway. |

---

## API

Base URL: `/api/v1`. Every response uses one envelope.

```json
{ "success": true, "data": { }, "meta": { } }

{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "…", "issues": [] } }
```

### Auth

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/auth/login` | Public *(throttled)* | Returns `accessToken` + sets refresh cookie |
| POST | `/auth/refresh` | Refresh cookie | Rotates the pair |
| POST | `/auth/logout` | Public | Revokes the presented refresh token |
| POST | `/auth/logout-all` | Authenticated | Revokes every session for the user |
| GET | `/auth/me` | Authenticated | Current user profile |
| POST | `/auth/users` | **ADMIN** | Provision a new admin or editor |

### Blogs

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/blogs` | Public *(auth-aware)* | Paginated, filterable list |
| GET | `/blogs/:id` | Public *(auth-aware)* | One post by UUID |
| GET | `/blogs/slug/:slug` | Public *(auth-aware)* | One post by slug, increments views |
| POST | `/blogs` | Authenticated | Create |
| PATCH | `/blogs/:id` | Author or ADMIN | Partial update |
| DELETE | `/blogs/:id` | Author or ADMIN | Delete |

**Auth-aware reads** mean anonymous callers see `PUBLISHED` posts only, an
EDITOR additionally sees their own drafts, and an ADMIN sees everything —
through the same endpoint.

**List query parameters**

| Param | Type | Default | Notes |
|---|---|---|---|
| `page` | int ≥ 1 | 1 | |
| `limit` | int 1–100 | 10 | Hard ceiling of 100 |
| `status` | `DRAFT` \| `PUBLISHED` \| `ARCHIVED` | — | Only within what you may see |
| `category` | string | — | Case-insensitive exact match |
| `tag` | string | — | Array membership |
| `search` | string | — | Case-insensitive across title, excerpt, content |
| `sortBy` | `createdAt` \| `publishedAt` \| `title` \| `viewCount` | `publishedAt` | |
| `sortOrder` | `asc` \| `desc` | `desc` | |

Unknown query parameters are rejected with 422 rather than ignored.

### Example

```bash
# Log in
curl -X POST http://localhost:5000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@nirjarabeauty.com","password":"ChangeThisPassword1"}'

# Create a post
curl -X POST http://localhost:5000/api/v1/blogs \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
        "title": "Monsoon Hair Care",
        "excerpt": "How Kathmandu humidity changes your routine.",
        "content": "Humidity does not damage hair on its own …",
        "category": "Hair Care",
        "tags": ["hair", "monsoon"],
        "status": "PUBLISHED"
      }'

# Public list
curl 'http://localhost:5000/api/v1/blogs?page=1&limit=5&search=hair'
```

---

## Testing

```bash
createdb nirjara_test          # or use the Docker container
npm test
```

The suite runs against a real database and a real Express app via supertest —
validation, authorization and slug collisions live in the seams between layers,
which is exactly what mocks would hide. Test users are namespaced to
`@nirjara.test` and removed afterwards.

---

## Deployment

```bash
npm ci
npm run build
npm run db:deploy      # never `migrate dev` in production
npm start
```

Required in the production environment:

- `NODE_ENV=production`
- `DATABASE_URL` with SSL
- `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` — distinct, 32+ chars, from a secret manager
- `CORS_ORIGINS` — the real frontend origins, never `*`

`NODE_ENV=production` also switches cookies to `secure` + `sameSite=strict`,
enables HSTS, drops stack traces from responses, and switches logs to JSON.

---

## Adding a feature module

1. Add the model to `prisma/schema.prisma`, run `npm run db:migrate`.
2. Create `src/modules/<name>/` with `.schema.ts`, `.repository.ts`,
   `.service.ts`, `.controller.ts`, `.routes.ts`.
3. Mount it in `src/routes/index.ts`.
4. Add tests in `tests/`.

The blog module is the reference implementation — copy its shape.
