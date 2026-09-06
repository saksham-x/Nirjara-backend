import { describe, expect, it } from 'vitest';

import {
  BUSINESS_TIME_ZONE,
  businessDay,
  endOfBusinessDay,
  formatInBusinessTime,
  parseBusinessDate,
  parseDateRange,
  startOfBusinessDay,
  toBusinessDateString,
  today,
  yesterday,
} from '@/utils/date.js';

/**
 * Kathmandu is UTC+05:45, so a business day runs 18:15Z to 18:14:59.999Z.
 * Every expectation below is written as an explicit UTC instant rather than
 * derived from the helpers, so a bug in the offset cannot cancel itself out.
 */
const KTM_OFFSET_MINUTES = 345;

describe('the runtime is not accidentally supplying the answer', () => {
  it('runs in UTC', () => {
    /* vitest.config.ts pins TZ=UTC. If this ever fails, every "day boundary"
       assertion below stops proving anything: in Asia/Kathmandu a naive
       implementation passes them all. */
    expect(new Date().getTimezoneOffset()).toBe(0);
  });

  it('knows Kathmandu is +05:45', () => {
    expect(KTM_OFFSET_MINUTES).toBe(5 * 60 + 45);
    expect(BUSINESS_TIME_ZONE).toBe('Asia/Kathmandu');
  });
});

describe('startOfBusinessDay / endOfBusinessDay', () => {
  it('anchors midday to the enclosing Kathmandu day', () => {
    const midday = new Date('2026-09-06T12:00:00.000Z');
    expect(startOfBusinessDay(midday).toISOString()).toBe('2026-09-05T18:15:00.000Z');
    expect(endOfBusinessDay(midday).toISOString()).toBe('2026-09-06T18:14:59.999Z');
  });

  it('is idempotent: the start of a day is in that same day', () => {
    const start = startOfBusinessDay(new Date('2026-09-06T12:00:00.000Z'));
    expect(startOfBusinessDay(start).toISOString()).toBe(start.toISOString());
    expect(startOfBusinessDay(endOfBusinessDay(start)).toISOString()).toBe(start.toISOString());
  });

  it('makes a day exactly 24 hours long, to the millisecond', () => {
    const { start, end } = businessDay(new Date('2026-09-06T12:00:00.000Z'));
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000 - 1);
  });
});

describe('the Kathmandu day boundary', () => {
  /**
   * The interesting window: between 00:00 and 05:45 UTC it is already the
   * *next* day in Kathmandu. A report filtering on UTC midnight puts the
   * previous evening's closing customers on the wrong day, which is the exact
   * bug this module exists to prevent.
   */
  it('treats 18:15:00.000Z as the first instant of the new business day', () => {
    const firstInstant = new Date('2026-09-05T18:15:00.000Z');
    expect(toBusinessDateString(firstInstant)).toBe('2026-09-06');
    expect(startOfBusinessDay(firstInstant).toISOString()).toBe('2026-09-05T18:15:00.000Z');
  });

  it('treats 18:14:59.999Z as the last instant of the day before', () => {
    const lastInstant = new Date('2026-09-05T18:14:59.999Z');
    expect(toBusinessDateString(lastInstant)).toBe('2026-09-05');
    expect(endOfBusinessDay(lastInstant).toISOString()).toBe('2026-09-05T18:14:59.999Z');
  });

  it('a millisecond apart puts two instants on different business days', () => {
    const before = new Date('2026-09-05T18:14:59.999Z');
    const after = new Date(before.getTime() + 1);
    expect(toBusinessDateString(before)).not.toBe(toBusinessDateString(after));
  });

  it('a sale at 02:00 UTC belongs to the day that has already started in Kathmandu', () => {
    /* 02:00Z is 07:45 in Kathmandu on 6 September — the salon has been open for
       an hour. Naive UTC handling would file this under 6 September too, and by
       coincidence be right; the case it gets wrong is the next one. */
    const morning = new Date('2026-09-06T02:00:00.000Z');
    expect(toBusinessDateString(morning)).toBe('2026-09-06');
  });

  it('a sale at 19:00 UTC belongs to the NEXT calendar day in Kathmandu', () => {
    /* 19:00Z on 5 September is 00:45 on 6 September in Kathmandu. This is where
       naive UTC handling files a sale a whole day early and the day-close cash
       count stops matching the report. */
    const lateEvening = new Date('2026-09-05T19:00:00.000Z');
    expect(toBusinessDateString(lateEvening)).toBe('2026-09-06');
    expect(startOfBusinessDay(lateEvening).toISOString()).toBe('2026-09-05T18:15:00.000Z');
    expect(endOfBusinessDay(lateEvening).toISOString()).toBe('2026-09-06T18:14:59.999Z');
  });

  it('crosses month and year boundaries on Kathmandu time, not UTC time', () => {
    /* 31 December 19:00Z is already 1 January in Kathmandu — a new financial
       year, on the UTC date that still says December. */
    const newYearEve = new Date('2026-12-31T19:00:00.000Z');
    expect(toBusinessDateString(newYearEve)).toBe('2027-01-01');
    expect(startOfBusinessDay(newYearEve).toISOString()).toBe('2026-12-31T18:15:00.000Z');
  });
});

describe('today / yesterday', () => {
  it('returns the Kathmandu day containing the reference instant', () => {
    const reference = new Date('2026-09-06T12:00:00.000Z');
    const range = today(reference);
    expect(range.start.toISOString()).toBe('2026-09-05T18:15:00.000Z');
    expect(range.end.toISOString()).toBe('2026-09-06T18:14:59.999Z');
  });

  it('is not UTC midnight', () => {
    const range = today(new Date('2026-09-06T12:00:00.000Z'));
    expect(range.start.getUTCHours()).toBe(18);
    expect(range.start.getUTCMinutes()).toBe(15);
  });

  it('brackets the reference instant it was derived from', () => {
    for (const iso of [
      '2026-09-05T18:15:00.000Z',
      '2026-09-06T00:00:00.000Z',
      '2026-09-06T12:00:00.000Z',
      '2026-09-06T18:14:59.999Z',
    ]) {
      const reference = new Date(iso);
      const range = today(reference);
      expect(range.start.getTime()).toBeLessThanOrEqual(reference.getTime());
      expect(range.end.getTime()).toBeGreaterThanOrEqual(reference.getTime());
    }
  });

  it('yesterday is the day immediately before, with no gap', () => {
    const reference = new Date('2026-09-06T12:00:00.000Z');
    const current = today(reference);
    const previous = yesterday(reference);
    expect(previous.end.getTime() + 1).toBe(current.start.getTime());
    expect(previous.start.toISOString()).toBe('2026-09-04T18:15:00.000Z');
  });
});

describe('formatInBusinessTime', () => {
  it('renders a UTC instant in Kathmandu wall-clock time', () => {
    const instant = new Date('2026-09-05T18:30:00.000Z');
    expect(formatInBusinessTime(instant, 'yyyy-MM-dd HH:mm')).toBe('2026-09-06 00:15');
  });
});

describe('parseBusinessDate', () => {
  it('anchors a yyyy-MM-dd date to Kathmandu midnight', () => {
    expect(parseBusinessDate('2026-09-06').toISOString()).toBe('2026-09-05T18:15:00.000Z');
  });

  it('rejects loose formats that JavaScript would happily misread', () => {
    for (const bad of ['2026-9-6', '06/09/2026', '2026-09-06T00:00:00Z', 'today', '']) {
      expect(() => parseBusinessDate(bad)).toThrow(
        expect.objectContaining({ statusCode: 400, code: 'INVALID_DATE' }),
      );
    }
  });

  it('rejects dates that match the shape but are not real', () => {
    expect(() => parseBusinessDate('2026-02-31')).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'INVALID_DATE' }),
    );
    expect(() => parseBusinessDate('2026-13-01')).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    );
  });

  it('accepts a real leap day', () => {
    expect(parseBusinessDate('2028-02-29').toISOString()).toBe('2028-02-28T18:15:00.000Z');
  });
});

describe('parseDateRange', () => {
  it('covers whole business days at both ends', () => {
    const range = parseDateRange({ from: '2026-09-01', to: '2026-09-30' });
    expect(range.start.toISOString()).toBe('2026-08-31T18:15:00.000Z');
    /* The end anchors to the END of 30 September, not its midnight — otherwise
       every monthly total silently drops its last day. */
    expect(range.end.toISOString()).toBe('2026-09-30T18:14:59.999Z');
  });

  it('reads a single day as that whole day', () => {
    const range = parseDateRange({ from: '2026-09-06', to: '2026-09-06' });
    expect(range.start.toISOString()).toBe('2026-09-05T18:15:00.000Z');
    expect(range.end.toISOString()).toBe('2026-09-06T18:14:59.999Z');
    expect(range.end.getTime() - range.start.getTime()).toBe(24 * 60 * 60 * 1000 - 1);
  });

  it('fills in the missing bound from the one that was given', () => {
    expect(parseDateRange({ from: '2026-09-06' }).end.toISOString()).toBe(
      '2026-09-06T18:14:59.999Z',
    );
    expect(parseDateRange({ to: '2026-09-06' }).start.toISOString()).toBe(
      '2026-09-05T18:15:00.000Z',
    );
  });

  it('falls back to today when nothing is given', () => {
    const fallback = { start: new Date('2020-01-01T00:00:00.000Z'), end: new Date() };
    expect(parseDateRange({}, { fallback })).toStrictEqual(fallback);

    const defaulted = parseDateRange({});
    expect(defaulted).toStrictEqual(today());
  });

  it('takes a full ISO timestamp exactly as given', () => {
    const range = parseDateRange({
      from: '2026-09-06T09:30:00.000Z',
      to: '2026-09-06T17:00:00.000Z',
    });
    expect(range.start.toISOString()).toBe('2026-09-06T09:30:00.000Z');
    expect(range.end.toISOString()).toBe('2026-09-06T17:00:00.000Z');
  });

  it('rejects an inverted range', () => {
    expect(() => parseDateRange({ from: '2026-09-30', to: '2026-09-01' })).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'INVALID_DATE_RANGE' }),
    );
  });

  it('rejects a range wider than the ceiling', () => {
    expect(() => parseDateRange({ from: '1970-01-01', to: '2099-12-31' })).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'DATE_RANGE_TOO_LARGE' }),
    );
    expect(() => parseDateRange({ from: '2026-09-01', to: '2026-09-30' }, { maxDays: 7 })).toThrow(
      expect.objectContaining({ code: 'DATE_RANGE_TOO_LARGE' }),
    );
  });

  it('rejects unparseable bounds', () => {
    expect(() => parseDateRange({ from: 'last tuesday' })).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'INVALID_DATE' }),
    );
  });
});
