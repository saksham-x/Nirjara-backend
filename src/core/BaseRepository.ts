import mongoose, {
  Types,
  type ClientSession,
  type FilterQuery,
  type HydratedDocument,
  type Model,
  type PopulateOptions,
  type ProjectionType,
  type Query,
  type SortOrder,
  type UpdateQuery,
} from 'mongoose';

import { ApiError } from '@/core/api-error.js';
import { crossBranch } from '@/core/branchScope.js';
import { onlyDeleted, withDeleted } from '@/core/plugins/softDelete.js';
import { buildPaginationMeta, type PaginationMeta } from '@/core/response.js';
import { getRequestActor } from '@/core/request-context.js';

/**
 * The data-access layer every feature module's repository extends.
 *
 * ## What it is for
 *
 * Three things, in order of importance:
 *
 * 1. **One place that knows the scoping conventions.** Soft deletion and branch
 *    isolation are enforced by mongoose middleware, but every method here has
 *    to opt into them correctly — a restore has to look at deleted documents, a
 *    consolidated report has to look across branches. Getting that right once
 *    here is better than getting it right in each of twenty repositories.
 *
 * 2. **Session passthrough on every write.** B6 finalises a bill by writing the
 *    bill, its lines, a stock movement and a loyalty adjustment. Either all four
 *    happen or none do. That is only possible if every write method can be
 *    handed a `ClientSession`, so every one of them can be.
 *
 * 3. **Pagination that already matches the response envelope.** `paginate()`
 *    returns the exact `meta` shape `sendPaginated` emits, so a controller is a
 *    one-liner and no two endpoints invent slightly different page metadata.
 *
 * ## What it is deliberately not
 *
 * Not a query DSL, and not an abstraction over mongoose. The model is
 * `protected`, so a repository that needs an aggregation, a `bulkWrite` or a
 * cursor writes it against mongoose directly and keeps the plainest possible
 * relationship with the driver. Wrapping everything would mean re-implementing
 * mongoose badly and then debugging the wrapper instead of the query.
 *
 * There is also no hard delete. Removing a row is not an operation this system
 * should make convenient — see `plugins/softDelete.ts` for why — so purging is
 * left to a deliberate, hand-written script.
 */

/** Anything that can name a document. */
export type IdLike = Types.ObjectId | string;

export interface SessionOptions {
  /** Joins an open transaction. Every write method accepts one. */
  session?: ClientSession | undefined;
}

/**
 * Opt-outs from the automatic filters. Each one maps to a helper in
 * `softDelete.ts` or `branchScope.ts`; they are surfaced here so a repository
 * method can pass them through without importing either module.
 */
export interface ScopeOptions {
  /** Include soft-deleted documents. */
  withDeleted?: boolean | undefined;
  /** Return only soft-deleted documents. */
  onlyDeleted?: boolean | undefined;
  /**
   * Query across every branch.
   *
   * The one option on this type that is a security decision. It exists so a
   * consolidated report can be written against a repository rather than around
   * it, and every use of it should be as deliberate as `crossBranch()` itself.
   */
  crossBranch?: boolean | undefined;
}

/** Population is either one path, several, or a full options object. */
export type PopulateInput = string | string[] | PopulateOptions | PopulateOptions[];

export interface ReadOptions<T> extends SessionOptions, ScopeOptions {
  select?: ProjectionType<T> | undefined;
  sort?: Record<string, SortOrder> | undefined;
  populate?: PopulateInput | undefined;
  limit?: number | undefined;
  skip?: number | undefined;
}

export type WriteOptions = SessionOptions & ScopeOptions;

export interface PaginationInput {
  page: number;
  limit: number;
}

/**
 * A page of results.
 *
 * `meta` is `PaginationMeta` from the response layer rather than a
 * repository-specific shape, so a controller can hand it straight to
 * `sendPaginated` — and so the derived fields (`totalPages`, `hasNextPage`) are
 * computed by the same function for every endpoint.
 */
export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

/** `exactOptionalPropertyTypes` makes `{ session: undefined }` a type error. */
function sessionOption(session: ClientSession | undefined): { session?: ClientSession } {
  return session === undefined ? {} : { session };
}

/**
 * Validates an id before it reaches the database.
 *
 * A malformed id would otherwise become a mongoose `CastError`, which the error
 * handler already turns into a clean 400 — so this is not about correctness. It
 * is about not paying a round trip, and about the message: "Invalid identifier"
 * with the field named beats "Cast to ObjectId failed for value ... at path
 * _id", which is a database error message shown to a receptionist.
 */
export function toObjectId(id: IdLike, field = 'id'): Types.ObjectId {
  if (id instanceof Types.ObjectId) {
    return id;
  }

  if (!Types.ObjectId.isValid(id)) {
    throw ApiError.badRequest(`Invalid ${field}`, {
      code: 'INVALID_IDENTIFIER',
      details: { field },
    });
  }

  return new Types.ObjectId(id);
}

export class BaseRepository<T> {
  /**
   * Protected, not private: a subclass needs it for the queries this class
   * deliberately does not wrap. Not public, because a service reaching past its
   * repository into the model is how the scoping conventions get bypassed.
   */
  protected readonly model: Model<T>;

  constructor(model: Model<T>) {
    this.model = model;
  }

  /** The model's name, for error messages. */
  protected get name(): string {
    return this.model.modelName;
  }

  /* --- shared query shaping ---------------------------------------------- */

  /**
   * Applies the scope opt-outs, the session and the read shaping to a query.
   *
   * Every read in this class goes through here, which is what makes "did we
   * remember to opt this query out of the branch filter?" a question with one
   * answer instead of ten.
   */
  protected applyOptions<Q extends Query<unknown, unknown>>(query: Q, options: ReadOptions<T>): Q {
    if (options.crossBranch === true) {
      crossBranch(query);
    }

    if (options.onlyDeleted === true) {
      onlyDeleted(query);
    } else if (options.withDeleted === true) {
      withDeleted(query);
    }

    if (options.session !== undefined) {
      query.session(options.session);
    }

    if (options.select !== undefined) {
      query.select(options.select);
    }

    if (options.sort !== undefined) {
      query.sort(options.sort);
    }

    if (options.skip !== undefined) {
      query.skip(options.skip);
    }

    if (options.limit !== undefined) {
      query.limit(options.limit);
    }

    if (options.populate !== undefined) {
      /* Two overloads, split on the one shape that only the first accepts. */
      if (typeof options.populate === 'string') {
        query.populate(options.populate);
      } else {
        query.populate(options.populate);
      }
    }

    return query;
  }

  /** The write-side equivalent: scope opt-outs and the session, nothing else. */
  protected applyWriteOptions<Q extends Query<unknown, unknown>>(
    query: Q,
    options: WriteOptions,
  ): Q {
    return this.applyOptions(query, options);
  }

  /* --- reads --------------------------------------------------------------- */

  async findById(id: IdLike, options: ReadOptions<T> = {}): Promise<HydratedDocument<T> | null> {
    const query = this.model.findById(toObjectId(id));
    return this.applyOptions(query, options).exec() as Promise<HydratedDocument<T> | null>;
  }

  /**
   * `findById`, but a miss is a 404 rather than a null.
   *
   * Worth having as its own method because "not found" and "not visible to
   * you" are the same result here — a document in another branch is filtered
   * out before this ever sees it — and every caller would otherwise write the
   * same three lines.
   */
  async findByIdOrFail(id: IdLike, options: ReadOptions<T> = {}): Promise<HydratedDocument<T>> {
    const found = await this.findById(id, options);

    if (found === null) {
      throw ApiError.notFound(`${this.name} not found`);
    }

    return found;
  }

  async findOne(
    filter: FilterQuery<T> = {},
    options: ReadOptions<T> = {},
  ): Promise<HydratedDocument<T> | null> {
    const query = this.model.findOne(filter);
    return this.applyOptions(query, options).exec() as Promise<HydratedDocument<T> | null>;
  }

  async findMany(
    filter: FilterQuery<T> = {},
    options: ReadOptions<T> = {},
  ): Promise<HydratedDocument<T>[]> {
    const query = this.model.find(filter);
    return this.applyOptions(query, options).exec() as Promise<HydratedDocument<T>[]>;
  }

  async count(filter: FilterQuery<T> = {}, options: ReadOptions<T> = {}): Promise<number> {
    /* countDocuments, never estimatedDocumentCount: the latter takes no filter,
       so it cannot be branch-scoped, and `branchScopePlugin` refuses it. */
    const query = this.model.countDocuments(filter);
    return this.applyOptions(query, options).exec();
  }

  /**
   * Whether anything matches.
   *
   * Built from `findOne` with a bare `_id` projection rather than from
   * `Model.exists()`, so it unambiguously runs the `findOne` middleware that
   * enforces branch and soft-delete scoping. "Does this phone number already
   * exist?" must mean "in my branch", and a cheaper query that quietly answered
   * for every branch would be a leak dressed as an optimisation.
   */
  async exists(filter: FilterQuery<T> = {}, options: ReadOptions<T> = {}): Promise<boolean> {
    const query = this.model.findOne(filter).select({ _id: 1 }).lean();
    const found = await this.applyOptions(query, options).exec();
    return found !== null;
  }

  /**
   * A page of results plus the metadata the response envelope wants.
   *
   * ## Why the count is not always parallel with the fetch
   *
   * Without a session the two run together, because they are independent and
   * the page is only as fast as the slower of them. With a session they must
   * not: a MongoDB `ClientSession` is a single logical connection and does not
   * support concurrent operations — issuing both at once inside a transaction
   * raises "Cannot use a session that has ended" or a similar driver error
   * depending on timing, which is a horrible bug to reproduce. Sequential is
   * slower and correct.
   */
  async paginate(
    filter: FilterQuery<T> = {},
    pagination: PaginationInput,
    options: ReadOptions<T> = {},
  ): Promise<PaginatedResult<HydratedDocument<T>>> {
    const { page, limit } = pagination;
    const skip = (page - 1) * limit;

    const readOptions: ReadOptions<T> = { ...options, skip, limit };

    const runFind = (): Promise<HydratedDocument<T>[]> => this.findMany(filter, readOptions);
    /* The count must not inherit skip/limit — it counts the whole filter. */
    const runCount = (): Promise<number> => this.count(filter, options);

    const [data, total] =
      options.session === undefined
        ? await Promise.all([runFind(), runCount()])
        : [await runFind(), await runCount()];

    return { data, meta: buildPaginationMeta({ page, limit, total }) };
  }

  /* --- writes -------------------------------------------------------------- */

  /**
   * Creates one document.
   *
   * `Model.create` is called with an array even for a single document, because
   * that is the only overload that accepts options — and therefore the only one
   * that can join a transaction. The single-document form silently ignores a
   * session, which is exactly the kind of quiet failure that makes a
   * "transactional" write not be one.
   *
   * `branchId` does not have to be supplied: `branchScopePlugin` stamps it from
   * the request context during validation, and rejects a value that names a
   * different branch.
   */
  async create(data: Partial<T>, options: WriteOptions = {}): Promise<HydratedDocument<T>> {
    const [created] = await this.model.create([data], sessionOption(options.session));

    if (created === undefined) {
      /* Not reachable with a one-element input, but `create` is typed as
         returning an array and `noUncheckedIndexedAccess` is on for a reason. */
      throw ApiError.internal(`Failed to create ${this.name}`);
    }

    return created;
  }

  /**
   * Updates one document by id and returns the result.
   *
   * `new: true` so the caller gets the updated document, which is what every
   * call site wants and the opposite of mongoose's default.
   *
   * `runValidators` with `context: 'query'` so schema validation applies to
   * updates as well as saves. Mongoose leaves this off by default, which means
   * a field that a schema declares `min: 0` can be driven negative through
   * `findOneAndUpdate` — the sort of thing that turns up as impossible stock
   * levels months later. `context: 'query'` is required alongside it, or a
   * custom validator that reads `this` sees the query rather than a document.
   */
  async updateById(
    id: IdLike,
    update: UpdateQuery<T>,
    options: WriteOptions = {},
  ): Promise<HydratedDocument<T> | null> {
    const query = this.model.findOneAndUpdate({ _id: toObjectId(id) }, update, {
      new: true,
      runValidators: true,
      context: 'query',
    });

    return this.applyWriteOptions(query, options).exec() as Promise<HydratedDocument<T> | null>;
  }

  /** `updateById`, but a miss is a 404. */
  async updateByIdOrFail(
    id: IdLike,
    update: UpdateQuery<T>,
    options: WriteOptions = {},
  ): Promise<HydratedDocument<T>> {
    const updated = await this.updateById(id, update, options);

    if (updated === null) {
      throw ApiError.notFound(`${this.name} not found`);
    }

    return updated;
  }

  /**
   * Soft-deletes one document by id.
   *
   * Written as a `findOneAndUpdate` rather than by loading the document and
   * calling its `softDelete()` method: one round trip instead of two, and it
   * takes a session, which the instance method's `save()` would need to be
   * handed separately anyway.
   *
   * The actor comes from the request context, so a delete performed by a
   * logged-in user records who did it with nothing passed at the call site.
   */
  async deleteById(id: IdLike, options: WriteOptions = {}): Promise<HydratedDocument<T> | null> {
    const actor = getRequestActor();

    const update = {
      $set: {
        deletedAt: new Date(),
        deletedBy: actor === null ? null : toObjectId(actor.userId, 'userId'),
      },
    } as UpdateQuery<T>;

    const query = this.model.findOneAndUpdate({ _id: toObjectId(id) }, update, {
      new: true,
    });

    return this.applyWriteOptions(query, options).exec() as Promise<HydratedDocument<T> | null>;
  }

  /** `deleteById`, but a miss is a 404. */
  async deleteByIdOrFail(id: IdLike, options: WriteOptions = {}): Promise<HydratedDocument<T>> {
    const deleted = await this.deleteById(id, options);

    if (deleted === null) {
      throw ApiError.notFound(`${this.name} not found`);
    }

    return deleted;
  }

  /**
   * Restores a soft-deleted document.
   *
   * `withDeleted` is forced on rather than left to the caller: the one document
   * this method exists to reach is, by definition, filtered out of every query
   * by default. Without it the method could never find anything, which is the
   * kind of bug that looks like "restore is broken" and takes an afternoon.
   */
  async restoreById(id: IdLike, options: WriteOptions = {}): Promise<HydratedDocument<T> | null> {
    const update = { $set: { deletedAt: null, deletedBy: null } } as UpdateQuery<T>;

    const query = this.model.findOneAndUpdate({ _id: toObjectId(id) }, update, {
      new: true,
    });

    return this.applyWriteOptions(query, {
      ...options,
      withDeleted: true,
      onlyDeleted: false,
    }).exec() as Promise<HydratedDocument<T> | null>;
  }

  /** `restoreById`, but a miss is a 404. */
  async restoreByIdOrFail(id: IdLike, options: WriteOptions = {}): Promise<HydratedDocument<T>> {
    const restored = await this.restoreById(id, options);

    if (restored === null) {
      throw ApiError.notFound(`${this.name} not found`);
    }

    return restored;
  }
}

/**
 * Runs `fn` inside a transaction, retrying the transient failures MongoDB
 * expects a client to retry.
 *
 * Provided here rather than left to each call site because `withTransaction`
 * has two sharp edges that are easy to get wrong and expensive to get wrong in
 * a billing path:
 *
 *  - The callback **must** be idempotent. The driver may run it more than once:
 *    a `TransientTransactionError` (a write conflict, a replica set election)
 *    is retried automatically, from the top. Anything the callback does outside
 *    the session — sending an SMS, incrementing an in-memory counter — can
 *    therefore happen twice. Do the side effects after the transaction returns.
 *
 *  - Every operation inside it must be passed the session. An operation that
 *    forgets is not part of the transaction, will not roll back, and will not
 *    complain. That is why every write method on `BaseRepository` takes one.
 *
 * Transactions require a replica set. The development setup and Atlas are both
 * replica sets, and the tests run against `MongoMemoryReplSet` for this reason.
 */
export async function withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();

  try {
    let result: T | undefined;

    await session.withTransaction(async () => {
      result = await fn(session);
    });

    /* `withTransaction` resolves only if the callback ran and committed, so the
       assignment above has happened. The cast keeps that fact in one place
       rather than making every caller handle an impossible undefined. */
    return result as T;
  } finally {
    await session.endSession();
  }
}
