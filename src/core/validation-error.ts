import type { ZodError } from 'zod';

import { ApiError } from '@/core/api-error.js';

/** Which part of the request an issue came from. */
export type ValidationSource = 'body' | 'params' | 'query';

export interface ValidationIssue {
  /** Where the bad value was: 'body', 'params' or 'query'. */
  source: ValidationSource;
  /** Dotted path to the field, e.g. "items.0.quantity". "(root)" if the whole value is wrong. */
  path: string;
  /** Human-readable explanation. Safe to show a user. */
  message: string;
  /** Zod's issue code, e.g. "too_small". Stable enough to branch on. */
  code: string;
}

export interface ValidationDetails {
  /** Every problem, in the order Zod found them. */
  issues: ValidationIssue[];
  /**
   * The same problems keyed by field path, which is the shape form libraries
   * want. React Hook Form, Formik and VeeValidate all take a
   * `path -> message(s)` map, so a client can do
   * `Object.entries(fieldErrors).forEach(([path, [msg]]) => setError(path, msg))`
   * with no reshaping. Values are arrays because one field can fail two rules
   * at once (too short *and* wrong format).
   */
  fieldErrors: Record<string, string[]>;
}

/**
 * Zod paths are arrays of keys and indices: `['items', 0, 'quantity']`.
 *
 * They are joined with dots rather than bracket notation because that is what
 * React Hook Form's `setError` expects for nested and array fields
 * (`items.0.quantity`), and it round-trips through JSON without escaping.
 */
function formatPath(path: readonly PropertyKey[]): string {
  return path.map((segment) => String(segment)).join('.') || '(root)';
}

/** Flattens a ZodError into the wire shape used by every validation failure. */
export function formatZodError(
  error: ZodError,
  source: ValidationSource = 'body',
): ValidationDetails {
  const issues: ValidationIssue[] = error.issues.map((issue) => ({
    source,
    path: formatPath(issue.path),
    message: issue.message,
    code: issue.code,
  }));

  return { issues, fieldErrors: buildFieldErrors(issues) };
}

/** Groups issues by path. Exported so several sources can be merged first. */
export function buildFieldErrors(issues: readonly ValidationIssue[]): Record<string, string[]> {
  /* A null-prototype object: the keys are attacker-influenced (a client can
     invent a field name), and a plain literal would let one called
     "__proto__" or "constructor" do something surprising on the way out. */
  const fieldErrors: Record<string, string[]> = Object.create(null) as Record<string, string[]>;

  for (const issue of issues) {
    /**
     * Prefixed with the source so `body.name` and `query.name` cannot collide
     * into one entry — except for `body`, which is left bare because it is the
     * overwhelmingly common case and a form library binds to `name`, not
     * `body.name`.
     */
    const key = issue.source === 'body' ? issue.path : `${issue.source}.${issue.path}`;
    (fieldErrors[key] ??= []).push(issue.message);
  }

  return fieldErrors;
}

/** Builds the 400 that every validation failure turns into. */
export function validationFailed(details: ValidationDetails): ApiError {
  return new ApiError(400, 'Request validation failed', {
    code: 'VALIDATION_ERROR',
    details,
  });
}
