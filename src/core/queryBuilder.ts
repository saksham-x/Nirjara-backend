import mongoose, { Types, type SortOrder } from 'mongoose';
import { z, type ZodType } from 'zod';

import { ApiError } from '@/core/api-error.js';
import { endOfBusinessDay, parseDateRange, startOfBusinessDay } from '@/utils/date.js';

/**
 * Turning a query string into a MongoDB filter, without ever letting the client
 * decide what it filters on.
 *
 * ## The rule
 *
 * No value a client sends ever reaches a query as a *key*, an *operator* or a
 * *sort field*. Only as a value, in a place a `QuerySpec` in our own source
 * declared in advance. That is the whole design; everything below is
 * bookkeeping around it.
 *
 * The failure this prevents is the classic one: `?sort=passwordHash` to learn
 * the ordering of a secret, `?role[$ne]=null` to widen a filter,
 * `?branchId=<someone else's>` to cross a tenant boundary. Mongoose's global
 * `sanitizeFilter` (see `config/database.ts`) blocks the operator-injection
 * half of that, but nothing except a whitelist stops a client filtering on a
 * field we never meant to expose.
 *
 * ## How a module uses it
 *
 * Declare the spec next to the model, derive the route's Zod schema from it,
 * and hand the validated query to the builder:
 *
 * ```ts
 * const customerQuery = {
 *   sortable: ['createdAt', 'name', 'lastVisitAt'],
 *   filterable: { status: { type: 'enum', values: ['active', 'inactive'] } },
 *   searchable: ['name', 'phone'],
 *   dateField: 'createdAt',
 *   defaultSort: '-createdAt',
 * } satisfies QuerySpec;
 *
 * const schemas = { query: listQuerySchema(customerQuery) } satisfies ValidationSchemas;
 *
 * router.get('/', validate(schemas), asyncHandler(async (req: ValidatedRequest<typeof schemas>, res) => {
 *   const { filter, sort, page, limit } = buildListQuery(req.validated.query, customerQuery);
 *   const result = await customers.paginate(filter, { page, limit }, { sort });
 *   sendPaginated(res, result.data, { ...result.meta });
 * }));
 * ```
 *
 * The spec appears twice on purpose. Zod strips undeclared keys and coerces
 * types at the edge; the builder whitelists again on the way into the query. A
 * service that calls the builder directly, without a route in front of it, is
 * still protected.
 */

/* ------------------------------------------------------------------------- *
 * Spec
 * ------------------------------------------------------------------------- */

export type FilterableType = 'string' | 'number' | 'boolean' | 'objectId' | 'date' | 'enum';

export interface FilterableField {
  type: FilterableType;
  /**
   * Document path, when it differs from the query parameter name. Lets
   * `?stylist=<id>` filter on `assignedStaffId` without exposing the internal
   * name or letting a client pick it.
   */
  path?: string;
  /** Permitted values. Required for `type: 'enum'`, ignored otherwise. */
  values?: readonly string[];
  /**
   * Accept a comma-separated list and match any of them with `$in`.
   * `?status=confirmed,completed`.
   */
  multiple?: boolean;
}

export interface QuerySpec {
  /** Fields a client may sort by. Anything else is a 400. */
  sortable: readonly string[];
  /** Fields a client may filter on, and how each is parsed. */
  filterable?: Readonly<Record<string, FilterableField>>;
  /** Fields `?search=` looks in. Empty or absent disables search. */
  searchable?: readonly string[];
  /** The field `?from=` / `?to=` filter on. Absent disables date filtering. */
  dateField?: string;
  /** Sort applied when the client asks for none. `-createdAt` is newest first. */
  defaultSort?: string;
  defaultLimit?: number;
  maxLimit?: number;
  /** Widest date range the endpoint will serve, in days. */
  maxRangeDays?: number;
}

const DEFAULT_LIMIT = 20;

/**
 * Hard ceiling on page size.
 *
 * A per-spec `maxLimit` can lower this but never raise it. `?limit=100000` is
 * either a mistake or an attempt to pull a whole collection through an endpoint
 * designed for a table view, and neither deserves to be served.
 */
const ABSOLUTE_MAX_LIMIT = 200;

/* ------------------------------------------------------------------------- *
 * Validation schema
 * ------------------------------------------------------------------------- */

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

/**
 * Zod's `coerce.boolean` is `Boolean(value)`, which makes the string `"false"`
 * true — the single most surprising coercion in a query string. This is the
 * explicit version.
 */
const booleanParam = z.enum(['true', 'false']).transform((value) => value === 'true');

function fieldSchema(field: FilterableField): ZodType {
  if (field.multiple === true) {
    /* Parsed by the builder, which needs the raw comma-separated string to
       split and then cast each element against `type`. */
    return z.string().min(1);
  }

  switch (field.type) {
    case 'number':
      return z.coerce.number();
    case 'boolean':
      return booleanParam;
    case 'objectId':
      return z.string().regex(OBJECT_ID_PATTERN, 'must be a valid id');
    case 'date':
      return z.string().min(1);
    case 'enum':
      return field.values === undefined || field.values.length === 0
        ? z.string().min(1)
        : z.enum([...field.values] as [string, ...string[]]);
    case 'string':
      return z.string().min(1);
  }
}

/** The parsed shape a route hands to `buildListQuery`. */
export type ListQueryInput = Record<string, unknown>;

/**
 * Builds the Zod schema for a list endpoint from its spec.
 *
 * Every key is declared, so Zod's default object behaviour — drop what was not
 * declared — is doing the first half of the whitelisting for free. A `?role=`
 * a client bolts on is gone before any of our code sees it.
 */
export function listQuerySchema(spec: QuerySpec): ZodType {
  const maxLimit = Math.min(spec.maxLimit ?? ABSOLUTE_MAX_LIMIT, ABSOLUTE_MAX_LIMIT);

  const shape: Record<string, ZodType> = {
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(maxLimit)
      .default(spec.defaultLimit ?? DEFAULT_LIMIT),
    sort: z.string().min(1).optional(),
  };

  if (spec.searchable !== undefined && spec.searchable.length > 0) {
    /* Bounded because the term becomes a regex. A 10KB search string is not a
       search, and a long alternation-free pattern is still work per document. */
    shape.search = z.string().min(1).max(100).optional();
  }

  if (spec.dateField !== undefined) {
    shape.from = z.string().min(1).optional();
    shape.to = z.string().min(1).optional();
  }

  for (const [name, field] of Object.entries(spec.filterable ?? {})) {
    shape[name] = fieldSchema(field).optional();
  }

  return z.object(shape);
}

/* ------------------------------------------------------------------------- *
 * Building the query
 * ------------------------------------------------------------------------- */

export interface BuiltListQuery {
  /** Ready to pass to a repository. Contains no client-chosen keys. */
  filter: Record<string, unknown>;
  sort: Record<string, SortOrder>;
  page: number;
  limit: number;
  skip: number;
}

/**
 * Escapes every regex metacharacter.
 *
 * Without this, `?search=.*` is a full scan dressed as a search and
 * `?search=(a+)+$` is a catastrophic-backtracking denial of service that costs
 * the client one HTTP request. With it, the term is matched literally, which is
 * what a person typing into a search box means anyway.
 */
function escapeRegex(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function badRequest(message: string, details?: Record<string, unknown>): ApiError {
  return ApiError.badRequest(message, {
    code: 'INVALID_QUERY_PARAMETER',
    ...(details === undefined ? {} : { details }),
  });
}

/**
 * Casts one value against its declared type.
 *
 * Runs even though `listQuerySchema` has already validated the same value,
 * because the builder is usable on its own — a service composing a filter
 * internally, a scheduled job — and the whitelist must hold in that path too.
 */
function castValue(name: string, field: FilterableField, value: unknown): unknown {
  switch (field.type) {
    case 'objectId': {
      if (typeof value !== 'string' || !Types.ObjectId.isValid(value)) {
        throw badRequest(`"${name}" must be a valid id`);
      }
      return new Types.ObjectId(value);
    }

    case 'number': {
      const parsed = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(parsed)) {
        throw badRequest(`"${name}" must be a number`);
      }
      return parsed;
    }

    case 'boolean': {
      if (typeof value === 'boolean') {
        return value;
      }
      if (value === 'true' || value === 'false') {
        return value === 'true';
      }
      throw badRequest(`"${name}" must be true or false`);
    }

    case 'enum': {
      if (
        typeof value !== 'string' ||
        (field.values !== undefined && !field.values.includes(value))
      ) {
        throw badRequest(`"${name}" is not one of the permitted values`, {
          permitted: field.values ?? [],
        });
      }
      return value;
    }

    case 'date': {
      if (typeof value !== 'string') {
        throw badRequest(`"${name}" must be a date`);
      }
      /* A bare `?date=2026-09-06` means the whole Kathmandu day, not the
         instant of its midnight — see `utils/date.ts` for why that distinction
         is not academic here. Expressed as a range so it matches timestamps
         stored through the day. */
      const range = parseDateRange({ from: value, to: value });
      return mongoose.trusted({ $gte: range.start, $lte: range.end });
    }

    case 'string': {
      if (typeof value !== 'string') {
        throw badRequest(`"${name}" must be a string`);
      }
      /* An exact match, not a pattern. Partial matching is what `search` is
         for, and turning every string filter into a regex would make each one
         an unindexed scan. */
      return value;
    }
  }
}

function castMultiple(name: string, field: FilterableField, value: unknown): unknown {
  const raw = typeof value === 'string' ? value.split(',') : [];

  const values = raw.map((entry) => entry.trim()).filter((entry) => entry.length > 0);

  if (values.length === 0) {
    throw badRequest(`"${name}" must contain at least one value`);
  }

  /* `$in` is an operator we authored, not one a client sent, so it is trusted.
     Without the marker the global sanitizeFilter would wrap it into an equality
     against the literal object and it would match nothing. */
  return mongoose.trusted({
    $in: values.map((entry) => castValue(name, { ...field, multiple: false }, entry)),
  });
}

/**
 * Parses `?sort=-createdAt,name` against the whitelist.
 *
 * An unrecognised field is a 400 rather than a silent drop: a client that
 * believes it is sorting and is not will report the bug as "the ordering is
 * random", and that is an afternoon nobody needs.
 */
function buildSort(input: unknown, spec: QuerySpec): Record<string, SortOrder> {
  const raw = typeof input === 'string' && input.length > 0 ? input : spec.defaultSort;

  if (raw === undefined || raw.length === 0) {
    return {};
  }

  const sort: Record<string, SortOrder> = {};

  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const descending = trimmed.startsWith('-');
    const field = descending ? trimmed.slice(1) : trimmed;

    if (!spec.sortable.includes(field)) {
      throw badRequest(`Cannot sort by "${field}"`, { sortable: spec.sortable });
    }

    sort[field] = descending ? -1 : 1;
  }

  return sort;
}

/**
 * Builds the `$or` of case-insensitive partial matches for `?search=`.
 *
 * `$regex` rather than a `$text` index, for two reasons. The practical one:
 * mongoose's `sanitizeFilter` refuses `$text` outright, so it is not available
 * to us at all. The better one: `$text` tokenises on word boundaries and
 * language rules, which is wrong for the things staff actually search here —
 * a partial phone number, a fragment of a bill number, half of a
 * transliterated name. A prefix-anchored regex is what "type three digits of
 * their number" needs.
 *
 * Anchoring with `^` would let an index serve it, but would stop
 * "search by the last four digits" working. Left unanchored deliberately;
 * `searchable` should stay short for that reason.
 */
function buildSearch(term: string, fields: readonly string[]): Record<string, unknown> {
  const pattern = escapeRegex(term.trim());

  return {
    $or: fields.map((field) => ({
      [field]: mongoose.trusted({ $regex: pattern, $options: 'i' }),
    })),
  };
}

/**
 * Turns validated query parameters into a filter, a sort and a page.
 *
 * The returned `filter` contains only keys this module put there, every one of
 * them named by `spec`. It never contains a key that came from the request.
 */
export function buildListQuery(input: ListQueryInput, spec: QuerySpec): BuiltListQuery {
  const maxLimit = Math.min(spec.maxLimit ?? ABSOLUTE_MAX_LIMIT, ABSOLUTE_MAX_LIMIT);

  const page = Math.max(1, Math.trunc(Number(input.page ?? 1)) || 1);
  const requestedLimit = Math.trunc(Number(input.limit ?? spec.defaultLimit ?? DEFAULT_LIMIT));
  const limit = Math.min(Math.max(1, requestedLimit || DEFAULT_LIMIT), maxLimit);

  const filter: Record<string, unknown> = {};

  for (const [name, field] of Object.entries(spec.filterable ?? {})) {
    const value = input[name];

    if (value === undefined || value === null || value === '') {
      continue;
    }

    const path = field.path ?? name;
    filter[path] =
      field.multiple === true ? castMultiple(name, field, value) : castValue(name, field, value);
  }

  if (spec.dateField !== undefined && (input.from !== undefined || input.to !== undefined)) {
    const range = parseDateRange(
      {
        from: typeof input.from === 'string' ? input.from : undefined,
        to: typeof input.to === 'string' ? input.to : undefined,
      },
      spec.maxRangeDays === undefined ? {} : { maxDays: spec.maxRangeDays },
    );

    filter[spec.dateField] = mongoose.trusted({ $gte: range.start, $lte: range.end });
  }

  if (
    spec.searchable !== undefined &&
    spec.searchable.length > 0 &&
    typeof input.search === 'string' &&
    input.search.trim().length > 0
  ) {
    Object.assign(filter, buildSearch(input.search, spec.searchable));
  }

  return {
    filter,
    sort: buildSort(input.sort, spec),
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

/**
 * A date-range filter for one field, for the report endpoints that need a range
 * without the rest of the list machinery.
 *
 * Thin on purpose: the interesting work — the Kathmandu day boundaries, the
 * inclusive upper bound, the span ceiling — lives in `utils/date.ts`, and this
 * only shapes the result into a MongoDB condition.
 */
export function dateRangeFilter(
  field: string,
  input: { from?: string | undefined; to?: string | undefined },
  maxDays?: number,
): Record<string, unknown> {
  const range = parseDateRange(input, maxDays === undefined ? {} : { maxDays });
  return { [field]: mongoose.trusted({ $gte: range.start, $lte: range.end }) };
}

/**
 * A filter for one whole Kathmandu business day. The day-close screen and the
 * daily cash report both want exactly this.
 */
export function businessDayFilter(field: string, date: Date): Record<string, unknown> {
  return {
    [field]: mongoose.trusted({
      $gte: startOfBusinessDay(date),
      $lte: endOfBusinessDay(date),
    }),
  };
}
