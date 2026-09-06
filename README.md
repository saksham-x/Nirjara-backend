# nirjara-api

Backend API for a multi-branch salon and academy business in Kathmandu.

**Status: B0.2 — middleware, utilities and test setup.** There are still no
domain models, no authentication and no feature modules. What exists is the
foundation those will be built on: configuration, database connectivity,
logging, error handling, a response contract, a security and validation
middleware stack, the two API namespaces, money and date utilities, a seed
scaffold, and a test suite.

---

## Stack

| Concern     | Choice                                     |
| ----------- | ------------------------------------------ |
| Runtime     | Node.js 22 LTS (ESM)                       |
| Framework   | Express 5                                  |
| Language    | TypeScript, `strict` plus extra strictness |
| Database    | MongoDB via Mongoose 8                     |
| Validation  | Zod                                        |
| Logging     | pino                                       |
| Security    | helmet, cors, express-rate-limit           |
| Dates       | date-fns + date-fns-tz (never moment)      |
| Tests       | vitest + supertest                         |
| Lint/format | ESLint (type-aware) + Prettier             |

---

## Prerequisites

- **Node.js 22 LTS or newer.** Check with `node --version`.
- **A local MongoDB running as a single-node replica set.**

### Why a replica set, not a standalone server

Transactions and change streams only work against a replica set. Billing will
need to write an invoice and its line items atomically, so development must run
on the same kind of deployment as production. A standalone `mongod` would let
that code pass locally and fail after deploy.

Point an existing `mongod` at a replica set by adding `replSet=rs0` to its
config (or `--replSet rs0` on the command line), restarting it, and initiating
the set once:

```bash
mongosh --eval 'rs.initiate({_id: "rs0", members: [{_id: 0, host: "127.0.0.1:27017"}]})'
```

Or with Docker:

```bash
docker run -d --name nirjara-mongo -p 27017:27017 mongo:8 --replSet rs0
docker exec nirjara-mongo mongosh --eval \
  'rs.initiate({_id: "rs0", members: [{_id: 0, host: "127.0.0.1:27017"}]})'
```

---

## Setup

```bash
npm install
cp .env.example .env    # Windows: copy .env.example .env
```

Edit `.env` if your setup differs from the defaults. Every variable is
validated at startup — see [Configuration](#configuration).

---

## Running

```bash
npm run dev     # tsx watch, pretty logs, restarts on change
npm run build   # type-check and compile to dist/
npm start       # run the compiled build (production mode)
```

Other scripts:

```bash
npm test             # vitest, single run
npm run test:watch   # vitest, watch mode
npm run seed         # run the seeders (idempotent, safe to repeat)
npm run typecheck    # tsc --noEmit over src/ and tests/
npm run lint         # ESLint (type-aware)
npm run lint:fix     # ESLint with autofix
npm run format       # Prettier, writes in place
npm run format:check # Prettier, verify only (use in CI)
```

### Verify it is up

```bash
curl -i http://127.0.0.1:4000/health         # liveness  -> 200
curl -i http://127.0.0.1:4000/health/ready   # readiness -> 200, or 503 if Mongo is down
curl -i http://127.0.0.1:4000/api/admin/x    # -> 404 with the standard envelope
```

### The two tsconfigs

`tsconfig.json` is the one editors, ESLint and `npm run typecheck` use. It
covers `src/`, `tests/` and `vitest.config.ts`, and emits nothing.
`tsconfig.build.json` extends it, narrows the include back to `src/`, and turns
emit on — that is the only one `npm run build` uses. Tests therefore get exactly
the same strictness as the code they test, without ever landing in `dist/`.

---

## Configuration

All configuration comes from environment variables, parsed and validated once
by a Zod schema in [`src/config/index.ts`](src/config/index.ts). If anything is
missing or invalid the process prints **every** problem at once and exits
non-zero. It never starts half-configured.

| Variable                | Required | Default       | Notes                                                 |
| ----------------------- | -------- | ------------- | ----------------------------------------------------- |
| `NODE_ENV`              | no       | `development` | `development` \| `test` \| `production`               |
| `PORT`                  | no       | `4000`        | 1–65535                                               |
| `MONGODB_URI`           | **yes**  | —             | Must start with `mongodb://` or `mongodb+srv://`      |
| `LOG_LEVEL`             | no       | `info`        | `fatal`…`trace`, or `silent`                          |
| `CORS_ORIGINS`          | no       | _(empty)_     | Comma-separated origins; `*` allows any; empty denies |
| `RATE_LIMIT_WINDOW_MS`  | no       | `900000`      | Rolling window, shared by both tiers (15 minutes)     |
| `RATE_LIMIT_MAX`        | no       | `300`         | Requests per window on `/api/admin`                   |
| `RATE_LIMIT_STRICT_MAX` | no       | `10`          | Requests per window on `/api/public`                  |

`config` is exported frozen and fully typed. **No other module reads
`process.env`** — that rule is what makes the validation meaningful.

---

## Project layout

```
src/
├── app.ts                 Builds the Express app (no I/O, no listen)
├── server.ts              Connects to Mongo, listens, handles shutdown
├── config/
│   ├── index.ts           Env schema -> frozen typed config
│   └── database.ts        Mongoose connect/retry/ping/disconnect, global settings
├── core/                  Framework-level building blocks
│   ├── api-error.ts       ApiError + badRequest/notFound/... helpers
│   ├── async-handler.ts   Wrapper forwarding rejections to the error handler
│   ├── error-handler.ts   Central error middleware + 404 handler
│   ├── health.routes.ts   /health and /health/ready
│   ├── index.ts           Public barrel for feature modules
│   ├── lifecycle.ts       "Am I draining?" flag
│   ├── logger.ts          pino, redaction, request-id mixin
│   ├── process-handlers.ts uncaughtException / unhandledRejection
│   ├── request-context.ts AsyncLocalStorage request context (id, actor, branch)
│   ├── response.ts        The response envelope and its helpers
│   ├── validation-error.ts Zod issues -> the field-error wire shape
│   ├── BaseRepository.ts  Generic CRUD, pagination, transactions
│   ├── branchScope.ts     Branch isolation — the security boundary
│   ├── queryBuilder.ts    Whitelisted filter/sort/search from query strings
│   ├── query-flags.ts     The per-query opt-outs both plugins read
│   └── plugins/
│       ├── auditLog.ts    Who changed what, and the AuditLog collection
│       └── softDelete.ts  deletedAt/deletedBy and the filters that hide them
├── middleware/            Cross-cutting Express middleware
│   ├── index.ts           Public barrel
│   ├── rate-limit.ts      The two configurable tiers
│   ├── request-context.ts Assigns and propagates the request id
│   ├── request-logger.ts  Access log with duration
│   ├── sanitize.ts        Strips $-prefixed, dotted and pollution keys
│   ├── security.ts        helmet, CORS, compression, body limits
│   └── validate.ts        validate() -> req.validated
├── routes/
│   ├── index.ts           /api, split into the two namespaces
│   ├── admin.routes.ts    /api/admin — generous rate limit, auth in B1
│   └── public.routes.ts   /api/public — strict rate limit, no auth
├── seeds/
│   ├── cli.ts             `npm run seed` entry point
│   ├── example.seed.ts    A working, idempotent example
│   ├── index.ts           Seeder discovery (import = registration)
│   ├── registry.ts        registerSeeder / getSeeders
│   └── run-seeders.ts     Runs them, and the --fresh guard
├── modules/               Feature modules live here (none yet)
└── utils/
    ├── date.ts            UTC storage, Kathmandu business days
    ├── index.ts           Public barrel
    └── money.ts           Integer paisa arithmetic

tests/
├── integration/           Through the real app, via supertest
└── unit/                  Pure functions
```

### Feature module shape

Each feature added from B0.3 onward gets its own folder under `src/modules/`,
so everything about one part of the domain sits together rather than being
scattered across four top-level folders:

```
src/modules/appointments/
├── appointment.model.ts       Mongoose schema and model
├── appointment.validation.ts  Zod schemas for request input
├── appointment.service.ts     Business logic; no req/res in here
├── appointment.controller.ts  Thin: parse, call service, send envelope
└── appointment.routes.ts      Router assembly
```

The controller/service split matters more than usual here: appointment and
billing rules will eventually need to run from somewhere other than an HTTP
request (a scheduled job, an import), and a service that never touches `req`
can be called from anywhere.

---

## API namespaces

`/api` is split into two root routers with separate middleware stacks.

| Namespace     | Rate limit                       | Auth        | For                                     |
| ------------- | -------------------------------- | ----------- | --------------------------------------- |
| `/api/admin`  | generous (`RATE_LIMIT_MAX`)      | added in B1 | The staff dashboard                     |
| `/api/public` | strict (`RATE_LIMIT_STRICT_MAX`) | none        | Booking and enquiry forms, public reads |

The split exists so that **authentication is mounted once**, at the top of the
admin stack, in B1. Every router added under it is then authenticated by
construction — you cannot forget the guard on a new route, because the route
cannot be reached without passing through it.

Both namespaces are currently empty apart from a namespace-local 404 handler.

`/health` and `/health/ready` deliberately sit **outside** `/api`: a load
balancer probe has neither a credential nor a rate-limit budget, and putting
them behind either would produce restart loops that have nothing to do with the
application being unhealthy.

---

## Conventions

### Imports

Use the `@/` alias, and include the `.js` extension:

```ts
import { logger } from '@/core/logger.js';
```

The extension is required — this is real ESM, and Node resolves the specifier
literally at runtime. It stays `.js` even though the file is `.ts`, because that
is what the compiled output will be. `tsx` resolves the alias in development;
`tsc-alias` rewrites it to a relative path during `npm run build`.

### Request validation: read from `req.validated`

**This is the single most important convention in the codebase. Every route
from here on depends on it.**

Declare Zod schemas for any subset of `body`, `params` and `query`, pass them to
`validate()`, and read the parsed result from `req.validated` — **never** from
`req.body`, `req.params` or `req.query`.

```ts
import { asyncHandler, sendSuccess } from '@/core/index.js';
import { validate, type ValidatedRequest, type ValidationSchemas } from '@/middleware/index.js';

const listSchemas = {
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().min(1).optional(),
  }),
} satisfies ValidationSchemas;

router.get(
  '/',
  validate(listSchemas),
  asyncHandler(async (req: ValidatedRequest<typeof listSchemas>, res) => {
    const { page, limit, search } = req.validated.query; // number, number, string | undefined
    sendSuccess(res, await branchService.list({ page, limit, search }));
  }),
);
```

`satisfies ValidationSchemas` (rather than `: ValidationSchemas`) is what keeps
the concrete schema types, so `ValidatedRequest<typeof listSchemas>` can infer
`page` as `number`. Annotating the handler's `req` is what turns that inference
into real types at the call site.

#### Why not just write the parsed values back onto `req.query`

Because Express 5 does not allow it. `req.query` is a prototype getter with no
setter:

- Assigning to it throws `TypeError: Cannot set property query of
#<IncomingMessage> which has only a getter`.
- The getter recomputes on every access, so even deleting a key from the object
  it returns is silently undone by the next read.

This is also why **`express-mongo-sanitize` and `hpp` are not used and must not
be added.** Both work by reassigning `req.query`, and both throw on the first
request under Express 5. `Object.defineProperty(req, 'query', …)` does get past
it, but replaces a documented accessor with a data property on one request
object, and anything downstream expecting Express's own lazy re-parse silently
stops getting it. Their jobs are done instead by
[`src/middleware/sanitize.ts`](src/middleware/sanitize.ts) and by Zod.

Rather than have `body` work one way and `query` another, all three sources land
in the same place. `req.body` and `req.params` are deliberately left untouched:
one source of truth beats two that agree most of the time.

#### What `req.validated` gives you that the raw request does not

- **Coerced types.** Everything in a query string is a string;
  `z.coerce.number()` gives you an actual `number`.
- **Defaults applied.** `page` is `1`, not `undefined`.
- **Unknown keys dropped.** Zod object schemas strip undeclared keys, so a
  `?role=admin` bolted on by a caller never reaches a query filter.
- **Real types.** `req.validated.body.name` is `string`; `req.body.name` is
  `any`.

#### Validation failures

Every source is checked before anything is thrown, so a form with a bad body
field and a bad query field reports both in one round trip. The response is the
standard envelope with `code: 'VALIDATION_ERROR'` and details shaped for a form
library:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": {
      "issues": [
        {
          "source": "body",
          "path": "email",
          "message": "Invalid email address",
          "code": "invalid_format"
        },
        {
          "source": "query",
          "path": "page",
          "message": "Too small: expected number to be >=1",
          "code": "too_small"
        }
      ],
      "fieldErrors": {
        "email": ["Invalid email address"],
        "query.page": ["Too small: expected number to be >=1"]
      }
    }
  },
  "meta": { "requestId": "..." }
}
```

`fieldErrors` is keyed the way React Hook Form, Formik and VeeValidate want it,
so a client can do
`Object.entries(fieldErrors).forEach(([path, [msg]]) => setError(path, msg))`
with no reshaping. Body paths are bare (`email`, `items.0.quantity`) because
that is what a form binds to; query and params paths are prefixed with their
source so they cannot collide with a body field of the same name.

### Money: integer paisa, never floats

Every amount in this system — in the database, in the API, in memory — is an
integer count of paisa. See [`src/utils/money.ts`](src/utils/money.ts).

```ts
import { money } from '@/utils/index.js';

const subtotal = money.sum(lines.map((line) => line.totalPaisa));
const vat = money.percentage(subtotal, 13); // rounded once, explicitly
const shares = money.allocate(discountPaisa, weights); // sums exactly to the total
money.format(123450); // 'Rs. 1,234.50'
```

**The rounding rule is half away from zero.** `12.345` rounds to `1235` paisa
and `-12.345` to `-1235`. That is the rule a customer checking a receipt by hand
applies, and it is symmetric, so refunding a charge cannot leave a stray paisa
behind. `Math.round` is not used on its own — it rounds half toward positive
infinity, so `Math.round(-0.5)` is `-0` and a refund would round differently
from the charge it reverses.

`allocate(total, weights)` distributes an amount across line items using largest
remainder, so the parts **always sum exactly to the total** — the fix for the
Rs. 100 discount that splits three ways into 99.99. Ties go to the earlier
index, so the result is deterministic and a stored allocation can be recomputed
and compared.

`toPaisa` converts via the number's decimal string rather than multiplying by
100, because `1.005 * 100` is `100.49999999999999`. It cannot rescue a number
that arithmetic has already damaged: do the arithmetic in paisa and convert
once, at the edge.

### Dates: stored in UTC, reported in Kathmandu

Two rules, and the gap between them is why
[`src/utils/date.ts`](src/utils/date.ts) exists:

1. **Everything is stored and compared in UTC.**
2. **A business day is a Kathmandu day.** Nepal is UTC+05:45, so it runs from
   `18:15Z` the previous day to `18:14:59.999Z`.

```ts
import { today, parseDateRange, formatInBusinessTime } from '@/utils/index.js';

const { start, end } = today();
// { start: 2026-09-05T18:15:00.000Z, end: 2026-09-06T18:14:59.999Z }

await Invoice.find({ createdAt: { $gte: start, $lte: end } });
```

A daily sales report filtered on UTC midnight would put every sale between 00:00
and 05:45 Kathmandu — the previous evening's closing customers — on the wrong
day, and the day-close cash count would never match. `today()`,
`startOfBusinessDay()` and `endOfBusinessDay()` are the only correct way to
bracket a day.

Ranges are **inclusive at both ends** (`$gte` / `$lte`). BSON dates are
millisecond-precision, so an end at `.999` really is the last representable
instant of the day.

`parseDateRange({ from, to })` validates report filters: it accepts
`yyyy-MM-dd` (anchored to the Kathmandu day — `from` to its start, `to` to its
**end**, so a range does not silently drop its last day) or a full ISO
timestamp, rejects inverted ranges, and caps the span at a year by default.

The tests run with `TZ=UTC` on purpose: this was written on a machine in
Asia/Kathmandu, where a naive implementation passes every day-boundary test and
then fails on a UTC server.

### Errors

Throw `ApiError` for anything expected; let everything else bubble up.

```ts
import { ApiError, asyncHandler, sendSuccess } from '@/core/index.js';

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const branch = await branchService.findById(req.params.id);
    if (!branch) throw ApiError.notFound('Branch not found');
    sendSuccess(res, branch);
  }),
);
```

The central error middleware already translates Zod validation failures,
Mongoose `CastError` and `ValidationError`, MongoDB duplicate-key (11000)
errors, body-parser failures and rate-limit rejections into the envelope below.
You do not need to catch those yourself.

### Response envelope

Every response uses one shape, so clients only ever need one parser.

Success:

```json
{
  "success": true,
  "data": { "...": "..." },
  "meta": { "requestId": "..." },
  "message": "optional"
}
```

Paginated (`data` stays a bare array; the counts live in `meta`):

```json
{
  "success": true,
  "data": [],
  "meta": {
    "requestId": "...",
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 57,
      "totalPages": 3,
      "hasNextPage": true,
      "hasPreviousPage": false
    }
  }
}
```

Error:

```json
{
  "success": false,
  "error": { "code": "NOT_FOUND", "message": "Resource not found", "details": null },
  "meta": { "requestId": "..." }
}
```

Branch on `error.code`, never on `error.message` — messages are for humans and
their wording will change. In development only, `error.stack` is added.

### The data layer

Every business collection gets three plugins, applied in this order:

```ts
import { branchScopePlugin, softDeletePlugin, auditLogPlugin } from '@/core/index.js';

branchScopePlugin(customerSchema); // adds branchId, enforces isolation
softDeletePlugin(customerSchema); // adds deletedAt/deletedBy, hides deleted rows
auditLogPlugin(customerSchema); // records who changed what

customerSchema.index({ branchId: 1, phone: 1 }); // branchId leads every index
```

The order matters: hooks run in registration order, so the audit plugin's
before-image read sees a filter the other two have already narrowed.

**Branch isolation is the security boundary of this system.** A branch user's
queries are filtered to their own branch by mongoose middleware, so the safe
behaviour is what you get for writing no code at all. Head office is unfiltered.
A request that reached the data layer with no authenticated user is **refused**,
not served unfiltered — that distinction is what stops a middleware-ordering
mistake becoming a total loss of isolation.

There are exactly four ways out, all deliberately verbose so that auditing them
is a grep:

| Escape hatch                 | For                                           |
| ---------------------------- | --------------------------------------------- |
| `crossBranch(query)`         | one query, across every branch                |
| `crossBranchAggregate(agg)`  | one aggregation, across every branch          |
| `runAcrossBranches(fn)`      | a block of work — a consolidated report       |
| `runWithBranchScope(id, fn)` | a block pinned to one branch — a public route |

`runAcrossBranches` and `runWithBranchScope` are async and **await their
callback inside the scope**, so returning an un-executed mongoose query from
them still works. A query does nothing until `exec()`, and without that await
the scope would be gone by the time the filter was applied.

Neither plugin can reach `Model.bulkWrite()`, `$lookup` sub-pipelines or raw
`Model.collection.*` access — mongoose runs no middleware for any of them. Use
`branchFilter()` to build the condition by hand in those three places, and
prefer not being in them.

### Repositories and query strings

`BaseRepository<T>` wraps a model with `findById`, `findOne`, `findMany`,
`create`, `updateById`, `deleteById` (soft), `restoreById`, `count`, `exists`
and `paginate`. Every write method takes an optional `session`, so B6 can wrap a
bill, its lines, a stock movement and a loyalty adjustment in one transaction
via `withTransaction()`. `paginate` returns `{ data, meta }` where `meta` is
exactly what `sendPaginated` emits.

`queryBuilder.ts` turns a query string into a filter without ever letting a
client choose a key, an operator or a sort field. Declare a `QuerySpec` next to
the model, derive the route's Zod schema from it with `listQuerySchema()`, and
hand the validated query to `buildListQuery()`. The spec is enforced twice —
Zod drops undeclared keys at the edge, the builder whitelists again on the way
into the query — so a service calling the builder with no route in front of it
is still protected.

---

### Logging

```ts
import { createLogger } from '@/core/index.js';

const log = createLogger('appointments');
log.info({ branchId }, 'Appointment booked');
```

The current request id is attached automatically via `AsyncLocalStorage`, so it
never has to be passed as an argument. Authorization headers, passwords, tokens
and similar fields are redacted before anything is written.

---

## Security middleware

Registered in [`src/app.ts`](src/app.ts) in this order, and the order is
load-bearing: the request id first so every later log line and error carries it,
security headers before anything can respond, CORS before the body parsers
(a preflight has no body), compression before the routes it wraps, and
sanitising after parsing, since it has nothing to walk until a body exists.

| Layer        | What it does                                                          |
| ------------ | --------------------------------------------------------------------- |
| helmet       | Security headers. HSTS only in production; CORP set to `cross-origin` |
| cors         | Driven by `CORS_ORIGINS`, credentials on (off when `*`)               |
| compression  | gzip above 1 KB                                                       |
| body parsers | JSON and urlencoded, capped at 1 MB and 100 fields                    |
| sanitize     | Strips `$`-prefixed, dotted and prototype-pollution keys              |
| rate limit   | Per namespace; rejections go through `ApiError`                       |

A 429 is **not** express-rate-limit's default plain-text body — it is turned
into an `ApiError` and handed to `next()`, so it comes out in the standard
envelope with a request id and a `retryAfterSeconds` detail, like every other
error.

### NoSQL injection

Three layers, none of which relies on anyone remembering to do anything:

1. **At the edge**, [`src/middleware/sanitize.ts`](src/middleware/sanitize.ts)
   strips keys beginning with `$`, containing `.`, or named `__proto__` /
   `constructor` / `prototype` from `req.body` (and `req.params`), recursively.
2. **At the route**, Zod object schemas return a newly built object holding only
   declared keys, so an undeclared `email[$ne]` is dropped by construction.
3. **At the driver**, `mongoose.set('sanitizeFilter', true)` wraps any operator
   object that still reaches a query filter in `$eq`.

`req.query` is deliberately **not** sanitised, and does not need to be: Express
5's default query parser is `simple` (Node's `querystring`), which builds no
nested objects at all — `?email[$ne]=` arrives as the flat string key
`"email[$ne]"`, never as `{ email: { $ne: '' } }`. Verified against express
5.2.1, not assumed; there is a test for it.

> **`sanitizeFilter` has a real cost, and the data layer knows about it.**
> Legitimate operators get wrapped too:
> `Model.find({ visits: { $gt: 5 } })` becomes `{ visits: { $eq: { $gt: 5 } } }`
> and silently matches nothing. Operators we author must be marked:
>
> ```ts
> Model.find({ visits: mongoose.trusted({ $gt: 5 }) });
> ```
>
> This is the right way round: forgetting `trusted()` gives an empty result set
> in development, whereas the opposite default gives a data breach in production.
> Every operator `queryBuilder.ts` and the plugins author is marked, and the
> soft-delete "only deleted" filter has a test whose whole point is that it
> would come back empty if the marker were dropped.

---

## Seeding

```bash
npm run seed                       # run everything; idempotent, safe to repeat
npm run seed -- --list             # show what is registered, run nothing
npm run seed -- --only=app-settings
npm run seed -- --fresh            # DROP the database, then seed
```

The `--` before the flags is npm's, not ours: without it npm eats them.

Seeders register themselves. A feature module adds one file and one import line
in [`src/seeds/index.ts`](src/seeds/index.ts); nothing central has to be edited
by every module.

```ts
import { registerSeeder } from '@/seeds/registry.js';

registerSeeder({
  name: 'service-catalogue',
  description: 'Default services and prices',
  order: 10, // lower runs first; branches before staff before appointments
  async run({ connection, log }) {
    const result = await ServiceModel.updateOne(
      { code: 'HAIRCUT' }, // natural key — this is what makes it idempotent
      { $set: { name: 'Haircut', pricePaisa: 50_000 }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
    return result.upsertedCount > 0 ? { created: 1 } : { skipped: 1 };
  },
});
```

**Seeders must be idempotent.** Upsert on a natural key; never bare
`insertOne`. The created/updated/skipped counts are how you tell: a second
`npm run seed` against an unchanged database should report all zeros. Use `$set`
for values the seeder owns and should keep correcting, and `$setOnInsert` for
anything an administrator might have since edited in the UI — putting an edited
field under `$set` silently reverts their change on the next deploy.

`--fresh` **drops the entire database** and refuses to run when
`NODE_ENV=production`. It logs the database name at warn level immediately
before the irreversible step, so if it is ever pointed at the wrong target the
log says which one.

---

## Testing

```bash
npm test             # single run
npm run test:watch   # watch mode
```

- `tests/unit/` — pure functions. Money and date arithmetic, including rounding
  edges, `allocate` summing exactly to its total, and the Kathmandu day
  boundary.
- `tests/integration/` — two kinds. The app tests go through the real Express
  stack via supertest and touch no database, because `createApp()` performs no
  I/O. The data-layer tests run against `mongodb-memory-server`, which downloads
  a real `mongod` on first use and starts a throwaway single-node **replica
  set** on a random port — a replica set rather than a standalone because
  transactions do not exist without one, and `BaseRepository` promises them.
  Nothing in the suite touches Atlas.
- `tests/helpers/` — the in-memory database harness and the two throwaway
  models (`Widget`, `Ledger`) the plugins are tested against. They live here
  rather than in `src/` so that testing a plugin does not require inventing a
  domain model before B1 has designed one.

The integration tests also assert the Express 5 behaviours this milestone is
built on — that `req.query` throws on assignment, that deleting from it is
undone by the next read, and that the default query parser builds no nested
objects. If a future Express upgrade changes any of those, it fails here rather
than in production.

Tests run with `NODE_ENV=test`, `LOG_LEVEL=silent` and **`TZ=UTC`**, set in
[`vitest.config.ts`](vitest.config.ts) rather than a setup file because
`src/config/index.ts` validates the environment at import time.

---

## Health endpoints

| Endpoint        | Purpose   | Checks                              | Use for                  |
| --------------- | --------- | ----------------------------------- | ------------------------ |
| `/health`       | Liveness  | Nothing external                    | "Should I restart it?"   |
| `/health/ready` | Readiness | Pings MongoDB; fails while draining | "Should I send traffic?" |

They are separate on purpose. If liveness checked the database, a Mongo outage
would make an orchestrator restart every healthy API instance and turn a
recoverable dependency failure into a full outage.

---

## Shutdown

On `SIGTERM` or `SIGINT` the server marks itself unready (so `/health/ready`
returns 503 and load balancers stop sending traffic), stops accepting new
connections, lets in-flight requests finish, closes MongoDB, and exits 0.
If that takes longer than 10 seconds it logs and exits 1 rather than hanging.

---

## Not in this milestone

Domain models, authentication and authorization. `branchScope` is built and
enforced, but nothing populates the request actor yet — that is B1's auth
middleware, which must call `setRequestActor()` and must wrap its own user
lookup in `runAcrossBranches()`, since it cannot know the caller's branch until
it has found them.
