import mongoose, {
  Schema,
  Types,
  type ClientSession,
  type HydratedDocument,
  type Model,
  type Query,
} from 'mongoose';

import { createLogger } from '@/core/logger.js';
import { readQueryFlags, setQueryFlags } from '@/core/query-flags.js';
import { getRequestContext } from '@/core/request-context.js';

/**
 * Who changed what, and when.
 *
 * A salon ERP is a system where money moves and where the people using it are
 * not the people who own it. "The discount on that bill was 40% and nobody
 * knows why", "this customer's phone number changed the week they stopped
 * coming in", "the stock count was adjusted twice on the same evening" — these
 * are the questions an audit trail exists to answer, and they are asked weeks
 * after the fact, when nobody remembers.
 *
 * ## Shape
 *
 * One collection, `auditlogs`, one row per change, with the field-level
 * before/after for exactly the fields that moved. Not a full copy of the
 * document: a copy per revision is enormous, and it makes the question "what
 * changed?" a diffing exercise rather than a lookup.
 *
 * ## Rules this plugin will not break
 *
 * 1. **An audit failure never fails the business operation.** Every write is
 *    wrapped, logged and swallowed. A trail with a hole in it is bad; a bill
 *    that could not be finalised because the audit collection was briefly
 *    unavailable is worse, and the hole is visible in the logs either way.
 *
 * 2. **Secrets are never recorded.** Password hashes, tokens and OTPs are
 *    excluded by name, by schema declaration, and by a hard-coded deny list
 *    that mirrors the logger's redaction paths. Three overlapping mechanisms
 *    because this is the one mistake that turns an audit trail into a liability.
 *
 * 3. **The actor is ambient, never a parameter.** It comes from the request
 *    context, so no call site can forget to pass it and none can lie about it.
 *    Outside a request it is null, which is the truth: a seed script did it.
 */

const log = createLogger('audit');

export type AuditAction = 'create' | 'update' | 'delete' | 'restore';

/**
 * One field's movement.
 *
 * `changes` is an array of these rather than an object keyed by path, because
 * paths contain dots (`payment.method`) and a dotted key in a MongoDB document
 * is at best awkward to query and at worst rejected. An array is queryable with
 * `$elemMatch: { path: 'discount' }`, which is the question people actually ask.
 */
export interface AuditChange {
  /** Dotted document path, e.g. "items.0.quantity". */
  path: string;
  /** Value before the change. Null when unknown or previously absent. */
  from: unknown;
  /**
   * Value after the change — or, when `operator` is set, the argument that was
   * given to that operator.
   */
  to: unknown;
  /**
   * The update operator, when the resulting value could not be computed without
   * re-reading the document. `$push` and friends land here; `$set`, `$unset`
   * and `$inc` do not, because their result is derivable.
   */
  operator?: string;
}

export interface AuditLogFields {
  collectionName: string;
  documentId: Types.ObjectId;
  action: AuditAction;
  userId: Types.ObjectId | null;
  branchId: Types.ObjectId | null;
  changes: AuditChange[];
  ip: string | null;
  userAgent: string | null;
  /** Ties the row to the request's log lines. */
  requestId: string | null;
  timestamp: Date;
}

const changeSchema = new Schema<AuditChange>(
  {
    path: { type: String, required: true },
    from: { type: Schema.Types.Mixed, default: null },
    to: { type: Schema.Types.Mixed, default: null },
    operator: { type: String },
  },
  { _id: false },
);

const auditLogSchema = new Schema<AuditLogFields>(
  {
    collectionName: { type: String, required: true },
    documentId: { type: Schema.Types.ObjectId, required: true },
    action: {
      type: String,
      required: true,
      enum: ['create', 'update', 'delete', 'restore'] satisfies AuditAction[],
    },
    /* Not `ref: 'User'` with `required` — a seed script and a cron job both
       legitimately produce audit rows with no actor. */
    userId: { type: Schema.Types.ObjectId, default: null },
    branchId: { type: Schema.Types.ObjectId, default: null },
    changes: { type: [changeSchema], default: [] },
    ip: { type: String, default: null },
    userAgent: { type: String, default: null },
    requestId: { type: String, default: null },
    timestamp: { type: Date, default: Date.now },
  },
  {
    /* Deliberately not given `softDeletePlugin` or `branchScopePlugin`. An
       audit row that can be deleted is not an audit row, and the branch is
       stored here as data — head office reads across branches by design, and a
       branch-scoped read is the reporting layer's job to ask for. */
    collection: 'auditlogs',
    versionKey: false,
    /* The rows are append-only; nothing ever updates one. */
    timestamps: false,
  },
);

/* "What happened to this document?" — the common lookup, newest first. */
auditLogSchema.index({ collectionName: 1, documentId: 1, timestamp: -1 });
/* "What did this user do?" and "what happened at this branch?" */
auditLogSchema.index({ userId: 1, timestamp: -1 });
auditLogSchema.index({ branchId: 1, timestamp: -1 });

/**
 * Registered defensively.
 *
 * A second `mongoose.model()` call for the same name throws
 * `OverwriteModelError`, and module-level side effects can run twice under a
 * test runner that reloads modules.
 *
 * No TTL index: how long a salon must keep its audit trail is a business and
 * regulatory decision, not a default this file should invent. Add one here
 * when somebody has actually decided.
 */
export const AuditLog: Model<AuditLogFields> =
  (mongoose.models.AuditLog as Model<AuditLogFields> | undefined) ??
  mongoose.model<AuditLogFields>('AuditLog', auditLogSchema);

/* ------------------------------------------------------------------------- *
 * Field exclusion
 * ------------------------------------------------------------------------- */

/**
 * Never recorded, whatever the schema says.
 *
 * Mirrors `REDACT_PATHS` in `core/logger.ts` on purpose: the two lists guard
 * the same secrets in the two places they could escape, and they should be
 * changed together. Matched against both the full dotted path and its last
 * segment, so `auth.passwordHash` is caught as readily as `passwordHash`.
 */
const ALWAYS_EXCLUDED = new Set([
  'password',
  'currentPassword',
  'newPassword',
  'confirmPassword',
  'passwordHash',
  'pin',
  'pinHash',
  'salt',
  'token',
  'tokens',
  'accessToken',
  'refreshToken',
  'refreshTokens',
  'resetToken',
  'resetTokenHash',
  'verificationToken',
  'otp',
  'otpHash',
  'secret',
  'twoFactorSecret',
  'apiKey',
]);

/**
 * Paths mongoose maintains that carry no business meaning. Logging them turns
 * every row into noise: `updatedAt` changes on literally every update.
 */
const STRUCTURAL_PATHS = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

/**
 * Schema type options this plugin understands.
 *
 * Declared in a schema like any other option:
 *
 * ```ts
 * const userSchema = new Schema({
 *   passwordHash: { type: String, required: true, unauditable: true },
 * });
 * ```
 *
 * Mongoose keeps unrecognised type options on `schemaType.options` without
 * complaint, which is what makes this work without registering anything.
 */
interface UnauditableOption {
  unauditable?: boolean;
}

function lastSegment(path: string): string {
  const index = path.lastIndexOf('.');
  return index === -1 ? path : path.slice(index + 1);
}

/**
 * Builds the exclusion predicate once, at plugin-application time, rather than
 * per write.
 */
function buildExclusionTest(schema: Schema, extra: readonly string[]): (path: string) => boolean {
  const declared = new Set<string>(extra);

  schema.eachPath((path, schemaType) => {
    const options = schemaType.options as UnauditableOption | undefined;
    if (options?.unauditable === true) {
      declared.add(path);
    }
  });

  return (path: string): boolean => {
    if (STRUCTURAL_PATHS.has(path) || declared.has(path)) {
      return true;
    }

    const leaf = lastSegment(path);

    if (ALWAYS_EXCLUDED.has(path) || ALWAYS_EXCLUDED.has(leaf)) {
      return true;
    }

    /* A declared exclusion covers everything beneath it: excluding "auth"
       excludes "auth.passwordHash" without listing it. */
    for (const excluded of declared) {
      if (path.startsWith(`${excluded}.`)) {
        return true;
      }
    }

    return false;
  };
}

/* ------------------------------------------------------------------------- *
 * Writing a row
 * ------------------------------------------------------------------------- */

interface AuditWriteInput {
  collectionName: string;
  documentId: Types.ObjectId;
  action: AuditAction;
  changes: AuditChange[];
  branchId: Types.ObjectId | null;
  session: ClientSession | null;
}

/**
 * The one place an audit row is written, and the one place a failure is
 * swallowed.
 *
 * ## Why the session is joined by default
 *
 * If the business write is inside a transaction and the audit row is not, a
 * rolled-back bill leaves behind an audit row saying it was finalised — a trail
 * that documents things which did not happen, in a system where the trail is
 * consulted precisely when someone disputes what happened. So the row joins the
 * transaction and disappears with it.
 *
 * The trade-off is real and worth naming: a failed insert inside a session can
 * put the transaction into an aborted state, which the `catch` below cannot
 * undo. That is why `joinTransaction: false` exists. It is not the default,
 * because the failure it protects against (the audit collection being
 * unwritable *and* a transaction in flight) is rarer than the failure it
 * causes (a trail that lies).
 */
async function writeAuditRow(input: AuditWriteInput): Promise<void> {
  try {
    const context = getRequestContext();
    const actor = context?.actor ?? null;

    await AuditLog.create(
      [
        {
          collectionName: input.collectionName,
          documentId: input.documentId,
          action: input.action,
          userId: actor === null ? null : new Types.ObjectId(actor.userId),
          /* The branch on the document itself is the truth; the actor's branch
             is the fallback for a collection that is not branch-scoped. */
          branchId:
            input.branchId ?? (actor?.branchId == null ? null : new Types.ObjectId(actor.branchId)),
          changes: input.changes,
          ip: context?.ip ?? null,
          userAgent: context?.userAgent ?? null,
          requestId: context?.requestId ?? null,
          timestamp: new Date(),
        },
      ],
      input.session === null ? {} : { session: input.session },
    );
  } catch (error) {
    /* Swallowed on purpose. See the rules at the top of the file. Logged at
       error level with the identity of the row that was lost, so the gap is
       reconstructible from the log stream if it ever matters. */
    log.error(
      {
        err: error,
        collectionName: input.collectionName,
        documentId: input.documentId.toString(),
        action: input.action,
      },
      'Failed to write audit log entry — the business operation was not affected',
    );
  }
}

/* ------------------------------------------------------------------------- *
 * Plugin
 * ------------------------------------------------------------------------- */

export interface AuditLogPluginOptions {
  /**
   * Extra paths never to record, on top of the hard-coded deny list and
   * anything the schema marks `unauditable: true`.
   */
  exclude?: readonly string[];
  /**
   * Snapshot each document's original values when it is loaded, so a `save()`
   * can report what a field changed *from*. Defaults to true.
   *
   * The cost is one `toObject()` per hydrated document, paid on reads rather
   * than writes — which is the wrong way round for a read-heavy collection.
   * Turning it off keeps the trail (who changed which fields, to what) and
   * loses only the previous values on the `save()` path; `findOneAndUpdate`
   * reads its own before-image and is unaffected.
   *
   * Lean queries never hydrate a document, so they never pay this at all.
   */
  captureBefore?: boolean;
  /**
   * Join the ambient transaction, so audit rows roll back with the work they
   * describe. Defaults to true — see `writeAuditRow` for the trade-off.
   */
  joinTransaction?: boolean;
}

/** Where the pre-hooks stash state for their post-hooks. */
const BEFORE_SNAPSHOT = '__auditBefore';
const WAS_NEW = '__auditWasNew';
const MODIFIED_PATHS = '__auditModifiedPaths';

interface AuditableDocument {
  _id: unknown;
  isNew: boolean;
  $locals: Record<string, unknown>;
  modifiedPaths(options?: { includeChildren?: boolean }): string[];
  get(path: string): unknown;
  toObject(options?: Record<string, unknown>): Record<string, unknown>;
  $session(): ClientSession | null;
  /* A document inherits its model's Collection, which is where the real
     collection name lives — a schema on its own does not know it. */
  collection: { collectionName: string };
}

function asObjectId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) {
    return value;
  }
  if (typeof value === 'string' && Types.ObjectId.isValid(value)) {
    return new Types.ObjectId(value);
  }
  return null;
}

/** Reads a dotted path out of a plain object snapshot. */
function readPath(source: Record<string, unknown> | null, path: string): unknown {
  if (source === null) {
    return null;
  }

  let current: unknown = source;

  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') {
      return null;
    }
    current = (current as Record<string, unknown>)[segment];
  }

  return current ?? null;
}

/**
 * `undefined` does not survive a round trip through BSON, and a change that
 * cleared a field is exactly the kind of thing an audit trail must not lose.
 * Null is the honest stand-in.
 */
function normalise(value: unknown): unknown {
  return value === undefined ? null : value;
}

/** Which action a change to `deletedAt` represents, if any. */
function deletionAction(before: unknown, after: unknown): AuditAction | null {
  const wasDeleted = before != null;
  const isDeleted = after != null;

  if (!wasDeleted && isDeleted) {
    return 'delete';
  }
  if (wasDeleted && !isDeleted) {
    return 'restore';
  }
  return null;
}

export function auditLogPlugin(schema: Schema, options: AuditLogPluginOptions = {}): void {
  const { exclude = [], captureBefore = true, joinTransaction = true } = options;

  const isExcluded = buildExclusionTest(schema, exclude);

  /* The collection name is read inside the hooks, never here: at the moment a
     plugin runs the schema has not been handed to `mongoose.model()` yet, so
     the collection it will end up in is not knowable at this point. */

  function sessionFor(session: ClientSession | null | undefined): ClientSession | null {
    return joinTransaction ? (session ?? null) : null;
  }

  /* --- the save() path ----------------------------------------------------- */

  /**
   * Snapshots the document as it came out of the database.
   *
   * Mongoose keeps no original values of its own that are usable here — its
   * internal `savedState` is only populated *after* a document's first save —
   * so the before-image has to be taken at hydration time, which is the only
   * moment the original values are all still present.
   */
  if (captureBefore) {
    schema.post('init', function snapshotOriginal(this: AuditableDocument): void {
      try {
        this.$locals[BEFORE_SNAPSHOT] = this.toObject({
          depopulate: true,
          virtuals: false,
          versionKey: false,
        });
      } catch (error) {
        log.warn({ err: error }, 'Could not snapshot document for audit');
      }
    });
  }

  /**
   * Captures what is about to change.
   *
   * It has to happen in `pre`: by the time `post('save')` runs, `isNew` is
   * false and `modifiedPaths()` has been cleared, so both facts are gone.
   */
  schema.pre('save', function recordPendingChange(this: AuditableDocument): void {
    this.$locals[WAS_NEW] = this.isNew;
    this.$locals[MODIFIED_PATHS] = this.modifiedPaths();
  });

  /**
   * `this` is the saved document, and the hook deliberately declares no
   * parameters.
   *
   * Mongoose's hook runner decides how to wait on a post hook by counting its
   * arguments: one more than the operation produces means callback style, and
   * it will then wait forever for a `next()` that an async function never
   * calls. Zero parameters means "await my promise", which is what an audit
   * write needs.
   */
  schema.post('save', async function auditSave(this: AuditableDocument): Promise<void> {
    try {
      const documentId = asObjectId(this._id);
      if (documentId === null) {
        return;
      }

      const wasNew = this.$locals[WAS_NEW] === true;
      const modified = this.$locals[MODIFIED_PATHS];
      const paths = Array.isArray(modified) ? (modified as string[]) : [];
      const before = (this.$locals[BEFORE_SNAPSHOT] ?? null) as Record<string, unknown> | null;

      /* An update that modified nothing is not a change, and gets no row. A
         create always gets one, even if every field on it is excluded. */
      if (!wasNew && paths.length === 0) {
        return;
      }

      /* The snapshot was taken when the document was hydrated, and this save
         has just made the current values the new "before". Refreshing it is
         what makes a second save on the same in-memory document report a
         correct `from` — and, in particular, what lets `restore()` be
         recognised as a restore rather than as an ordinary update, since a
         document that was created rather than loaded has no hydration
         snapshot at all. */
      if (captureBefore) {
        this.$locals[BEFORE_SNAPSHOT] = this.toObject({
          depopulate: true,
          virtuals: false,
          versionKey: false,
        });
      }

      /* A save that touched only excluded fields — a password change — still
         produces a row, so "someone changed this account" stays visible. It
         just carries no values, which is exactly the intent. */
      const changes: AuditChange[] = paths
        .filter((path) => !isExcluded(path))
        .map((path) => ({
          path,
          from: wasNew ? null : normalise(readPath(before, path)),
          to: normalise(this.get(path)),
        }));

      const action = wasNew
        ? 'create'
        : (deletionAction(readPath(before, 'deletedAt'), this.get('deletedAt')) ?? 'update');

      await writeAuditRow({
        collectionName: this.collection.collectionName,
        documentId,
        action,
        changes,
        branchId: asObjectId(this.get('branchId')),
        session: sessionFor(this.$session()),
      });
    } catch (error) {
      log.error({ err: error }, 'Audit hook failed on save — the save itself succeeded');
    }
  });

  /* --- the findOneAndUpdate() path ---------------------------------------- */

  /**
   * Reads the document as it stands, so the row can say what each field changed
   * *from*.
   *
   * One extra query per audited update, projected down to the paths the update
   * actually touches. That cost is the price of a before-image, and there is no
   * cheaper way to get one: `post('findOneAndUpdate')` receives the pre-update
   * document only when the caller did not ask for `new: true`, so it cannot be
   * relied on.
   *
   * The scope flags of the outer query are copied onto this read. Without that,
   * a deliberately cross-branch update would have its before-image read under
   * the ambient branch filter and find nothing, and a restore — which must look
   * at a soft-deleted document — would come back empty.
   */
  schema.pre(
    'findOneAndUpdate',
    async function captureBeforeImage(this: Query<unknown, unknown>): Promise<void> {
      try {
        const update = this.getUpdate();
        const paths = updatedPaths(update);
        const projection = buildProjection(paths);

        const query = this.model.findOne(this.getFilter());
        setQueryFlags(query, readQueryFlags(this));

        if (projection !== null) {
          query.select(projection);
        }

        const session = this.getOptions().session;
        if (session != null) {
          query.session(session);
        }

        const before = await query.lean().exec();
        (this._mongooseOptions as Record<string, unknown>)[BEFORE_SNAPSHOT] = before;
      } catch (error) {
        /* A failed before-image must not fail the update. The row will still be
           written; it will just have nulls on the `from` side. */
        log.warn({ err: error }, 'Could not read before-image for audit');
      }
    },
  );

  schema.post(
    'findOneAndUpdate',
    async function auditUpdate(this: Query<unknown, unknown>, result: unknown): Promise<void> {
      try {
        const before = (this._mongooseOptions as Record<string, unknown>)[BEFORE_SNAPSHOT] as
          Record<string, unknown> | null | undefined;

        /* Without a before-image there is no id to attribute the change to,
           unless the result carries one. An update that matched nothing
           produces neither, and correctly produces no audit row. */
        const documentId =
          asObjectId(before?._id) ?? asObjectId((result as { _id?: unknown } | null)?._id);

        if (documentId === null) {
          return;
        }

        const changes = changesFromUpdate(this.getUpdate(), before ?? null, isExcluded);
        const deletedAtChange = changes.find((change) => change.path === 'deletedAt');

        const action =
          deletedAtChange === undefined
            ? 'update'
            : (deletionAction(before?.deletedAt ?? null, deletedAtChange.to) ?? 'update');

        await writeAuditRow({
          collectionName: this.model.collection.collectionName,
          documentId,
          action,
          changes,
          branchId: asObjectId(before?.branchId),
          session: sessionFor(this.getOptions().session),
        });
      } catch (error) {
        log.error({ err: error }, 'Audit hook failed on update — the update itself succeeded');
      }
    },
  );
}

/* ------------------------------------------------------------------------- *
 * Reading an update document
 * ------------------------------------------------------------------------- */

/** Operators whose resulting value can be worked out without another read. */
const DERIVABLE_OPERATORS = new Set(['$set', '$setOnInsert', '$unset', '$inc']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Every document path an update touches.
 *
 * Handles both forms mongoose accepts: operator style (`{ $set: { a: 1 } }`)
 * and replacement style (`{ a: 1 }`), which are distinguished only by whether
 * the top-level keys begin with a dollar sign.
 */
function updatedPaths(update: unknown): string[] | null {
  if (!isPlainObject(update)) {
    return [];
  }

  const keys = Object.keys(update);
  const isOperatorStyle = keys.some((key) => key.startsWith('$'));

  if (!isOperatorStyle) {
    /* A replacement overwrites the whole document, so every existing field is
       potentially a change and the before-image cannot be projected. */
    return null;
  }

  const paths = new Set<string>();

  for (const key of keys) {
    const operand = update[key];
    if (isPlainObject(operand)) {
      for (const path of Object.keys(operand)) {
        paths.add(path);
      }
    }
  }

  return [...paths];
}

/**
 * Projection for the before-image read.
 *
 * `null` means "the whole document" — a replacement-style update. Otherwise the
 * touched paths plus the three fields every audit row needs regardless.
 */
function buildProjection(paths: string[] | null): Record<string, 1> | null {
  if (paths === null) {
    return null;
  }

  const projection: Record<string, 1> = { _id: 1, branchId: 1, deletedAt: 1 };

  for (const path of paths) {
    projection[path] = 1;
  }

  return projection;
}

/**
 * Turns an update document into field-level changes.
 *
 * The `to` side is derived from the update itself rather than by re-reading the
 * document, which keeps an audited update to one extra query instead of two.
 * That works exactly for the operators in `DERIVABLE_OPERATORS`:
 *
 *  - `$set` — the value is the result.
 *  - `$unset` — the result is nothing, recorded as null.
 *  - `$inc` — the result is `before + delta`, computable when `before` is a
 *    number, which it is unless the document is malformed.
 *
 * Everything else (`$push`, `$pull`, `$addToSet`, `$rename`, `$bit`, …) has a
 * result that depends on the current value in ways not worth recomputing here,
 * so the row records the operator and its argument instead. That is honest and
 * still answers "who touched this field, when, with what" — which is what the
 * trail is for.
 */
function changesFromUpdate(
  update: unknown,
  before: Record<string, unknown> | null,
  isExcluded: (path: string) => boolean,
): AuditChange[] {
  if (!isPlainObject(update)) {
    return [];
  }

  const changes: AuditChange[] = [];
  const keys = Object.keys(update);
  const isOperatorStyle = keys.some((key) => key.startsWith('$'));

  const push = (path: string, from: unknown, to: unknown, operator?: string): void => {
    if (isExcluded(path)) {
      return;
    }

    changes.push({
      path,
      from: normalise(from),
      to: normalise(to),
      ...(operator === undefined ? {} : { operator }),
    });
  };

  if (!isOperatorStyle) {
    for (const [path, value] of Object.entries(update)) {
      push(path, readPath(before, path), value);
    }
    return changes;
  }

  for (const key of keys) {
    const operand = update[key];

    if (!isPlainObject(operand)) {
      continue;
    }

    for (const [path, value] of Object.entries(operand)) {
      const from = readPath(before, path);

      if (key === '$unset') {
        push(path, from, null);
        continue;
      }

      if (key === '$inc') {
        const base = typeof from === 'number' ? from : 0;
        push(path, from, typeof value === 'number' ? base + value : null);
        continue;
      }

      if (DERIVABLE_OPERATORS.has(key)) {
        push(path, from, value);
        continue;
      }

      push(path, from, value, key);
    }
  }

  return changes;
}

/**
 * Convenience for reading a document's history, and the reason the changes are
 * stored as an array rather than a dotted-key object.
 *
 * Deliberately not branch-scoped: audit rows carry their branch as data, and
 * who may read them is an authorisation question for the module that exposes
 * them, not a filter to bake in here.
 */
export function auditTrailFor(
  collectionName: string,
  documentId: Types.ObjectId | string,
  limit = 50,
): Promise<HydratedDocument<AuditLogFields>[]> {
  return AuditLog.find({ collectionName, documentId: new Types.ObjectId(documentId) })
    .sort({ timestamp: -1 })
    .limit(limit)
    .exec();
}
