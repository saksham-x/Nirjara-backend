import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '@/core/BaseRepository.js';
import { AuditLog, auditTrailFor, type AuditChange } from '@/core/plugins/auditLog.js';

import { clearCollections, startMemoryDatabase, stopMemoryDatabase } from '../helpers/memory-db.js';
import { asActor, branchUser, Ledger, Widget, type WidgetDoc } from '../helpers/test-models.js';

beforeAll(startMemoryDatabase);
afterAll(stopMemoryDatabase);
afterEach(clearCollections);

const widgets = new BaseRepository<WidgetDoc>(Widget);

/** The audit rows for one document, oldest first, which reads better in a test. */
async function trail(documentId: Types.ObjectId): Promise<
  {
    action: string;
    changes: AuditChange[];
    userId: Types.ObjectId | null;
    branchId: Types.ObjectId | null;
    ip: string | null;
  }[]
> {
  const rows = await auditTrailFor('widgets', documentId);

  return rows.reverse().map((row) => ({
    action: row.action,
    changes: row.changes,
    userId: row.userId,
    branchId: row.branchId,
    ip: row.ip,
  }));
}

function changed(changes: AuditChange[], path: string): AuditChange | undefined {
  return changes.find((change) => change.path === path);
}

describe('audit log', () => {
  describe('on create', () => {
    it('writes a row recording every field the document was born with', async () => {
      const widget = await Widget.create({ name: 'chair', price: 500 });

      const rows = await trail(widget._id);

      expect(rows).toHaveLength(1);
      expect(rows[0]?.action).toBe('create');
      expect(changed(rows[0]?.changes ?? [], 'name')).toMatchObject({ from: null, to: 'chair' });
      expect(changed(rows[0]?.changes ?? [], 'price')).toMatchObject({ from: null, to: 500 });
    });

    it('records the acting user, their branch, and where they were', async () => {
      const branchId = new Types.ObjectId();
      const actor = branchUser(branchId);

      const ledger = await asActor(actor, () => Ledger.create({ memo: 'opening', amount: 10 }));

      const rows = await AuditLog.find({ documentId: ledger._id });

      expect(rows[0]?.userId?.toString()).toBe(actor.userId);
      expect(rows[0]?.branchId?.toString()).toBe(branchId.toString());
      expect(rows[0]?.ip).toBe('10.0.0.1');
      expect(rows[0]?.userAgent).toBe('vitest');
      expect(rows[0]?.requestId).toBe('test-request');
    });

    it('leaves the actor null outside a request, rather than inventing one', async () => {
      const widget = await Widget.create({ name: 'seeded' });

      const rows = await AuditLog.find({ documentId: widget._id });

      expect(rows[0]?.userId).toBeNull();
    });
  });

  describe('on update', () => {
    it('records what each field changed from and to, through save()', async () => {
      const widget = await Widget.create({ name: 'chair', price: 500 });

      const loaded = await Widget.findById(widget._id);
      if (loaded === null) {
        throw new Error('fixture disappeared');
      }
      loaded.price = 650;
      await loaded.save();

      const rows = await trail(widget._id);

      expect(rows.map((row) => row.action)).toEqual(['create', 'update']);
      expect(changed(rows[1]?.changes ?? [], 'price')).toMatchObject({ from: 500, to: 650 });
    });

    it('records what each field changed from and to, through findOneAndUpdate', async () => {
      const widget = await Widget.create({ name: 'chair', price: 500 });

      await widgets.updateById(widget._id, { $set: { name: 'stool', price: 300 } });

      const rows = await trail(widget._id);

      expect(rows[1]?.action).toBe('update');
      expect(changed(rows[1]?.changes ?? [], 'name')).toMatchObject({ from: 'chair', to: 'stool' });
      expect(changed(rows[1]?.changes ?? [], 'price')).toMatchObject({ from: 500, to: 300 });
    });

    it('works out the result of an $inc without a second read', async () => {
      const widget = await Widget.create({ name: 'stock', quantity: 10 });

      await widgets.updateById(widget._id, { $inc: { quantity: -3 } });

      const rows = await trail(widget._id);

      expect(changed(rows[1]?.changes ?? [], 'quantity')).toMatchObject({ from: 10, to: 7 });
    });

    it('records the operator when the result is not derivable', async () => {
      const widget = await Widget.create({ name: 'stock', quantity: 1 });

      await widgets.updateById(widget._id, { $mul: { quantity: 3 } });

      const change = changed((await trail(widget._id))[1]?.changes ?? [], 'quantity');

      /* Honest rather than wrong: the row says which operator ran and with what
         argument, instead of guessing at a value. */
      expect(change).toMatchObject({ from: 1, to: 3, operator: '$mul' });
    });

    it('writes no row for an update that matched nothing', async () => {
      await widgets.updateById(new Types.ObjectId(), { $set: { name: 'ghost' } });

      expect(await AuditLog.countDocuments({})).toBe(0);
    });
  });

  describe('on delete and restore', () => {
    it('distinguishes a soft delete from an ordinary update', async () => {
      const widget = await Widget.create({ name: 'temporary' });

      await widgets.deleteById(widget._id);
      await widgets.restoreById(widget._id);

      const rows = await trail(widget._id);

      expect(rows.map((row) => row.action)).toEqual(['create', 'delete', 'restore']);
    });

    it('distinguishes them on the instance-method path too', async () => {
      const widget = await Widget.create({ name: 'temporary' });

      await widget.softDelete();
      await widget.restore();

      const rows = await trail(widget._id);

      expect(rows.map((row) => row.action)).toEqual(['create', 'delete', 'restore']);
    });
  });

  describe('sensitive fields', () => {
    it('never records a field on the hard-coded deny list', async () => {
      const widget = await Widget.create({ name: 'user-ish', passwordHash: 'argon2:secret' });

      await widgets.updateById(widget._id, { $set: { passwordHash: 'argon2:newsecret' } });

      const rows = await trail(widget._id);
      const serialised = JSON.stringify(rows);

      expect(serialised).not.toContain('argon2');
      expect(serialised).not.toContain('passwordHash');
    });

    it('never records a field the schema marks unauditable', async () => {
      const widget = await Widget.create({ name: 'noted', internalNote: 'do not log me' });

      await widgets.updateById(widget._id, { $set: { internalNote: 'still do not' } });

      const serialised = JSON.stringify(await trail(widget._id));

      expect(serialised).not.toContain('do not');
      expect(serialised).not.toContain('internalNote');
    });

    it('still records that the document was touched', async () => {
      const widget = await Widget.create({ name: 'user-ish' });

      await widgets.updateById(widget._id, { $set: { passwordHash: 'argon2:rotated' } });

      const rows = await trail(widget._id);

      /* The value is withheld, not the event. "Somebody changed this account at
         14:32" is exactly what the trail is for. */
      expect(rows).toHaveLength(2);
      expect(rows[1]?.action).toBe('update');
      expect(rows[1]?.changes).toEqual([]);
    });

    it('ignores the housekeeping fields mongoose maintains', async () => {
      const widget = await Widget.create({ name: 'chair' });

      const paths = (await trail(widget._id))[0]?.changes.map((change) => change.path) ?? [];

      expect(paths).not.toContain('updatedAt');
      expect(paths).not.toContain('createdAt');
      expect(paths).not.toContain('__v');
      expect(paths).toContain('name');
    });
  });

  describe('failure handling', () => {
    it('does not fail the business operation when the audit write fails', async () => {
      const widget = await Widget.create({ name: 'chair', price: 100 });
      const rowsBefore = await AuditLog.countDocuments({});

      /* An audit row that cannot be written must not take a bill down with it.
         Making the insert itself throw is the only honest way to test that the
         swallow in `writeAuditRow` really is a swallow. */
      const create = vi.spyOn(AuditLog, 'create');
      create.mockRejectedValue(new Error('audit collection unavailable'));

      try {
        const updated = await widgets.updateById(widget._id, { $set: { price: 200 } });
        expect(updated?.price).toBe(200);
      } finally {
        create.mockRestore();
      }

      expect(await AuditLog.countDocuments({})).toBe(rowsBefore);
      expect((await Widget.findById(widget._id))?.price).toBe(200);
    });
  });
});
