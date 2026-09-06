import mongoose, {
  Schema,
  Types,
  type Aggregate,
  type MongooseDistinctQueryMiddleware,
  type MongooseQueryOrDocumentMiddleware,
  type PipelineStage,
  type Query,
  type SaveOptions,
} from 'mongoose';

import {
  readAggregateFlags,
  readQueryFlags,
  setAggregateFlags,
  setQueryFlags,
  type FlaggableAggregate,
  type FlaggableQuery,
} from '@/core/query-flags.js';
import { getRequestActor } from '@/core/request-context.js';

/**
 * Soft deletion.
 *
 * Nothing in a salon ERP should be erased. A deleted customer is still on last
 * month's bills, a deleted service still appears in completed appointments, and
 * a deleted staff member still has commission history. Hard-deleting any of
 * them turns a report into a page of dangling references, and the person who
 * pressed the button is usually not the person who finds out.
 *
 * So `delete` sets `deletedAt` and every read filters it out. The row stays,
 * the joins keep resolving, and an administrator can restore it.
 *
 * ## The shape of the guarantee
 *
 * Exclusion is installed as query middleware rather than left to call sites.
 * The point is that a developer who has never read this file, writing
 * `Customer.find({ phone })` in a feature module, gets the safe behaviour for
 * free. Remembering to add `deletedAt: null` at two hundred call sites is not a
 * mechanism; it is a hope.
 *
 * ## What this does NOT cover
 *
 *  - `Model.bulkWrite()` — mongoose runs no query middleware for it. Anything
 *    written through bulkWrite must add `deletedAt: null` itself.
 *  - `$lookup` and `$unionWith` sub-pipelines inside an aggregation. See the
 *    aggregate hook below.
 *  - Raw driver access via `Model.collection.*`, which bypasses mongoose
 *    entirely and is why nothing in this codebase should use it.
 */

/** Fields the plugin adds. A model's document interface should extend this. */
export interface SoftDeleteFields {
  /** When the document was soft-deleted. Null means live. */
  deletedAt: Date | null;
  /** Who deleted it. Null when unknown (a seed script, a cron job). */
  deletedBy: Types.ObjectId | null;
}

/** Instance methods the plugin adds. A model's methods interface should extend this. */
export interface SoftDeleteMethods {
  /**
   * Marks the document deleted and saves it.
   *
   * `userId` defaults to the caller from the request context, so an
   * authenticated delete records who did it without the call site passing
   * anything. Outside a request it is null, which is honest: a cron job did it.
   */
  softDelete(userId?: Types.ObjectId | string | null, options?: SaveOptions): Promise<this>;
  /** Clears the deletion marks and saves. */
  restore(options?: SaveOptions): Promise<this>;
  /** True when this document is soft-deleted. */
  isSoftDeleted(): boolean;
}

export interface SoftDeletePluginOptions {
  /**
   * Model name for the `deletedBy` reference. Defaults to 'User', which does
   * not exist until B1 — that is fine, a `ref` is only resolved by `populate()`.
   */
  deletedByRef?: string;
  /**
   * Create a partial index over deleted documents. Defaults to true.
   *
   * A plain index on `deletedAt` would be close to useless: virtually every
   * document has the same value (null), so the index cannot narrow anything
   * while the writes still pay to maintain it. The useful index is the mirror
   * image — a *partial* index covering only the rows where `deletedAt` is a
   * date. It is tiny, because deleted rows are rare, and it makes the one query
   * that genuinely needs it fast: the administrator's "show me what was deleted
   * so I can restore it" view.
   *
   * Live reads are served by each model's own compound indexes, which should
   * put `branchId` first.
   */
  partialIndex?: boolean;
}

/**
 * Matches live documents: `deletedAt` null, or the field absent entirely —
 * which is what MongoDB's equality-to-null means, and is what makes the plugin
 * safe to add to a collection that already has documents in it.
 */
function liveCondition(): null {
  return null;
}

/**
 * Matches deleted documents.
 *
 * `$type: 'date'` rather than `$ne: null`, for two reasons: `$ne` is not
 * permitted in a partial index filter, and using the same predicate for the
 * query and the index is what lets the planner actually use the index.
 *
 * `mongoose.trusted()` is required, and is the sharp edge of the global
 * `sanitizeFilter` setting (see `config/database.ts`). Without the marker,
 * sanitising would rewrite this to `{ deletedAt: { $eq: { $type: 'date' } } }`
 * — a filter that matches nothing, silently, which would make every restore
 * view look empty. Built fresh per call: `trusted()` marks the object it is
 * given, and mongoose casts query conditions in place, so a shared literal
 * would be a shared mutable.
 */
function deletedCondition(): Record<string, unknown> {
  return mongoose.trusted({ $type: 'date' });
}

/**
 * Query middleware runs for these. `updateOne` and `deleteOne` are ambiguous in
 * mongoose — they exist as both document and query middleware — so they are
 * registered separately, with the ambiguity spelled out.
 */
const QUERY_HOOKS: MongooseDistinctQueryMiddleware[] = [
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'replaceOne',
  'countDocuments',
  'distinct',
  'updateMany',
  'deleteMany',
];

const AMBIGUOUS_QUERY_HOOKS: MongooseQueryOrDocumentMiddleware[] = ['updateOne', 'deleteOne'];

/**
 * Aggregation stages MongoDB requires to be the first stage of a pipeline.
 * A `$match` cannot be prepended in front of one of these.
 */
const MUST_BE_FIRST_STAGES = new Set([
  '$geoNear',
  '$indexStats',
  '$collStats',
  '$changeStream',
  '$listSessions',
  '$documents',
  '$search',
  '$vectorSearch',
]);

/**
 * Inserts a `$match` at the front of a pipeline, respecting the stages MongoDB
 * requires to be first, and folding into `$geoNear`'s own `query` when it can.
 *
 * Shared with `branchScope.ts`, which needs exactly the same manoeuvre.
 */
export function prependPipelineMatch(
  pipeline: PipelineStage[],
  condition: Record<string, unknown>,
): void {
  const first = pipeline[0];

  if (first !== undefined && '$geoNear' in first) {
    /* $geoNear filters more cheaply through its own `query` option than through
       a following $match: the condition is applied during the geo search rather
       than to its results, so the search does not spend its result budget on
       documents that are about to be thrown away. */
    const geoNear: { query?: Record<string, unknown> } = first.$geoNear;
    geoNear.query = { ...geoNear.query, ...condition };
    return;
  }

  const mustBeFirst =
    first !== undefined && Object.keys(first).some((key) => MUST_BE_FIRST_STAGES.has(key));

  pipeline.splice(mustBeFirst ? 1 : 0, 0, { $match: condition });
}

function toObjectIdOrNull(
  value: Types.ObjectId | string | null | undefined,
): Types.ObjectId | null {
  if (value == null) {
    return null;
  }
  if (value instanceof Types.ObjectId) {
    return value;
  }
  return Types.ObjectId.isValid(value) ? new Types.ObjectId(value) : null;
}

/** The minimum a document needs to look like for the instance methods to work. */
interface SoftDeletableDocument {
  deletedAt: Date | null;
  deletedBy: Types.ObjectId | null;
  save(options?: SaveOptions): Promise<unknown>;
}

/* ------------------------------------------------------------------------- *
 * Opt-outs
 * ------------------------------------------------------------------------- */

/**
 * Includes soft-deleted documents in this query.
 *
 * ```ts
 * const all = await withDeleted(Customer.find({ phone }));
 * ```
 */
export function withDeleted<Q extends FlaggableQuery>(query: Q): Q {
  return setQueryFlags(query, { includeDeleted: true });
}

/**
 * Restricts this query to soft-deleted documents only — the administrator's
 * restore view.
 */
export function onlyDeleted<Q extends FlaggableQuery>(query: Q): Q {
  return setQueryFlags(query, { includeDeleted: true, onlyDeleted: true });
}

/** Includes soft-deleted documents in this aggregation. */
export function withDeletedAggregate<A extends FlaggableAggregate>(aggregate: A): A {
  return setAggregateFlags(aggregate, { includeDeleted: true });
}

/* ------------------------------------------------------------------------- *
 * Plugin
 * ------------------------------------------------------------------------- */

export function softDeletePlugin(schema: Schema, options: SoftDeletePluginOptions = {}): void {
  const { deletedByRef = 'User', partialIndex = true } = options;

  schema.add({
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: deletedByRef, default: null },
  });

  if (partialIndex) {
    /* A plain literal, not `deletedCondition()`: an index specification is not
       a query filter and never passes through sanitizeFilter. */
    schema.index({ deletedAt: 1 }, { partialFilterExpression: { deletedAt: { $type: 'date' } } });
  }

  /* --- instance methods -------------------------------------------------- */

  schema.methods.softDelete = async function softDelete(
    this: SoftDeletableDocument,
    userId?: Types.ObjectId | string | null,
    saveOptions?: SaveOptions,
  ): Promise<unknown> {
    /* `undefined` means "work it out from the request context"; an explicit
       `null` means "nobody", and is preserved. */
    const actorId = userId === undefined ? (getRequestActor()?.userId ?? null) : userId;

    this.deletedAt = new Date();
    this.deletedBy = toObjectIdOrNull(actorId);

    return this.save(saveOptions);
  };

  schema.methods.restore = async function restore(
    this: SoftDeletableDocument,
    saveOptions?: SaveOptions,
  ): Promise<unknown> {
    this.deletedAt = null;
    this.deletedBy = null;

    return this.save(saveOptions);
  };

  schema.methods.isSoftDeleted = function isSoftDeleted(this: SoftDeletableDocument): boolean {
    return this.deletedAt instanceof Date;
  };

  /* --- query middleware -------------------------------------------------- */

  /**
   * Adds the live-only condition unless this query opted out.
   *
   * The filter is rebuilt with `setQuery` rather than added with `where()`.
   * Both work, but `where()` routes through mongoose's `merge()`, whose
   * overwrite rules for an existing key depend on the runtime types of both
   * values. Spreading the current filter and writing `deletedAt` last is
   * unconditional and obvious: whatever the caller wrote for `deletedAt` is
   * replaced, and everything else — including any `$or` — is preserved and
   * ANDed with it.
   *
   * Replacing rather than intersecting is the safe direction: a hand-written
   * `deletedAt` filter that survived would be a way to reach deleted rows
   * without the explicit opt-in this module exists to require.
   *
   * `deleteMany` and `updateMany` are filtered too. That means a hard
   * `deleteMany()` will not touch already-soft-deleted rows unless it opts in,
   * so purging really does have to say so.
   */
  function applySoftDeleteFilter(this: Query<unknown, unknown>): void {
    const flags = readQueryFlags(this);

    if (flags.includeDeleted === true && flags.onlyDeleted !== true) {
      return;
    }

    this.setQuery({
      ...this.getFilter(),
      deletedAt: flags.onlyDeleted === true ? deletedCondition() : liveCondition(),
    });
  }

  schema.pre(QUERY_HOOKS, applySoftDeleteFilter);
  schema.pre(AMBIGUOUS_QUERY_HOOKS, { document: false, query: true }, applySoftDeleteFilter);

  /* --- aggregation middleware -------------------------------------------- */

  /**
   * Excludes soft-deleted documents from aggregations.
   *
   * ## How this hook works, and why it is the easy one to get wrong
   *
   * Aggregation does not go through `Query`, so none of the middleware above
   * runs for it. `Model.aggregate([{ $group: ... }])` would happily total up
   * deleted bills. The only lever is `pre('aggregate')`, where `this` is the
   * `Aggregate` object and `this.pipeline()` returns the **live, mutable**
   * stage array — mutating it in place is the documented way to change the
   * pipeline, and there is no setter.
   *
   * Three things have to be right:
   *
   * 1. **The `$match` must go at the front.** A pipeline is evaluated in order,
   *    so a `$match` appended after a `$group` filters the *totals*, not the
   *    inputs — it would drop whole groups rather than deleted documents, and
   *    quietly produce wrong money. Hence a `splice` at the front, never a
   *    `push`.
   *
   * 2. **Except where a stage is required to be first.** MongoDB rejects a
   *    pipeline whose `$geoNear`, `$search`, `$documents`, `$collStats`,
   *    `$indexStats`, `$changeStream` or `$listSessions` is not stage zero, so
   *    for those the filter goes at index 1 instead — see
   *    `prependPipelineMatch`.
   *
   * 3. **It must not be added twice.** Mongoose runs pre-aggregate hooks on
   *    every `exec()`, and an `Aggregate` can be executed more than once. A
   *    duplicate `$match` is harmless to the result but not to the reader, so a
   *    flag on the aggregate records that the filter is already in place.
   *
   * ## What it cannot reach
   *
   * A `$lookup` or `$unionWith` runs its own pipeline against another
   * collection, and this hook cannot see inside it — mongoose applies no
   * middleware to a sub-pipeline. A join that must exclude deleted rows has to
   * carry its own `$match`, in the sub-pipeline form of `$lookup`:
   *
   * ```ts
   * { $lookup: { from: 'bills', let: { id: '$_id' },
   *              pipeline: [{ $match: { deletedAt: null } }], as: 'bills' } }
   * ```
   */
  schema.pre('aggregate', function applySoftDeleteToPipeline(this: Aggregate<unknown>): void {
    const flags = readAggregateFlags(this);

    if (flags.includeDeleted === true || flags.softDeleteApplied === true) {
      return;
    }

    setAggregateFlags(this, { softDeleteApplied: true });
    prependPipelineMatch(this.pipeline(), { deletedAt: liveCondition() });
  });
}
