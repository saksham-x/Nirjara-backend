import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request state that any module can read without it being threaded through
 * every function signature.
 *
 * Kept deliberately small. Once B0.2 adds authentication this is where the
 * authenticated user and the active branch id will live, which is exactly why
 * it exists now: services and repositories will need the current branch for
 * tenant scoping, and passing it down by hand through every call would be
 * both noisy and easy to forget.
 */
export interface RequestContext {
  readonly requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` (and everything it awaits) with `context` attached. */
export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** The current request's context, or undefined outside a request (startup, jobs). */
export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Convenience accessor for the most commonly needed field. */
export function getRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}
