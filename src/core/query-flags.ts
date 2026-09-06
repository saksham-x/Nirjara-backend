import type { Types } from 'mongoose';

/**
 * Per-query opt-outs from the automatic filters that `softDelete` and
 * `branchScope` install.
 *
 * ## Why these live on `_mongooseOptions` and not on `options`
 *
 * A mongoose query has two option bags. `query.options` is passed through to
 * the MongoDB driver, so an unrecognised key there travels to the server and is
 * at best ignored and at worst rejected. `query._mongooseOptions` is mongoose's
 * own bag for options it handles itself: it is declared in mongoose's public
 * type definitions, it is copied by `query.clone()` and `query.merge()`, and
 * `_optionsForExec()` never reads it. That makes it the right place for a flag
 * that only our own middleware cares about.
 *
 * An `Aggregate` has no equivalent bag — `aggregate.options` goes straight to
 * the driver — so aggregates carry the flags on a symbol-keyed property
 * instead. A symbol cannot collide with anything mongoose or the driver does,
 * and nothing enumerates it.
 *
 * ## Why flags rather than a filter the caller writes by hand
 *
 * Every one of these turns a safe default off. Keeping them in one small,
 * greppable module means a security review can answer "where is branch
 * isolation bypassed?" by searching for the four exported helpers, rather than
 * by reading every query in the codebase.
 */
export interface ScopeFlags {
  /** Include soft-deleted documents alongside live ones. */
  includeDeleted?: boolean;
  /** Return *only* soft-deleted documents. Implies `includeDeleted`. */
  onlyDeleted?: boolean;
  /** Skip branch filtering entirely. Reserved for consolidated reporting. */
  crossBranch?: boolean;
  /** Pin this query to one branch, whatever the ambient context says. */
  branchId?: Types.ObjectId;
  /**
   * Set by the aggregate hooks once they have injected their `$match`.
   *
   * Aggregate middleware re-runs on every `exec()`, and an `Aggregate` may be
   * executed more than once. Without this the pipeline would grow a duplicate
   * stage each time — correct, but confusing to anyone reading an explain plan.
   * Internal to the plugins; nothing outside them should set it.
   */
  softDeleteApplied?: boolean;
  /** As `softDeleteApplied`, for the branch filter. */
  branchScopeApplied?: boolean;
}

/**
 * Structural stand-in for a mongoose `Query`.
 *
 * Written structurally rather than as `Query<...>` so these helpers accept a
 * query of any result type without the call site having to name six type
 * parameters, and without `any` appearing in the public surface.
 */
export interface FlaggableQuery {
  _mongooseOptions: Record<string, unknown>;
}

/** Structural stand-in for a mongoose `Aggregate`. */
export interface FlaggableAggregate {
  pipeline(): unknown[];
}

const QUERY_FLAGS_KEY = 'nirjaraScopeFlags';
const AGGREGATE_FLAGS_KEY = Symbol.for('nirjara.scopeFlags');

function isScopeFlags(value: unknown): value is ScopeFlags {
  return typeof value === 'object' && value !== null;
}

/** The flags set on a query, or an empty object. Never null. */
export function readQueryFlags(query: FlaggableQuery): ScopeFlags {
  const value = query._mongooseOptions[QUERY_FLAGS_KEY];
  return isScopeFlags(value) ? value : {};
}

/** Merges flags into a query and returns it, so calls can be chained. */
export function setQueryFlags<Q extends FlaggableQuery>(query: Q, flags: ScopeFlags): Q {
  query._mongooseOptions[QUERY_FLAGS_KEY] = { ...readQueryFlags(query), ...flags };
  return query;
}

interface AggregateFlagCarrier {
  [AGGREGATE_FLAGS_KEY]?: ScopeFlags;
}

/** The flags set on an aggregation, or an empty object. Never null. */
export function readAggregateFlags(aggregate: FlaggableAggregate): ScopeFlags {
  const value = (aggregate as AggregateFlagCarrier)[AGGREGATE_FLAGS_KEY];
  return isScopeFlags(value) ? value : {};
}

/** Merges flags into an aggregation and returns it, so calls can be chained. */
export function setAggregateFlags<A extends FlaggableAggregate>(
  aggregate: A,
  flags: ScopeFlags,
): A {
  (aggregate as A & AggregateFlagCarrier)[AGGREGATE_FLAGS_KEY] = {
    ...readAggregateFlags(aggregate),
    ...flags,
  };
  return aggregate;
}
