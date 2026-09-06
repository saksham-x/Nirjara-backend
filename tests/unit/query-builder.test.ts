import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';

import {
  buildListQuery,
  businessDayFilter,
  dateRangeFilter,
  listQuerySchema,
  type QuerySpec,
} from '@/core/queryBuilder.js';

const spec = {
  sortable: ['createdAt', 'name', 'price'],
  filterable: {
    status: { type: 'enum', values: ['active', 'archived'] },
    staffId: { type: 'objectId', path: 'assignedStaffId' },
    price: { type: 'number' },
    isMember: { type: 'boolean' },
    channel: { type: 'string', multiple: true },
  },
  searchable: ['name', 'phone'],
  dateField: 'createdAt',
  defaultSort: '-createdAt',
  defaultLimit: 20,
  maxLimit: 50,
} satisfies QuerySpec;

/** Unwraps a `mongoose.trusted()` operator object for assertion. */
function operator(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

describe('listQuerySchema', () => {
  it('applies defaults for pagination', () => {
    const parsed = listQuerySchema(spec).parse({});

    expect(parsed).toMatchObject({ page: 1, limit: 20 });
  });

  it('drops parameters the spec never declared', () => {
    const parsed = listQuerySchema(spec).parse({ role: 'admin', deletedAt: 'null' });

    /* The first half of the whitelist. A client cannot filter on a field we did
       not choose to expose, because the key is gone before any of our code
       sees it. */
    expect(parsed).not.toHaveProperty('role');
    expect(parsed).not.toHaveProperty('deletedAt');
  });

  it('refuses a page size above the spec’s ceiling', () => {
    expect(() => listQuerySchema(spec).parse({ limit: '5000' })).toThrow();
  });

  it('reads "false" as false', () => {
    const parsed = listQuerySchema(spec).parse({ isMember: 'false' });

    /* z.coerce.boolean() would make this true, which is the coercion that
       silently inverts a filter. */
    expect(parsed).toMatchObject({ isMember: false });
  });

  it('refuses a value outside an enum', () => {
    expect(() => listQuerySchema(spec).parse({ status: 'deleted' })).toThrow();
  });

  it('refuses a malformed object id', () => {
    expect(() => listQuerySchema(spec).parse({ staffId: 'nope' })).toThrow();
  });
});

describe('buildListQuery', () => {
  describe('pagination', () => {
    it('computes skip from page and limit', () => {
      const built = buildListQuery({ page: 3, limit: 10 }, spec);

      expect(built).toMatchObject({ page: 3, limit: 10, skip: 20 });
    });

    it('clamps a limit above the ceiling even without the Zod layer', () => {
      /* The builder is usable on its own — a service composing a filter, a
         scheduled job — so the whitelist and the bounds have to hold here too. */
      const built = buildListQuery({ page: 1, limit: 100_000 }, spec);

      expect(built.limit).toBe(50);
    });

    it('refuses a page below one', () => {
      expect(buildListQuery({ page: -5, limit: 10 }, spec).page).toBe(1);
    });
  });

  describe('sorting', () => {
    it('parses a signed, comma-separated sort', () => {
      const built = buildListQuery({ sort: '-price,name' }, spec);

      expect(built.sort).toEqual({ price: -1, name: 1 });
    });

    it('falls back to the spec’s default', () => {
      expect(buildListQuery({}, spec).sort).toEqual({ createdAt: -1 });
    });

    it('refuses a field that is not sortable', () => {
      /* `?sort=passwordHash` is a real technique for learning the ordering of a
         secret. It is a 400, not a silent drop, so a genuine client mistake is
         also visible. */
      expect(() => buildListQuery({ sort: 'passwordHash' }, spec)).toThrow(
        /Cannot sort by "passwordHash"/,
      );
    });
  });

  describe('filtering', () => {
    it('only emits keys the spec declared', () => {
      const built = buildListQuery({ status: 'active', role: 'admin', $where: '1' }, spec);

      expect(Object.keys(built.filter)).toEqual(['status']);
    });

    it('maps a parameter onto its document path', () => {
      const id = new Types.ObjectId();
      const built = buildListQuery({ staffId: id.toString() }, spec);

      expect(built.filter).toHaveProperty('assignedStaffId');
      expect(built.filter.assignedStaffId).toBeInstanceOf(Types.ObjectId);
      expect(built.filter).not.toHaveProperty('staffId');
    });

    it('casts a comma-separated list into $in', () => {
      const built = buildListQuery({ channel: 'walk-in,phone , online' }, spec);

      expect(operator(built.filter.channel).$in).toEqual(['walk-in', 'phone', 'online']);
    });

    it('rejects a value outside an enum', () => {
      expect(() => buildListQuery({ status: 'deleted' }, spec)).toThrow(
        /not one of the permitted values/,
      );
    });

    it('rejects a malformed object id', () => {
      expect(() => buildListQuery({ staffId: 'nope' }, spec)).toThrow(/must be a valid id/);
    });

    it('ignores a filter that was not supplied', () => {
      const built = buildListQuery({ status: '', price: undefined }, spec);

      expect(built.filter).toEqual({});
    });
  });

  describe('search', () => {
    it('builds a case-insensitive $or across the configured fields', () => {
      const built = buildListQuery({ search: 'raj' }, spec);
      const or = built.filter.$or as Record<string, Record<string, unknown>>[];

      expect(or.map((clause) => Object.keys(clause)[0])).toEqual(['name', 'phone']);
      expect(or[0]?.name?.$regex).toBe('raj');
      expect(or[0]?.name?.$options).toBe('i');
    });

    it('escapes regex metacharacters', () => {
      const built = buildListQuery({ search: '.*(a+)+$' }, spec);
      const or = built.filter.$or as Record<string, Record<string, unknown>>[];

      /* Unescaped, `.*` is a full collection scan and `(a+)+$` is catastrophic
         backtracking — a denial of service costing one HTTP request. */
      expect(or[0]?.name?.$regex).toBe('\\.\\*\\(a\\+\\)\\+\\$');
    });

    it('is absent when the term is only whitespace', () => {
      expect(buildListQuery({ search: '   ' }, spec).filter).not.toHaveProperty('$or');
    });
  });

  describe('date ranges', () => {
    it('spans whole Kathmandu days, inclusive at both ends', () => {
      const built = buildListQuery({ from: '2026-09-01', to: '2026-09-01' }, spec);
      const range = operator(built.filter.createdAt);

      /* Kathmandu is UTC+05:45, so its day runs 18:15Z to 18:14:59.999Z. If
         these were UTC midnights, every evening's takings would land on the
         wrong day's report. */
      expect((range.$gte as Date).toISOString()).toBe('2026-08-31T18:15:00.000Z');
      expect((range.$lte as Date).toISOString()).toBe('2026-09-01T18:14:59.999Z');
    });

    it('is absent when neither bound is given', () => {
      expect(buildListQuery({}, spec).filter).not.toHaveProperty('createdAt');
    });

    it('refuses a reversed range', () => {
      expect(() => buildListQuery({ from: '2026-09-10', to: '2026-09-01' }, spec)).toThrow();
    });

    it('treats a single date filter as that whole business day', () => {
      const dateSpec = {
        sortable: ['createdAt'],
        filterable: { bookedOn: { type: 'date' } },
      } satisfies QuerySpec;

      const built = buildListQuery({ bookedOn: '2026-09-06' }, dateSpec);
      const range = operator(built.filter.bookedOn);

      expect((range.$gte as Date).toISOString()).toBe('2026-09-05T18:15:00.000Z');
      expect((range.$lte as Date).toISOString()).toBe('2026-09-06T18:14:59.999Z');
    });
  });
});

describe('dateRangeFilter', () => {
  it('shapes a report filter for one field', () => {
    const filter = dateRangeFilter('finalisedAt', { from: '2026-09-01', to: '2026-09-02' });
    const range = operator(filter.finalisedAt);

    expect((range.$gte as Date).toISOString()).toBe('2026-08-31T18:15:00.000Z');
    expect((range.$lte as Date).toISOString()).toBe('2026-09-02T18:14:59.999Z');
  });

  it('enforces the span ceiling it is given', () => {
    expect(() =>
      dateRangeFilter('finalisedAt', { from: '2026-01-01', to: '2026-12-31' }, 31),
    ).toThrow();
  });
});

describe('businessDayFilter', () => {
  it('covers exactly one Kathmandu day', () => {
    const filter = businessDayFilter('finalisedAt', new Date('2026-09-06T10:00:00.000Z'));
    const range = operator(filter.finalisedAt);

    expect((range.$gte as Date).toISOString()).toBe('2026-09-05T18:15:00.000Z');
    expect((range.$lte as Date).toISOString()).toBe('2026-09-06T18:14:59.999Z');
  });
});
