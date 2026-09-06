import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { onlyDeleted, withDeleted, withDeletedAggregate } from '@/core/plugins/softDelete.js';

import { clearCollections, startMemoryDatabase, stopMemoryDatabase } from '../helpers/memory-db.js';
import { Widget } from '../helpers/test-models.js';

beforeAll(startMemoryDatabase);
afterAll(stopMemoryDatabase);
afterEach(clearCollections);

/** Two live widgets and one deleted one, which is the fixture every test wants. */
async function seed(): Promise<void> {
  await Widget.create([
    { name: 'live-one', price: 100, quantity: 2 },
    { name: 'live-two', price: 200, quantity: 3 },
  ]);

  const doomed = await Widget.create({ name: 'gone', price: 999, quantity: 10 });
  await doomed.softDelete();
}

describe('soft delete', () => {
  describe('reads', () => {
    it('excludes deleted documents from find, findOne and count', async () => {
      await seed();

      const found = await Widget.find({});
      expect(found.map((doc) => doc.name).sort()).toEqual(['live-one', 'live-two']);

      expect(await Widget.findOne({ name: 'gone' })).toBeNull();
      expect(await Widget.countDocuments({})).toBe(2);
      expect(await Widget.distinct('name')).toHaveLength(2);
    });

    it('includes them for a caller that explicitly opts in', async () => {
      await seed();

      const all = await withDeleted(Widget.find({}));
      expect(all.map((doc) => doc.name).sort()).toEqual(['gone', 'live-one', 'live-two']);

      const one = await withDeleted(Widget.findOne({ name: 'gone' }));
      expect(one?.name).toBe('gone');
      expect(await withDeleted(Widget.countDocuments({}))).toBe(3);
    });

    it('returns only deleted documents for the restore view', async () => {
      await seed();

      const deleted = await onlyDeleted(Widget.find({}));

      /* The condition behind this is `{ $type: 'date' }` wrapped in
         mongoose.trusted(). Without the marker, the global sanitizeFilter would
         rewrite it into an equality against the literal object and this would
         silently come back empty — which is precisely the bug this asserts
         against. */
      expect(deleted).toHaveLength(1);
      expect(deleted[0]?.name).toBe('gone');
    });

    it('leaves the caller’s own filter intact', async () => {
      await seed();

      /* `trusted()` because `sanitizeFilter` is on globally — an operator we
         wrote ourselves has to say so. See `config/database.ts`. */
      const found = await Widget.find({ price: mongoose.trusted({ $gte: 150 }) });

      expect(found.map((doc) => doc.name)).toEqual(['live-two']);
    });
  });

  describe('writes', () => {
    it('does not update a deleted document', async () => {
      await seed();

      const result = await Widget.updateMany({}, { $set: { price: 1 } });
      expect(result.matchedCount).toBe(2);

      const deleted = await withDeleted(Widget.findOne({ name: 'gone' }));
      expect(deleted?.price).toBe(999);
    });

    it('does not hard-delete a soft-deleted document unless asked to', async () => {
      await seed();

      /* A purge has to opt in. Without `withDeleted` the rows this is meant to
         remove are the exact rows the filter hides. */
      const untouched = await Widget.deleteMany({});
      expect(untouched.deletedCount).toBe(2);
      expect(await withDeleted(Widget.countDocuments({}))).toBe(1);

      const purged = await withDeleted(Widget.deleteMany({}));
      expect(purged.deletedCount).toBe(1);
      expect(await withDeleted(Widget.countDocuments({}))).toBe(0);
    });
  });

  describe('instance methods', () => {
    it('records who deleted the document and restores it cleanly', async () => {
      const widget = await Widget.create({ name: 'temp' });
      const userId = new mongoose.Types.ObjectId();

      await widget.softDelete(userId);

      expect(widget.isSoftDeleted()).toBe(true);
      expect(widget.deletedAt).toBeInstanceOf(Date);
      expect(widget.deletedBy?.toString()).toBe(userId.toString());
      expect(await Widget.findById(widget._id)).toBeNull();

      await widget.restore();

      expect(widget.isSoftDeleted()).toBe(false);
      expect(widget.deletedBy).toBeNull();
      expect(await Widget.findById(widget._id)).not.toBeNull();
    });
  });

  describe('aggregation', () => {
    it('excludes deleted documents', async () => {
      await seed();

      const rows = await Widget.aggregate<{ _id: null; total: number; count: number }>([
        { $group: { _id: null, total: { $sum: '$price' }, count: { $sum: 1 } } },
      ]);

      /* The whole point of prepending rather than appending the $match: an
         appended one would filter the group, not its inputs, and 999 would be
         in this total. */
      expect(rows[0]?.count).toBe(2);
      expect(rows[0]?.total).toBe(300);
    });

    it('includes them for an aggregation that opts in', async () => {
      await seed();

      const rows = await withDeletedAggregate(
        Widget.aggregate<{ _id: null; total: number }>([
          { $group: { _id: null, total: { $sum: '$price' } } },
        ]),
      );

      expect(rows[0]?.total).toBe(1299);
    });

    it('puts the filter first, ahead of the caller’s own stages', async () => {
      const aggregate = Widget.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]);
      await aggregate.exec();

      const pipeline = aggregate.pipeline();
      expect(pipeline[0]).toEqual({ $match: { deletedAt: null } });
    });

    it('does not stack a second filter when an aggregation is executed twice', async () => {
      await seed();

      const aggregate = Widget.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]);
      await aggregate.exec();
      await aggregate.exec();

      const matches = aggregate.pipeline().filter((stage) => '$match' in stage);
      expect(matches).toHaveLength(1);
    });
  });

  describe('indexes', () => {
    it('creates a partial index covering only deleted rows', async () => {
      await Widget.syncIndexes();

      const indexes = await Widget.collection.indexes();
      const partial = indexes.find((index) => index.partialFilterExpression !== undefined);

      expect(partial?.key).toEqual({ deletedAt: 1 });
      expect(partial?.partialFilterExpression).toEqual({ deletedAt: { $type: 'date' } });
    });
  });
});
