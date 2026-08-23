# Nirjara Backend — TypeScript

A security-first REST API for the Nirjara Beauty platform.
**TypeScript · Express 5 · Mongoose · MongoDB · Zod · Argon2id**

This is a rebuild of the original JavaScript backend, structured so that
security is a property of the architecture rather than something remembered per
route.

---

## Tech stack

| Layer | Choice | Version | Why |
|---|---|---|---|
| Language | TypeScript | 5.9 | `strict`, `noUncheckedIndexedAccess`, ESM (`NodeNext`) |
| Runtime | Node.js | ≥ 20.12 | Uses the built-in `process.loadEnvFile`, so no `dotenv` |
| Framework | Express | 5.2 | Async errors propagate to the error handler natively |
| Database | MongoDB | 8.x | Standalone is fine — no replica set needed |
| ODM | Mongoose | 8.24 | Schema-level casting is what blocks operator injection |
| Validation | Zod | 3.25 | One schema validates the request and types the handler |
| Passwords | Argon2id | 0.41 | OWASP parameters (19 MiB, t=2, p=1) |
| Tokens | jose | 5.10 | HS256 JWTs with issuer/audience claims |
| Logging | Pino + pino-http | 9.14 | Structured JSON, credential redaction |
| Tests | Vitest + Supertest | 3.2 / 7.2 | Real HTTP against a real database |

---

## Packages

### Runtime dependencies

| Package | Version | Role |
|---|---|---|
| `express` | 5.2.1 | HTTP framework |
| `mongoose` | 8.24.4 | MongoDB ODM — schemas, casting, indexes |
| `zod` | 3.25.76 | Request and environment validation |
| `argon2` | 0.41.1 | Password hashing |
| `jose` | 5.10.0 | JWT signing and verification |
| `helmet` | 8.3.0 | Security headers + CSP |
| `cors` | 2.8.6 | Origin allowlist |
| `express-rate-limit` | 7.5.1 | Global / auth / write throttling |
| `cookie-parser` | 1.4.7 | Reads the httpOnly refresh cookie |
| `compression` | 1.8.1 | gzip responses |
| `pino` | 9.14.0 | Structured logger |
| `pino-http` | 10.5.0 | Per-request logging with request ids |

### Development dependencies

| Package | Version | Role |
|---|---|---|
| `typescript` | 5.9.3 | Compiler |
| `tsx` | 4.23.12 | Runs TypeScript directly — dev watch, seed, scripts |
| `vitest` | 3.2.7 | Test runner |
| `supertest` | 7.2.2 | HTTP assertions against the Express app |
| `eslint` + `@typescript-eslint/*` | 9.39 / 8.67 | Type-aware linting |
| `prettier` | 3.9.6 | Formatting |
| `pino-pretty` | 13.1.3 | Readable dev logs |
| `@types/*` | — | Type definitions for node, express, cors, and friends |

Deliberately absent: `dotenv` (Node loads `.env` itself), and any MongoDB
sanitiser package — Mongoose's schema casting already rejects an object where a
string is declared.

---

## Quick start

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
#    then edit .env — at minimum, set MONGODB_URI and two distinct JWT secrets.
#    Generate secrets with:  openssl rand -base64 48

# 3. Make sure MongoDB is running
#    A local MongoDB Community Server on 27017 is enough — the same one
#    MongoDB Compass connects to. No replica set required.
#    No MongoDB installed? Use the container instead:  docker compose up -d

# 4. Create the first admin + sample posts (collections and indexes are
#    created automatically on first write)
SEED_ADMIN_PASSWORD="ChangeThisPassword1" npm run db:seed

# 5. Run
npm run dev
```

The API is then at `http://localhost:5000`, health at `/api/v1/health`.

### Connecting to MongoDB

```bash
# Local MongoDB Community Server (the default)
MONGODB_URI="mongodb://127.0.0.1:27017/nirjara"

# MongoDB Atlas
MONGODB_URI="mongodb+srv://user:password@cluster.mongodb.net/nirjara"
```

The `nirjara` database and its collections are created on the first write, so
there is nothing to create by hand. Browse them in MongoDB Compass by
connecting to the same URI.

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
| `npm run db:seed` | Seed admin + sample content |
| `npm run db:indexes` | Build every declared index (run on deploy) |

---

## Folder structure

```
backend/
├── src/
│   ├── server.ts                        # Entry: connect, sync indexes, listen, graceful shutdown
│   ├── app.ts                           # Express assembly — middleware order lives here
│   │
│   ├── config/
│   │   ├── env.ts                       # Zod-validated environment, exits on invalid config
│   │   ├── database.ts                  # Mongoose connection, health ping, disconnect
│   │   └── logger.ts                    # Pino, with credential redaction
│   │
│   ├── constants/
│   │   └── enums.ts                     # Role, BlogStatus — values and types in one place
│   │
│   ├── models/                          # Mongoose schemas (the only place fields are declared)
│   │   ├── user.model.ts                # email, passwordHash (select:false), name, role, isActive
│   │   ├── refreshToken.model.ts        # tokenHash, user ref, expiresAt (TTL), revokedAt
│   │   ├── blog.model.ts                # title, slug, content, tags, status, author ref …
│   │   └── index.ts                     # Barrel — import models from here
│   │
│   ├── db/
│   │   ├── indexes.ts                   # syncAllIndexes() — shared by server, seed and script
│   │   ├── seed.ts                      # First admin + sample posts
│   │   └── syncIndexes.ts               # Standalone index build for deploys
│   │
│   ├── middleware/
│   │   ├── auth.middleware.ts           # authenticate / authorize / optionalAuthenticate
│   │   ├── validate.middleware.ts       # Zod validation + objectIdSchema
│   │   ├── rateLimit.middleware.ts      # Global, auth and write tiers
│   │   ├── requestContext.middleware.ts # Request id + HTTP logging
│   │   └── error.middleware.ts          # Central error translation
│   │
│   ├── modules/
│   │   ├── auth/
│   │   │   ├── auth.routes.ts           # Which middleware guards what
│   │   │   ├── auth.controller.ts       # HTTP in, HTTP out
│   │   │   ├── auth.service.ts          # Login, rotation, reuse detection
│   │   │   └── auth.schema.ts           # Zod: register, login
│   │   └── blog/
│   │       ├── blog.routes.ts
│   │       ├── blog.controller.ts
│   │       ├── blog.service.ts          # Visibility, ownership, publish rules
│   │       ├── blog.repository.ts       # The only file with blog queries in it
│   │       └── blog.schema.ts           # Zod: create, update, list query
│   │
│   ├── routes/
│   │   └── index.ts                     # /api/v1 aggregation + /health
│   │
│   ├── types/
│   │   └── express.d.ts                 # req.user / req.id augmentation
│   │
│   └── utils/
│       ├── AppError.ts                  # Typed operational errors → status + code
│       ├── asyncHandler.ts              # Forwards async rejections to the error handler
│       ├── password.ts                  # Argon2id hash / verify
│       ├── tokens.ts                    # JWT sign/verify, refresh token generation
│       ├── slug.ts                      # slugify, uniqueSlug, estimateReadMinutes
│       ├── regex.ts                     # escapeRegex — sanitises $regex input
│       └── response.ts                  # sendSuccess / sendNoContent / pagination meta
│
├── tests/
│   ├── setup.ts                         # Test env vars, points at nirjara_test
│   └── blog.test.ts                     # 13 integration tests over real HTTP
│
├── .env / .env.example                  # MONGODB_URI, JWT secrets, CORS, rate limits
├── docker-compose.yml                   # Optional MongoDB container
├── eslint.config.js                     # Flat config, type-aware rules
├── tsconfig.json                        # Strict; tsconfig.build.json emits dist/
└── vitest.config.ts                     # Sequential forks, 20s timeout
```

### Why this shape

**Feature modules, not type folders.** Everything about blogs lives in
`modules/blog`. Adding services, bookings or products means adding one folder,
not editing five. Contrast the previous backend, where a single feature was
smeared across `models/`, `routes/` and `controllers/`.

**Four layers with one direction of dependency.**

```
routes  →  controller  →  service  →  repository  →  Mongoose
```

- **routes** — the security contract: which middleware guards what.
- **controller** — HTTP only. Read validated input, call service, shape response.
- **service** — business rules. Knows nothing about `req`/`res`, so it is testable.
- **repository** — the only place Mongoose queries appear for a given model.

A rule worth keeping: if a controller contains an `if` about business meaning,
it belongs in the service.

---

## Data model

Three collections in the `nirjara` database. Fields are declared once, in
`src/models/` — there is no separate schema file to keep in step.

### `users`

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | Exposed to clients as `id` |
| `email` | string | **Unique**, lowercased, trimmed |
| `passwordHash` | string | Argon2id. `select: false` — never returned unless asked for |
| `name` | string | |
| `role` | `ADMIN` \| `EDITOR` | Defaults to `EDITOR` |
| `isActive` | boolean | Defaults to `true`; `false` locks the account out immediately |
| `createdAt` / `updatedAt` | Date | Automatic |

### `refresh_tokens`

| Field | Type | Notes |
|---|---|---|
| `tokenHash` | string | **Unique**. SHA-256 of the token; the raw value is never stored |
| `user` | ObjectId → `users` | Indexed |
| `expiresAt` | Date | **TTL index** — MongoDB deletes expired rows itself |
| `revokedAt` | Date \| null | Non-null marks a spent token; replaying one trips reuse detection |
| `createdAt` | Date | Automatic |

### `blogs`

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | Exposed as `id` |
| `title` | string | |
| `slug` | string | **Unique**, generated from the title, deduplicated with `-2`, `-3`, … |
| `excerpt` / `content` | string | |
| `coverImage` | string \| null | |
| `category` | string | Filtered case-insensitively |
| `tags` | string[] | Array membership filter |
| `status` | `DRAFT` \| `PUBLISHED` \| `ARCHIVED` | Defaults to `DRAFT` |
| `readMinutes` | number | Derived from content length on write |
| `viewCount` | number | Incremented by slug reads, fire-and-forget |
| `publishedAt` | Date \| null | Stamped on the first transition to `PUBLISHED` |
| `author` | ObjectId → `users` | Exposed as `authorId`, plus an embedded `author` object |
| `createdAt` / `updatedAt` | Date | Automatic |

**Indexes:** `email` (unique) · `slug` (unique) · `tokenHash` (unique) ·
`expiresAt` (TTL) · `user` · `author` · `category` · `tags` ·
`status + publishedAt desc` — the last one matching the default list query.

> **Note on ids.** Documents store `_id` and `author`; the API returns `id` and
> `authorId`. The mapping lives in `blog.repository.ts`, which resolves authors
> in one batched query rather than with `populate()`, so `authorId` survives even
> if a referenced user disappears.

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
| **Query injection** | Mongoose casts every value against a typed schema, so a `{'$ne': null}` body cannot become an operator. User input reaching a `$regex` is escaped first (`utils/regex.ts`). |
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
| GET | `/blogs/:id` | Public *(auth-aware)* | One post by ObjectId |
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
npm test
```

The suite points at a separate `nirjara_test` database (see `tests/setup.ts`),
which MongoDB creates on demand — nothing to provision.

The suite runs against a real database and a real Express app via supertest —
validation, authorization and slug collisions live in the seams between layers,
which is exactly what mocks would hide. Test users are namespaced to
`@nirjara.test` and removed afterwards.

---

## Deployment

```bash
npm ci
npm run build
npm run db:indexes     # build indexes once, before traffic arrives
npm start
```

Required in the production environment:

- `NODE_ENV=production`
- `MONGODB_URI` — an Atlas `mongodb+srv://` URI, or your own deployment with TLS
- `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` — distinct, 32+ chars, from a secret manager
- `CORS_ORIGINS` — the real frontend origins, never `*`

`NODE_ENV=production` also switches cookies to `secure` + `sameSite=strict`,
enables HSTS, drops stack traces from responses, and switches logs to JSON.

---

## Migration record — Prisma/PostgreSQL → Mongoose/MongoDB

The backend originally ran on Prisma against PostgreSQL. It was moved to
MongoDB in full; no Postgres remains.

**Why Mongoose rather than Prisma's MongoDB connector.** Prisma's MongoDB
support requires the server to run as a replica set. The local install here is
a standalone `mongod` on `127.0.0.1:27017`, so Prisma would have meant
reconfiguring the MongoDB service before a single query ran. Mongoose works
against a standalone deployment as-is, and is the more idiomatic ODM for Node.

### What changed

| Area | Before | After |
|---|---|---|
| Data layer | `@prisma/client`, generated types | `mongoose` schemas in `src/models/` |
| Schema source | `prisma/schema.prisma` + SQL migrations | Mongoose schemas; indexes synced from code |
| Enums | Generated by Prisma | `src/constants/enums.ts` (const object + type) |
| Ids | UUID v4 | ObjectId (24 hex chars) |
| Connection | `PrismaClient` singleton | `src/config/database.ts` |
| Filtering | `Prisma.BlogWhereInput` | Mongo query documents, `$and` / `$or` / `$regex` |
| Case-insensitive search | `mode: 'insensitive'` | Escaped `$regex` with the `i` option |
| Duplicate handling | Error code `P2002` | MongoDB error code `11000` |
| Missing record | `P2025` | `null` result, or a `CastError` |
| Health check | `SELECT 1` | `db.admin().ping()` |
| Seed | `prisma/seed.ts` | `src/db/seed.ts` |
| Schema changes | `prisma migrate` | No migration step; `npm run db:indexes` on deploy |

### Removed

`@prisma/client`, `prisma`, the whole `prisma/` directory (schema, SQL
migrations, seed), the `DATABASE_URL` variable, the Postgres service in
`docker-compose.yml`, and the `db:migrate` / `db:deploy` / `db:studio` /
`db:reset` scripts.

### Added

`src/config/database.ts` · `src/models/` · `src/constants/enums.ts` ·
`src/db/` (seed, indexes, syncIndexes) · `src/utils/regex.ts` ·
`AppError.serviceUnavailable()` · `objectIdSchema`.

### Two consequences worth knowing

**Ids are a breaking API change.** Post and user ids went from UUIDs to
24-character ObjectIds. Any client validating id format needs updating —
`/blogs/:id` answers 422 for anything that is not an ObjectId.

**Index building is explicit, not automatic.** Mongoose compiles models at
import time, before `connect()` runs, and with `bufferCommands` disabled those
queued index builds are dropped silently — which cost the `refresh_tokens`
collection its unique and TTL indexes on the first run. Indexes are now built
deliberately: `syncAllIndexes()` on every non-production boot, and
`npm run db:indexes` before a production deploy.

### Verified

Typecheck, ESLint, production build and the 13-test suite all pass. Against a
running server: health, login, `/auth/me`, refresh rotation, refresh reuse
detection, blog create, slug deduplication, draft visibility per role, tag and
search filters, ObjectId validation, and that a `.*` search term is matched
literally rather than executed as a pattern. Index creation was confirmed by
dropping the database and cold-booting.

---

## Adding a feature module

1. Add a Mongoose schema in `src/models/`, export it from `src/models/index.ts`.
2. Create `src/modules/<name>/` with `.schema.ts`, `.repository.ts`,
   `.service.ts`, `.controller.ts`, `.routes.ts`.
3. Mount it in `src/routes/index.ts`.
4. Add tests in `tests/`.

The blog module is the reference implementation — copy its shape.
