import { AsyncLocalStorage } from 'node:async_hooks';

import {
  Schema,
  Types,
  type Aggregate,
  type CallbackWithoutResultAndOptionalError,
  type MongooseDistinctQueryMiddleware,
  type MongooseQueryOrDocumentMiddleware,
  type Query,
} from 'mongoose';

import { ApiError } from '@/core/api-error.js';
import { prependPipelineMatch } from '@/core/plugins/softDelete.js';
import {
  readAggregateFlags,
  readQueryFlags,
  setAggregateFlags,
  setQueryFlags,
  type FlaggableAggregate,
  type FlaggableQuery,
} from '@/core/query-flags.js';
import { getRequestActor, isInRequestContext } from '@/core/request-context.js';

/**
 * Branch isolation.
 *
 * ## The thing this file exists to prevent
 *
 * Every business collection belongs to a branch. A receptionist at Durbarmarg
 * must never see Lalitpur's customers, appointments, bills or revenue — not by
 * guessing an id, not through a report endpoint, not through a filter someone
 * forgot to write. Getting this wrong is not a bug that produces a wrong
 * number; it is one salon branch reading another's book of business.
 *
 * ## The design, in one sentence
 *
 * The filter is injected by query middleware from ambient request state, so the
 * safe behaviour is what you get for writing no code at all, and every way of
 * *not* getting it is a named function you have to call on purpose.
 *
 * ### Why not enforce it at the call site
 *
 * Because "remember to add `branchId`" is a rule with two hundred enforcement
 * points and no failure signal. A missing filter does not throw, does not fail
 * a test written against a single-branch fixture, and does not look wrong in
 * review. It just returns more rows than it should, and the first person to
 * notice is a customer.
 *
 * ### Why not a database per branch
 *
 * That is the other real answer, and for a larger tenancy model it would be the
 * right one. It is rejected here because head office needs consolidated
 * reporting across branches as a first-class feature, and cross-database joins
 * and transactions in MongoDB are awkward enough that every report would end up
 * merging in application code.
 *
 * ## The five states, and what each one does
 *
 * | Ambient state                       | Effect                    |
 * | ----------------------------------- | ------------------------- |
 * | Explicit override in scope          | that branch, or no filter |
 * | Branch-scoped user                  | `branchId = their branch` |
 * | Head-office user                    | no filter                 |
 * | No request context (seed, cron)     | no filter                 |
 * | In a request, no authenticated user | **refused, 403**          |
 *
 * The last two rows are the interesting pair, and the reason
 * `isInRequestContext()` exists separately from `getRequestActor()`. Outside a
 * request there is no user and no branch and nothing to isolate from — a seed
 * script or a nightly job legitimately operates on everything. Inside a request
 * with no authenticated user the *same* absence means something entirely
 * different: either the route is public, or authentication did not run.
 * Treating that as "no filter" would turn a middleware-ordering mistake into a
 * silent and total loss of branch isolation. So it fails closed, and a public
 * route that genuinely needs data has to name the branch it is serving:
 *
 * ```ts
 * // B7 public booking: the branch comes from the URL, not from a session.
 * const services = await runWithBranchScope(branchId, () => Service.find({ active: true }));
 * ```
 *
 * That is not a burden, it is the point: a public endpoint stating which
 * branch's data it is about is exactly the code we want to read.
 *
 * ## The escape hatches, and how to audit them
 *
 * Four, all deliberately verbose, all greppable:
 *
 *  - `crossBranch(query)` — one query, across every branch.
 *  - `crossBranchAggregate(agg)` — one aggregation, across every branch.
 *  - `runAcrossBranches(fn)` — a block of work, across every branch.
 *  - `runWithBranchScope(id, fn)` — a block of work pinned to one branch.
 *
 * A security review of branch isolation is therefore: grep for those four
 * names, and check that each use is a consolidated report, a public endpoint
 * naming its own branch, a scheduled job, or the auth middleware looking a user
 * up before it can know which branch they are in. There is no fifth legitimate
 * reason, and a reviewer who finds one should be suspicious of it.
 *
 * ## What this does NOT cover
 *
 *  - `Model.bulkWrite()` — no mongoose middleware runs for it. Use
 *    `branchFilter()` to build the condition by hand.
 *  - `$lookup` / `$unionWith` sub-pipelines, which mongoose does not hook. A
 *    join across collections must repeat the `branchId` match itself.
 *  - `Model.estimatedDocumentCount()`, which takes no filter at all. The plugin
 *    makes it throw rather than let it return a cross-branch total.
 *  - Raw driver access through `Model.collection.*`.
 */

/* ------------------------------------------------------------------------- *
 * Ambient scope override
 * ------------------------------------------------------------------------- */

/**
 * An explicit scope, in force for a block of work.
 *
 * `kind: 'all'` is the cross-branch escape hatch; `kind: 'branch'` pins to one
 * branch regardless of who the caller is. Both override the request context,
 * which is what makes them useful and why they are named the way they are.
 */
type ScopeOverride = { kind: 'all' } | { kind: 'branch'; branchId: Types.ObjectId };

/**
 * A second AsyncLocalStorage rather than a field on the request context.
 *
 * `storage.run()` restores the previous value when the callback finishes, which
 * gives correct nesting for free: a cross-branch report that internally calls a
 * branch-pinned helper gets exactly the scope each level asked for, and neither
 * has to remember to put anything back — including when one of them throws. A
 * mutable field on the request context would need manual save/restore and would
 * leak on an early return.
 *
 * It is also independent of HTTP, so a cron job can pin itself to each branch
 * in turn without inventing a fake request.
 */
const overrideStorage = new AsyncLocalStorage<ScopeOverride>();

function toBranchObjectId(value: Types.ObjectId | string): Types.ObjectId {
  if (value instanceof Types.ObjectId) {
    return value;
  }

  if (!Types.ObjectId.isValid(value)) {
    throw ApiError.badRequest('Invalid branch identifier', { code: 'INVALID_BRANCH_ID' });
  }

  return new Types.ObjectId(value);
}

/**
 * Runs `fn` with branch filtering switched off.
 *
 * For consolidated reporting, and for the narrow set of internal lookups that
 * legitimately precede knowing which branch the caller belongs to — B1's auth
 * middleware resolving a token to a user is the canonical example.
 *
 * ## Why this is async, and why it awaits `fn()` inside the scope
 *
 * A mongoose `Query` does nothing when it is constructed; the middleware that
 * reads this scope runs at `exec()`. So if this were synchronous,
 *
 * ```ts
 * const q = runAcrossBranches(() => Bill.find({}));   // scope torn down here
 * await q;                                            // ...so this is filtered
 * ```
 *
 * would silently do the wrong thing. Awaiting the callback's result *inside*
 * the scope forces execution to happen while the override is in force, so
 * returning an un-awaited query from `fn` works the way anyone would expect.
 * This is the single most important line in the file.
 */
export async function runAcrossBranches<T>(fn: () => T | Promise<T>): Promise<T> {
  return overrideStorage.run({ kind: 'all' }, async () => {
    /* The await is load-bearing, not stylistic — see the note above. */
    const result = await fn();
    return result;
  });
}

/**
 * Runs `fn` pinned to one branch, whoever the caller is.
 *
 * For public endpoints that name their branch, for cron jobs that iterate
 * branches, and for tests. Async for the same reason as `runAcrossBranches`.
 */
export async function runWithBranchScope<T>(
  branchId: Types.ObjectId | string,
  fn: () => T | Promise<T>,
): Promise<T> {
  return overrideStorage.run({ kind: 'branch', branchId: toBranchObjectId(branchId) }, async () => {
    const result = await fn();
    return result;
  });
}

/* ------------------------------------------------------------------------- *
 * Per-query escape hatches
 * ------------------------------------------------------------------------- */

/**
 * Exempts a single query from branch filtering.
 *
 * The surgical form, preferred over `runAcrossBranches` when exactly one query
 * needs it, because the exemption is then visible on the line it applies to:
 *
 * ```ts
 * const bills = await crossBranch(Bill.find({ finalisedAt: { $gte: from } }));
 * ```
 */
export function crossBranch<Q extends FlaggableQuery>(query: Q): Q {
  return setQueryFlags(query, { crossBranch: true });
}

/** Pins a single query to one branch, whatever the ambient context says. */
export function forBranch<Q extends FlaggableQuery>(
  query: Q,
  branchId: Types.ObjectId | string,
): Q {
  return setQueryFlags(query, { branchId: toBranchObjectId(branchId) });
}

/** Exempts a single aggregation from branch filtering. */
export function crossBranchAggregate<A extends FlaggableAggregate>(aggregate: A): A {
  return setAggregateFlags(aggregate, { crossBranch: true });
}

/* ------------------------------------------------------------------------- *
 * Resolving the effective scope
 * ------------------------------------------------------------------------- */

/** What the ambient state says a query is allowed to see. */
export type EffectiveScope =
  /** No filter: head office, an explicit escape hatch, or no request at all. */
  | { kind: 'all' }
  /** Filter to exactly this branch. */
  | { kind: 'branch'; branchId: Types.ObjectId }
  /** Refuse: inside a request, but nothing has said who the caller is. */
  | { kind: 'deny'; reason: string };

/**
 * The single place the rules in the table above are encoded.
 *
 * Exported so it can be tested directly, and so a caller that needs the
 * effective scope for something other than a query — a permission check, a
 * cache key — reads it from here rather than re-deriving it.
 *
 * Order matters. An explicit override wins over the request context, because
 * the override is the deliberate act and the context is the default.
 */
export function resolveScope(): EffectiveScope {
  const override = overrideStorage.getStore();

  if (override !== undefined) {
    return override;
  }

  const actor = getRequestActor();

  if (actor !== null) {
    if (actor.scope === 'headOffice') {
      return { kind: 'all' };
    }

    if (actor.branchId === null) {
      /* A branch-scoped user with no branch is a broken user record or a
         forged token. Widening to "every branch" would be the worst available
         reading of it. */
      return {
        kind: 'deny',
        reason: 'The authenticated user is branch-scoped but has no branch assigned',
      };
    }

    return { kind: 'branch', branchId: toBranchObjectId(actor.branchId) };
  }

  if (isInRequestContext()) {
    return {
      kind: 'deny',
      reason:
        'No authenticated user for this request. A public route must state which ' +
        'branch it serves with runWithBranchScope(); an internal lookup that must ' +
        'span branches must say so with runAcrossBranches().',
    };
  }

  /* Outside a request entirely: a seed script, the CLI, a scheduled job. There
     is no session to protect and no branch to scope to. */
  return { kind: 'all' };
}

function denied(reason: string): ApiError {
  return ApiError.forbidden(reason, { code: 'BRANCH_SCOPE_REQUIRED' });
}

/**
 * Builds a `branchId` condition for a hand-written filter — a `$lookup`
 * sub-pipeline or a `bulkWrite` operation, neither of which the middleware
 * below can reach.
 *
 * Returns an empty object when the effective scope is "all", so the same call
 * works unchanged for a head-office report. Throws on a denial, so a
 * hand-written query fails exactly the way an automatic one would.
 */
export function branchFilter(): Record<string, unknown> {
  const scope = resolveScope();

  if (scope.kind === 'deny') {
    throw denied(scope.reason);
  }

  return scope.kind === 'all' ? {} : { branchId: scope.branchId };
}

/* ------------------------------------------------------------------------- *
 * Plugin
 * ------------------------------------------------------------------------- */

/** The field the plugin adds. A model's document interface should extend this. */
export interface BranchScopeFields {
  branchId: Types.ObjectId;
}

export interface BranchScopePluginOptions {
  /**
   * Whether `branchId` is required. Defaults to true.
   *
   * Set false only for a collection that may legitimately hold head-office rows
   * with no branch. None exists yet, and each one would be a hole in the model
   * that should be argued for on its own merits.
   */
  required?: boolean;
  /** Model name for the reference. Defaults to 'Branch' (arrives in B1). */
  ref?: string;
  /**
   * Create the single-field index on `branchId`. Defaults to true.
   *
   * Models should *also* declare compound indexes with `branchId` first —
   * `{ branchId: 1, phone: 1 }` rather than `{ phone: 1 }` — because every
   * query this plugin touches carries a `branchId` equality, and an index that
   * does not lead with it cannot serve that query without a scan.
   */
  index?: boolean;
}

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

/** The minimum a document needs to look like for the write hooks to work. */
interface BranchScopedDocument {
  branchId: Types.ObjectId | null | undefined;
}

/** Adds `branchId` to a schema and enforces isolation on every query it serves. */
export function branchScopePlugin(schema: Schema, options: BranchScopePluginOptions = {}): void {
  const { required = true, ref = 'Branch', index = true } = options;

  schema.add({
    branchId: { type: Schema.Types.ObjectId, ref, required, index },
  });

  /* --- reads and writes through a Query ---------------------------------- */

  /**
   * Injects the branch filter.
   *
   * A per-query flag wins over the ambient scope, because it is the more local
   * and more deliberate statement.
   *
   * The filter is rebuilt with `setQuery` rather than added with `where()`, so
   * that whatever the caller wrote for `branchId` is *replaced*, unconditionally
   * and visibly, rather than merged under rules that depend on the runtime
   * types of both values. Everything else the caller wrote — including any
   * `$or` — is preserved and ANDed with the branch condition, so an `$or` arm
   * naming a different branch simply cannot match.
   *
   * Replacing rather than erroring is the right direction here: a branch user
   * who passes another branch's id gets their own branch's data, which is
   * exactly what "you can only see your branch" should mean. The write path
   * below makes the opposite choice, for reasons given there.
   */
  function applyBranchFilter(this: Query<unknown, unknown>): void {
    const flags = readQueryFlags(this);

    if (flags.crossBranch === true) {
      return;
    }

    const branchId = flags.branchId ?? resolveAmbientBranchId();

    if (branchId !== null) {
      this.setQuery({ ...this.getFilter(), branchId });
    }
  }

  /** Throws on a denial; null means "no filter". */
  function resolveAmbientBranchId(): Types.ObjectId | null {
    const scope = resolveScope();

    if (scope.kind === 'deny') {
      throw denied(scope.reason);
    }

    return scope.kind === 'branch' ? scope.branchId : null;
  }

  schema.pre(QUERY_HOOKS, applyBranchFilter);
  schema.pre(AMBIGUOUS_QUERY_HOOKS, { document: false, query: true }, applyBranchFilter);

  /**
   * `estimatedDocumentCount()` reads collection metadata and accepts no filter
   * whatsoever, so there is no way to scope it. Left alone it would hand a
   * branch user the combined row count of every branch — a small leak, but a
   * real one, and an easy mistake to make while making a dashboard faster.
   *
   * Refusing it outright beats returning a subtly wrong number.
   * `countDocuments()` is the scoped alternative, and is what the repository
   * uses.
   */
  schema.pre('estimatedDocumentCount', function refuseEstimatedCount(): void {
    throw ApiError.internal(
      'estimatedDocumentCount() cannot be branch-scoped, because it takes no ' +
        'filter. Use countDocuments() instead.',
      { code: 'UNSCOPEABLE_QUERY' },
    );
  });

  /* --- new and saved documents -------------------------------------------- */

  /**
   * Stamps `branchId` on a document being saved, and refuses a mismatched one.
   *
   * Hooked on `validate` rather than `save` so that the `required: true` above
   * sees the value this sets — validation is what would otherwise reject a
   * create that simply did not mention the branch.
   *
   * A *mismatch* is rejected rather than overwritten, which is the opposite of
   * the read path's choice and deliberately so. On a read, ignoring a foreign
   * branchId yields the caller's own data: surprising at worst. On a write,
   * silently rewriting the branch of a document that someone explicitly
   * addressed elsewhere would move a record between branches with nobody
   * saying so. That is an error, and should look like one.
   */
  schema.pre('validate', function stampBranch(this: BranchScopedDocument): void {
    const branchId = resolveAmbientBranchId();

    if (branchId === null) {
      return;
    }

    if (this.branchId == null) {
      this.branchId = branchId;
      return;
    }

    if (!this.branchId.equals(branchId)) {
      throw ApiError.forbidden('Cannot write a document belonging to another branch', {
        code: 'BRANCH_SCOPE_VIOLATION',
      });
    }
  });

  /**
   * The same rule for `insertMany`, which does not go through a Query and whose
   * documents are still plain objects at this point.
   *
   * Without it, a bulk import running in a branch session could write rows into
   * any branch it named. `next()` is called explicitly because the hook takes
   * arguments, and mongoose's hook runner waits for the callback in that case
   * rather than for a return value. A throw is fine: the runner catches it and
   * turns it into `next(error)`.
   */
  schema.pre(
    'insertMany',
    function stampBranchOnMany(
      this: unknown,
      next: CallbackWithoutResultAndOptionalError,
      docs: unknown,
    ): void {
      const branchId = resolveAmbientBranchId();

      if (branchId === null || !Array.isArray(docs)) {
        next();
        return;
      }

      for (const doc of docs as BranchScopedDocument[]) {
        if (doc.branchId == null) {
          doc.branchId = branchId;
        } else if (String(doc.branchId) !== String(branchId)) {
          throw ApiError.forbidden('Cannot write a document belonging to another branch', {
            code: 'BRANCH_SCOPE_VIOLATION',
          });
        }
      }

      next();
    },
  );

  /* --- aggregation --------------------------------------------------------- */

  /**
   * The branch filter for aggregations.
   *
   * Mechanically identical to the soft-delete aggregate hook — see the long
   * comment there for why the `$match` has to be spliced in at the front, and
   * what the first-stage exceptions are. This one matters more: a report is the
   * thing most likely to be written as an aggregation, and revenue is the thing
   * least acceptable to get wrong across branches.
   *
   * `$lookup` sub-pipelines remain uncovered. A report that joins two
   * collections must repeat the `branchId` match inside the join.
   */
  schema.pre('aggregate', function applyBranchFilterToPipeline(this: Aggregate<unknown>): void {
    const flags = readAggregateFlags(this);

    if (flags.crossBranch === true || flags.branchScopeApplied === true) {
      return;
    }

    const branchId = flags.branchId ?? resolveAmbientBranchId();

    setAggregateFlags(this, { branchScopeApplied: true });

    if (branchId !== null) {
      prependPipelineMatch(this.pipeline(), { branchId });
    }
  });
}
