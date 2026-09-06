import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * What a branch-scoped query is allowed to see.
 *
 * `branch` users see exactly one branch. `headOffice` users see all of them.
 * There is deliberately no third value: "sees two of the five branches" is a
 * permission model this business does not have, and inventing the shape for it
 * now would mean every filter site has to handle a case that never occurs.
 */
export type ActorScope = 'branch' | 'headOffice';

/**
 * The authenticated caller, as much of them as the data layer needs.
 *
 * Ids are strings rather than ObjectIds so this module stays free of a mongoose
 * import — it is imported by the logger, which runs before any database code.
 * `branchScope.ts` casts them once, on the way into a query.
 */
export interface RequestActor {
  readonly userId: string;
  /**
   * The branch this user belongs to, or null for head office.
   *
   * Null is only legitimate alongside `scope: 'headOffice'`. A branch-scoped
   * actor with a null branchId is a bug in the auth middleware, and
   * `branchScope.ts` treats it as one rather than quietly widening access.
   */
  readonly branchId: string | null;
  readonly scope: ActorScope;
}

/**
 * Per-request state that any module can read without it being threaded through
 * every function signature.
 *
 * ## Why `actor` is mutable when everything else is readonly
 *
 * The context is established by `middleware/request-context.ts`, which runs
 * first so that every later log line carries a request id. Authentication runs
 * later — it has to, since it needs the parsed headers and a database round
 * trip. So the identity is simply not known at the moment the store is created.
 *
 * The alternative is for the auth middleware to call `storage.run()` again with
 * a fresh context. That works, but it makes the context two objects that must
 * be kept in agreement, and anything holding a reference to the first one keeps
 * seeing an anonymous request forever. One object with one mutable slot, filled
 * exactly once by exactly one middleware, is the smaller thing to reason about.
 *
 * `actor` is `null`, never `undefined`, and the distinction carries meaning:
 * a null actor inside a request means "not authenticated", whereas no context
 * at all means "not in a request" — a seed script or a cron job. `branchScope`
 * treats those two very differently, and could not if they looked the same.
 */
export interface RequestContext {
  readonly requestId: string;
  /** Client IP, for the audit trail. Null when it cannot be determined. */
  readonly ip: string | null;
  /** Truncated User-Agent, for the audit trail. Null when absent. */
  readonly userAgent: string | null;
  /** Filled in by the auth middleware. Null until then, and for public routes. */
  actor: RequestActor | null;
}

/** What a caller supplies; the mutable and derived parts are filled in here. */
export interface RequestContextInput {
  requestId: string;
  ip?: string | null;
  userAgent?: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` (and everything it awaits) with a fresh context attached. */
export function runWithRequestContext<T>(input: RequestContextInput, fn: () => T): T {
  const context: RequestContext = {
    requestId: input.requestId,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
    actor: null,
  };

  return storage.run(context, fn);
}

/** The current request's context, or undefined outside a request (startup, jobs). */
export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * True when the current call stack is handling an HTTP request.
 *
 * The security-relevant question, and the reason this is separate from
 * `getRequestActor()`: "inside a request but not authenticated" must fail
 * closed, while "outside a request altogether" is a seed script or a scheduled
 * job and has no branch to be scoped to.
 */
export function isInRequestContext(): boolean {
  return storage.getStore() !== undefined;
}

/** Convenience accessor for the most commonly needed field. */
export function getRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

/** The authenticated caller, or null outside a request and before auth runs. */
export function getRequestActor(): RequestActor | null {
  return storage.getStore()?.actor ?? null;
}

/**
 * Records who the caller is. Called once per request, by the auth middleware.
 *
 * Throws outside a request rather than doing nothing: the only way to reach
 * this without a context is a wiring mistake — auth mounted ahead of
 * `requestContext` — and that mistake produces an application where every
 * branch filter silently falls back to the unauthenticated path. It should
 * fail at the first request, loudly, not at the first data leak.
 */
export function setRequestActor(actor: RequestActor | null): void {
  const context = storage.getStore();

  if (context === undefined) {
    throw new Error(
      'setRequestActor() was called outside a request context. The requestContext ' +
        'middleware must be registered before any middleware that authenticates.',
    );
  }

  context.actor = actor;
}
