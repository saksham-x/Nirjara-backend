import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository, withTransaction } from '@/core/BaseRepository.js';

import { clearCollections, startMemoryDatabase, stopMemoryDatabase } from '../helpers/memory-db.js';
import {
  asActor,
  branchUser,
  Ledger,
  Widget,
  type LedgerDoc,
  type WidgetDoc,
} from '../helpers/test-models.js';

beforeAll(startMemoryDatabase);
afterAll(stopMemoryDatabase);
afterEach(clearCollections);

class WidgetRepository extends BaseRepository<WidgetDoc> {
  constructor() {
    super(Widget);
  }
}

const widgets = new WidgetRepository();

async function seed(count: number): Promise<void> {
  await Widget.create(
    Array.from({ length: count }, (_unused, index) => ({
      name: `widget-${String(index).padStart(2, '0')}`,
      price: (index + 1) * 100,
      quantity: index,
    })),
  );
}

describe('BaseRepository', () => {
  describe('create and read', () => {
    it('creates and reads back a document', async () => {
      const created = await widgets.create({ name: 'first', price: 250 });

      expect(created._id).toBeInstanceOf(Types.ObjectId);

      const found = await widgets.findById(created._id);
      expect(found?.name).toBe('first');
      expect(found?.price).toBe(250);
    });

    it('accepts a string id as readily as an ObjectId', async () => {
      const created = await widgets.create({ name: 'first' });

      const found = await widgets.findById(created._id.toString());
      expect(found?.name).toBe('first');
    });

    it('rejects a malformed id before it reaches the database', async () => {
      await expect(widgets.findById('not-an-id')).rejects.toMatchObject({
        code: 'INVALID_IDENTIFIER',
        statusCode: 400,
      });
    });

    it('returns null for a missing document, and 404s on demand', async () => {
      const absent = new Types.ObjectId();

      expect(await widgets.findById(absent)).toBeNull();
      await expect(widgets.findByIdOrFail(absent)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('finds many, counts and reports existence', async () => {
      await seed(5);

      expect(await widgets.findMany({})).toHaveLength(5);
      expect(await widgets.count({})).toBe(5);
      expect(await widgets.exists({ name: 'widget-03' })).toBe(true);
      expect(await widgets.exists({ name: 'nothing' })).toBe(false);
    });

    it('applies select, sort and limit', async () => {
      await seed(5);

      const found = await widgets.findMany(
        {},
        { sort: { price: -1 }, limit: 2, select: 'name price' },
      );

      expect(found.map((doc) => doc.name)).toEqual(['widget-04', 'widget-03']);
      expect(found[0]?.quantity).toBeUndefined();
    });
  });

  describe('update', () => {
    it('returns the updated document, not the original', async () => {
      const created = await widgets.create({ name: 'before', price: 1 });

      const updated = await widgets.updateById(created._id, { $set: { name: 'after' } });

      expect(updated?.name).toBe('after');
    });

    it('runs schema validators on the update path', async () => {
      const created = await widgets.create({ name: 'valid' });

      /* Mongoose leaves update validators off by default, which is how a field
         constrained by an enum ends up holding something outside it. */
      await expect(
        widgets.updateById(created._id, { $set: { status: 'nonsense' } }),
      ).rejects.toThrow();
    });

    it('404s on demand when nothing matched', async () => {
      await expect(
        widgets.updateByIdOrFail(new Types.ObjectId(), { $set: { name: 'x' } }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  describe('delete and restore', () => {
    it('soft-deletes, hides, and restores', async () => {
      const created = await widgets.create({ name: 'temporary' });

      const deleted = await widgets.deleteById(created._id);
      expect(deleted?.deletedAt).toBeInstanceOf(Date);

      expect(await widgets.findById(created._id)).toBeNull();
      expect(await widgets.count({})).toBe(0);
      expect(await widgets.findById(created._id, { withDeleted: true })).not.toBeNull();
      expect(await widgets.findMany({}, { onlyDeleted: true })).toHaveLength(1);

      const restored = await widgets.restoreById(created._id);
      expect(restored?.deletedAt).toBeNull();
      expect(await widgets.findById(created._id)).not.toBeNull();
    });

    it('records the acting user on a delete', async () => {
      const created = await widgets.create({ name: 'temporary' });
      const actor = branchUser(new Types.ObjectId());

      const deleted = await asActor(actor, () => widgets.deleteById(created._id));

      expect(deleted?.deletedBy?.toString()).toBe(actor.userId);
    });

    it('does not delete twice', async () => {
      const created = await widgets.create({ name: 'temporary' });

      await widgets.deleteById(created._id);
      expect(await widgets.deleteById(created._id)).toBeNull();
    });
  });

  describe('pagination', () => {
    it('returns the page plus metadata matching the response envelope', async () => {
      await seed(25);

      const page = await widgets.paginate({}, { page: 2, limit: 10 }, { sort: { name: 1 } });

      expect(page.data.map((doc) => doc.name)).toEqual([
        'widget-10',
        'widget-11',
        'widget-12',
        'widget-13',
        'widget-14',
        'widget-15',
        'widget-16',
        'widget-17',
        'widget-18',
        'widget-19',
      ]);

      expect(page.meta).toEqual({
        page: 2,
        limit: 10,
        total: 25,
        totalPages: 3,
        hasNextPage: true,
        hasPreviousPage: true,
      });
    });

    it('counts the whole filter, not the page', async () => {
      await seed(25);

      const page = await widgets.paginate({}, { page: 3, limit: 10 });

      expect(page.data).toHaveLength(5);
      expect(page.meta.total).toBe(25);
      expect(page.meta.hasNextPage).toBe(false);
    });

    it('reports an empty result honestly', async () => {
      const page = await widgets.paginate({}, { page: 1, limit: 10 });

      expect(page.data).toEqual([]);
      expect(page.meta).toMatchObject({ total: 0, totalPages: 0, hasNextPage: false });
    });

    it('excludes soft-deleted documents from both the page and the total', async () => {
      await seed(5);
      const first = await widgets.findOne({ name: 'widget-00' });
      await widgets.deleteById(first?._id ?? new Types.ObjectId());

      const page = await widgets.paginate({}, { page: 1, limit: 10 });

      expect(page.data).toHaveLength(4);
      expect(page.meta.total).toBe(4);
    });
  });

  describe('transactions', () => {
    it('commits every write or none of them', async () => {
      const branchId = new Types.ObjectId();
      const ledgers = new BaseRepository<LedgerDoc>(Ledger);

      await expect(
        asActor(branchUser(branchId), () =>
          withTransaction(async (session) => {
            await ledgers.create({ memo: 'first', amount: 1 }, { session });
            await ledgers.create({ memo: 'second', amount: 2 }, { session });
            throw new Error('something went wrong after the writes');
          }),
        ),
      ).rejects.toThrow('something went wrong after the writes');

      expect(await Ledger.countDocuments({ branchId })).toBe(0);

      await asActor(branchUser(branchId), () =>
        withTransaction(async (session) => {
          await ledgers.create({ memo: 'first', amount: 1 }, { session });
          await ledgers.create({ memo: 'second', amount: 2 }, { session });
        }),
      );

      expect(await Ledger.countDocuments({ branchId })).toBe(2);
    });

    it('paginates inside a session without issuing concurrent operations', async () => {
      await seed(5);

      /* A ClientSession is a single logical connection and cannot serve two
         operations at once, so `paginate` runs its find and its count
         sequentially when given one. This asserts it does not throw. */
      const page = await withTransaction(async (session) =>
        widgets.paginate({}, { page: 1, limit: 2 }, { session }),
      );

      expect(page.data).toHaveLength(2);
      expect(page.meta.total).toBe(5);
    });
  });
});
