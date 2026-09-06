import mongoose, { Schema, type Model, type Types } from 'mongoose';

import { branchScopePlugin, type BranchScopeFields } from '@/core/branchScope.js';
import { auditLogPlugin } from '@/core/plugins/auditLog.js';
import {
  softDeletePlugin,
  type SoftDeleteFields,
  type SoftDeleteMethods,
} from '@/core/plugins/softDelete.js';
import {
  runWithRequestContext,
  setRequestActor,
  type RequestActor,
} from '@/core/request-context.js';

/**
 * Models that exist only for these tests.
 *
 * B0.3 deliberately ships no domain models — Branch and User arrive in B1 — but
 * a plugin cannot be tested without a schema to attach it to. Keeping them here
 * rather than in `src/` means the tests exercise the plugins against a schema
 * shaped like a real one without smuggling a half-designed model into the
 * application.
 *
 * ## Plugin order matters, and is asserted by using it
 *
 * `branchScope`, then `softDelete`, then `auditLog`. Mongoose runs hooks in
 * registration order, so the audit plugin's before-image read sees a filter
 * that the other two have already narrowed. Applied the other way round it
 * would still work — the inner read re-applies both — but this is the order a
 * real model should use, so it is the order the tests use.
 */

/* ------------------------------------------------------------------------- *
 * Widget: soft delete + audit, no branch scoping
 * ------------------------------------------------------------------------- */

export interface WidgetDoc extends SoftDeleteFields {
  name: string;
  price: number;
  status: 'active' | 'archived';
  quantity: number;
  /** Caught by the audit plugin's hard-coded deny list. */
  passwordHash: string;
  /** Caught by the schema's own `unauditable: true` declaration. */
  internalNote: string;
  createdAt: Date;
  updatedAt: Date;
}

export type WidgetModel = Model<WidgetDoc, Record<string, never>, SoftDeleteMethods>;

const widgetSchema = new Schema<WidgetDoc, WidgetModel, SoftDeleteMethods>(
  {
    name: { type: String, required: true },
    price: { type: Number, default: 0 },
    status: { type: String, enum: ['active', 'archived'], default: 'active' },
    quantity: { type: Number, default: 0 },
    passwordHash: { type: String, default: '' },
    internalNote: { type: String, default: '', unauditable: true },
  },
  { timestamps: true },
);

softDeletePlugin(widgetSchema);
auditLogPlugin(widgetSchema);

export const Widget: WidgetModel = mongoose.model<WidgetDoc, WidgetModel>('Widget', widgetSchema);

/* ------------------------------------------------------------------------- *
 * Ledger: branch scoping + soft delete + audit
 * ------------------------------------------------------------------------- */

export interface LedgerDoc extends SoftDeleteFields, BranchScopeFields {
  memo: string;
  amount: number;
  createdAt: Date;
  updatedAt: Date;
}

export type LedgerModel = Model<LedgerDoc, Record<string, never>, SoftDeleteMethods>;

const ledgerSchema = new Schema<LedgerDoc, LedgerModel, SoftDeleteMethods>(
  {
    memo: { type: String, required: true },
    amount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

branchScopePlugin(ledgerSchema);
softDeletePlugin(ledgerSchema);
auditLogPlugin(ledgerSchema);

export const Ledger: LedgerModel = mongoose.model<LedgerDoc, LedgerModel>('Ledger', ledgerSchema);

/* ------------------------------------------------------------------------- *
 * Acting as somebody
 * ------------------------------------------------------------------------- */

/**
 * Runs `fn` as though an HTTP request were in flight, optionally authenticated.
 *
 * `actor: null` is the important case, not an oversight: it is a request that
 * reached the data layer without authentication, which `branchScope` must
 * refuse. Nothing else in the tests can produce that state.
 *
 * The `await` inside the callback is load-bearing for exactly the reason
 * `runAcrossBranches` documents: a mongoose query built inside the callback but
 * executed outside it would see no context at all.
 */
export async function asActor<T>(actor: RequestActor | null, fn: () => Promise<T>): Promise<T> {
  return runWithRequestContext(
    { requestId: 'test-request', ip: '10.0.0.1', userAgent: 'vitest' },
    async () => {
      if (actor !== null) {
        setRequestActor(actor);
      }
      const result = await fn();
      return result;
    },
  );
}

/** A branch-scoped user attached to `branchId`. */
export function branchUser(branchId: Types.ObjectId, userId?: Types.ObjectId): RequestActor {
  return {
    userId: (userId ?? new mongoose.Types.ObjectId()).toString(),
    branchId: branchId.toString(),
    scope: 'branch',
  };
}

/** A head-office user, who sees every branch. */
export function headOfficeUser(userId?: Types.ObjectId): RequestActor {
  return {
    userId: (userId ?? new mongoose.Types.ObjectId()).toString(),
    branchId: null,
    scope: 'headOffice',
  };
}
