import type mongoose from 'mongoose';
import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ApiError } from '@/core/api-error.js';
import {
  branchFilter,
  crossBranch,
  crossBranchAggregate,
  resolveScope,
  runAcrossBranches,
  runWithBranchScope,
} from '@/core/branchScope.js';

import { clearCollections, startMemoryDatabase, stopMemoryDatabase } from '../helpers/memory-db.js';
import { asActor, branchUser, headOfficeUser, Ledger } from '../helpers/test-models.js';

beforeAll(startMemoryDatabase);
afterAll(stopMemoryDatabase);
afterEach(clearCollections);

/**
 * These are the security tests. Everything else in B0.3 is a convenience; this
 * file is the reason `branchScope.ts` exists.
 *
 * Two branches, two rows each, and then: can a user of one reach the other's
 * data through find, findById, a hand-written filter, a count, an aggregation,
 * an update, a delete or a bulk insert? The answer has to be no in every one of
 * those, and the tests are written so that a regression in any single hook
 * fails on its own line rather than being masked by the others.
 */
const DURBARMARG = new Types.ObjectId();
const LALITPUR = new Types.ObjectId();

async function seed(): Promise<void> {
  /* Seeded outside any request context, which is the "seed script" state: no
     filter, and branchId supplied explicitly. */
  await Ledger.create([
    { branchId: DURBARMARG, memo: 'durbarmarg-1', amount: 100 },
    { branchId: DURBARMARG, memo: 'durbarmarg-2', amount: 200 },
    { branchId: LALITPUR, memo: 'lalitpur-1', amount: 1000 },
    { branchId: LALITPUR, memo: 'lalitpur-2', amount: 2000 },
  ]);
}

describe('branch scoping', () => {
  describe('a branch-scoped user', () => {
    it('sees only their own branch', async () => {
      await seed();

      const memos = await asActor(branchUser(DURBARMARG), async () => {
        const rows = await Ledger.find({});
        return rows.map((row) => row.memo).sort();
      });

      expect(memos).toEqual(['durbarmarg-1', 'durbarmarg-2']);
    });

    it('cannot read another branch’s document by its id', async () => {
      await seed();

      const target = await Ledger.findOne({ memo: 'lalitpur-1' });
      expect(target).not.toBeNull();

      const found = await asActor(branchUser(DURBARMARG), () =>
        Ledger.findById(target?._id).exec(),
      );

      /* Not "forbidden" — invisible. A 404 leaks nothing about whether the id
         exists somewhere else. */
      expect(found).toBeNull();
    });

    it('cannot widen the filter by naming another branch', async () => {
      await seed();

      const memos = await asActor(branchUser(DURBARMARG), async () => {
        const rows = await Ledger.find({ branchId: LALITPUR });
        return rows.map((row) => row.memo).sort();
      });

      /* The hand-written branchId is replaced, not intersected. Their own
         branch is what they get. */
      expect(memos).toEqual(['durbarmarg-1', 'durbarmarg-2']);
    });

    it('cannot smuggle another branch into an $or arm', async () => {
      await seed();

      const memos = await asActor(branchUser(DURBARMARG), async () => {
        const rows = await Ledger.find({
          $or: [{ branchId: LALITPUR }, { memo: 'durbarmarg-1' }],
        });
        return rows.map((row) => row.memo);
      });

      /* The injected condition is ANDed with the whole filter, so the $or arm
         naming Lalitpur cannot match anything. */
      expect(memos).toEqual(['durbarmarg-1']);
    });

    it('counts only their own branch', async () => {
      await seed();

      const count = await asActor(branchUser(DURBARMARG), () => Ledger.countDocuments({}).exec());
      expect(count).toBe(2);
    });

    it('aggregates only their own branch', async () => {
      await seed();

      const total = await asActor(branchUser(DURBARMARG), async () => {
        const rows = await Ledger.aggregate<{ _id: null; total: number }>([
          { $group: { _id: null, total: { $sum: '$amount' } } },
        ]);
        return rows[0]?.total ?? 0;
      });

      expect(total).toBe(300);
    });

    it('cannot update another branch’s documents', async () => {
      await seed();

      await asActor(branchUser(DURBARMARG), async () => {
        const result = await Ledger.updateMany({}, { $set: { amount: 1 } });
        expect(result.matchedCount).toBe(2);
      });

      const lalitpur = await Ledger.find({ branchId: LALITPUR });
      expect(lalitpur.map((row) => row.amount).sort((a, b) => a - b)).toEqual([1000, 2000]);
    });

    it('cannot delete another branch’s documents', async () => {
      await seed();

      await asActor(branchUser(DURBARMARG), async () => {
        const result = await Ledger.deleteMany({});
        expect(result.deletedCount).toBe(2);
      });

      expect(await Ledger.countDocuments({ branchId: LALITPUR })).toBe(2);
    });

    it('has their branch stamped onto documents they create', async () => {
      const created = await asActor(branchUser(DURBARMARG), () =>
        Ledger.create({ memo: 'new-row', amount: 5 }),
      );

      expect(created.branchId.toString()).toBe(DURBARMARG.toString());
    });

    it('is refused when it writes a document into another branch', async () => {
      const attempt = asActor(branchUser(DURBARMARG), () =>
        Ledger.create({ branchId: LALITPUR, memo: 'smuggled', amount: 5 }),
      );

      /* A mismatched write is an error, unlike a mismatched read. Silently
         rewriting the branch of a document somebody explicitly addressed
         elsewhere would move a record with nobody saying so. */
      await expect(attempt).rejects.toMatchObject({ code: 'BRANCH_SCOPE_VIOLATION' });
      expect(await Ledger.countDocuments({ branchId: LALITPUR })).toBe(0);
    });

    it('is refused on a bulk insert into another branch', async () => {
      const attempt = asActor(branchUser(DURBARMARG), () =>
        Ledger.insertMany([
          { memo: 'ok', amount: 1 },
          { branchId: LALITPUR, memo: 'smuggled', amount: 2 },
        ]),
      );

      await expect(attempt).rejects.toMatchObject({ code: 'BRANCH_SCOPE_VIOLATION' });
    });

    it('has their branch stamped onto a bulk insert that omits it', async () => {
      await asActor(branchUser(DURBARMARG), () =>
        Ledger.insertMany([
          { memo: 'bulk-1', amount: 1 },
          { memo: 'bulk-2', amount: 2 },
        ]),
      );

      expect(await Ledger.countDocuments({ branchId: DURBARMARG })).toBe(2);
    });

    it('cannot use estimatedDocumentCount to learn the total across branches', async () => {
      await seed();

      const attempt = asActor(branchUser(DURBARMARG), () => Ledger.estimatedDocumentCount().exec());

      await expect(attempt).rejects.toMatchObject({ code: 'UNSCOPEABLE_QUERY' });
    });
  });

  describe('a head-office user', () => {
    it('sees every branch', async () => {
      await seed();

      const memos = await asActor(headOfficeUser(), async () => {
        const rows = await Ledger.find({});
        return rows.map((row) => row.memo).sort();
      });

      expect(memos).toEqual(['durbarmarg-1', 'durbarmarg-2', 'lalitpur-1', 'lalitpur-2']);
    });

    it('may still narrow to one branch by hand', async () => {
      await seed();

      const memos = await asActor(headOfficeUser(), async () => {
        const rows = await Ledger.find({ branchId: LALITPUR });
        return rows.map((row) => row.memo).sort();
      });

      expect(memos).toEqual(['lalitpur-1', 'lalitpur-2']);
    });

    it('aggregates across every branch', async () => {
      await seed();

      const total = await asActor(headOfficeUser(), async () => {
        const rows = await Ledger.aggregate<{ _id: null; total: number }>([
          { $group: { _id: null, total: { $sum: '$amount' } } },
        ]);
        return rows[0]?.total ?? 0;
      });

      expect(total).toBe(3300);
    });
  });

  describe('an unauthenticated request', () => {
    it('is refused rather than served unfiltered', async () => {
      await seed();

      /* The single most important assertion in the suite. If authentication
         middleware is missing, misordered, or silently fails, this is what
         stands between that mistake and every branch's data. */
      const attempt = asActor(null, () => Ledger.find({}).exec());

      await expect(attempt).rejects.toMatchObject({
        code: 'BRANCH_SCOPE_REQUIRED',
        statusCode: 403,
      });
    });

    it('is refused on writes too', async () => {
      const attempt = asActor(null, () => Ledger.create({ memo: 'anon', amount: 1 }));
      await expect(attempt).rejects.toMatchObject({ code: 'BRANCH_SCOPE_REQUIRED' });
    });

    it('is refused on aggregations too', async () => {
      await seed();

      const attempt = asActor(null, () => Ledger.aggregate([{ $count: 'n' }]).exec());
      await expect(attempt).rejects.toBeInstanceOf(ApiError);
    });

    it('is served once it names the branch it is about', async () => {
      await seed();

      /* This is what a B7 public booking route does: the branch comes from the
         URL, so the endpoint can state it. */
      const memos = await asActor(null, () =>
        runWithBranchScope(LALITPUR, async () => {
          const rows = await Ledger.find({});
          return rows.map((row) => row.memo).sort();
        }),
      );

      expect(memos).toEqual(['lalitpur-1', 'lalitpur-2']);
    });
  });

  describe('the cross-branch escape hatch', () => {
    it('does nothing unless it is used', async () => {
      await seed();

      const memos = await asActor(branchUser(DURBARMARG), async () => {
        const rows = await Ledger.find({});
        return rows.map((row) => row.memo).sort();
      });

      /* The baseline the next three tests are measured against: identical code
         without the hatch stays scoped. */
      expect(memos).toEqual(['durbarmarg-1', 'durbarmarg-2']);
    });

    it('widens exactly one query when applied to that query', async () => {
      await seed();

      const result = await asActor(branchUser(DURBARMARG), async () => {
        const all = await crossBranch(Ledger.find({}));
        const scoped = await Ledger.find({});
        return { all: all.length, scoped: scoped.length };
      });

      /* The query either side of it is unaffected — the hatch is not sticky. */
      expect(result).toEqual({ all: 4, scoped: 2 });
    });

    it('widens a block of work when wrapped around one', async () => {
      await seed();

      const total = await asActor(branchUser(DURBARMARG), () =>
        runAcrossBranches(async () => {
          const rows = await Ledger.find({});
          return rows.reduce((sum, row) => sum + row.amount, 0);
        }),
      );

      expect(total).toBe(3300);
    });

    it('restores the previous scope when the block ends', async () => {
      await seed();

      const after = await asActor(branchUser(DURBARMARG), async () => {
        await runAcrossBranches(() => Ledger.find({}).exec());
        const rows = await Ledger.find({});
        return rows.length;
      });

      expect(after).toBe(2);
    });

    it('restores the previous scope even when the block throws', async () => {
      await seed();

      const after = await asActor(branchUser(DURBARMARG), async () => {
        await expect(
          runAcrossBranches(() => {
            throw new Error('boom');
          }),
        ).rejects.toThrow('boom');

        const rows = await Ledger.find({});
        return rows.length;
      });

      expect(after).toBe(2);
    });

    it('widens an aggregation only when asked', async () => {
      await seed();

      const totals = await asActor(branchUser(DURBARMARG), async () => {
        const pipeline = (): mongoose.PipelineStage[] => [
          { $group: { _id: null, total: { $sum: '$amount' } } },
        ];

        const scoped = await Ledger.aggregate<{ total: number }>(pipeline());
        const all = await crossBranchAggregate(Ledger.aggregate<{ total: number }>(pipeline()));

        return { scoped: scoped[0]?.total, all: all[0]?.total };
      });

      expect(totals).toEqual({ scoped: 300, all: 3300 });
    });

    it('must be applied where the query runs, not merely where it is built', async () => {
      await seed();

      /* `runAcrossBranches` awaits its callback inside the scope precisely so
         that returning an un-executed query still works. If that await were
         ever removed, this test is what would catch it. */
      const rows = await asActor(branchUser(DURBARMARG), () =>
        runAcrossBranches(() => Ledger.find({})),
      );

      expect(rows).toHaveLength(4);
    });
  });

  describe('outside a request', () => {
    it('applies no filter, so seed scripts and cron jobs work', async () => {
      await seed();

      expect(await Ledger.countDocuments({})).toBe(4);
      expect(resolveScope()).toEqual({ kind: 'all' });
    });

    it('can still pin itself to one branch at a time', async () => {
      await seed();

      const perBranch = [];

      for (const branchId of [DURBARMARG, LALITPUR]) {
        perBranch.push(await runWithBranchScope(branchId, () => Ledger.countDocuments({}).exec()));
      }

      expect(perBranch).toEqual([2, 2]);
    });
  });

  describe('resolveScope', () => {
    it('reports the branch for a branch-scoped user', async () => {
      const scope = await asActor(branchUser(DURBARMARG), () => Promise.resolve(resolveScope()));

      expect(scope).toEqual({ kind: 'branch', branchId: DURBARMARG });
    });

    it('refuses a branch-scoped user with no branch assigned', async () => {
      const scope = await asActor(
        { userId: new Types.ObjectId().toString(), branchId: null, scope: 'branch' },
        () => Promise.resolve(resolveScope()),
      );

      /* A broken user record must not be read as "sees everything". */
      expect(scope.kind).toBe('deny');
    });
  });

  describe('branchFilter', () => {
    it('builds the condition a hand-written query needs', async () => {
      const filter = await asActor(branchUser(DURBARMARG), () => Promise.resolve(branchFilter()));

      expect(filter).toEqual({ branchId: DURBARMARG });
    });

    it('is empty for head office and throws for an unauthenticated request', async () => {
      expect(await asActor(headOfficeUser(), () => Promise.resolve(branchFilter()))).toEqual({});

      await expect(asActor(null, () => Promise.resolve(branchFilter()))).rejects.toMatchObject({
        code: 'BRANCH_SCOPE_REQUIRED',
      });
    });
  });
});
