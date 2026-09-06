import { isValid, parseISO } from 'date-fns';
import { formatInTimeZone, fromZonedTime, toZonedTime } from 'date-fns-tz';
import { z } from 'zod';

import { ApiError } from '@/core/api-error.js';

/**
 * Dates, and the gap between "when it happened" and "which day it counts as".
 *
 * ## The two rules
 *
 * 1. **Everything is stored and compared in UTC.** Mongo stores a BSON Date,
 *    which is a UTC instant; `new Date()` is a UTC instant. No local time ever
 *    reaches the database.
 * 2. **Business days are Kathmandu days.** Nepal is UTC+05:45, so a Kathmandu
 *    day runs from `18:15Z` the previous day to `18:14:59.999Z`. A report that
 *    filtered on UTC midnight would put every sale between 00:00 and 05:45
 *    Kathmandu — the previous evening's closing customers — on the wrong day,
 *    and the day-close cash count would never match the report.
 *
 * That 45-minute offset is the reason this file exists. It is unusual enough
 * that no library defaults to it and no developer's intuition covers it.
 *
 * ## Why the IANA zone and not a hardcoded +05:45
 *
 * Nepal was UTC+05:30 until 1986. Historical timestamps are rare but not
 * impossible (a migrated client record, a date of birth), and an IANA zone gets
 * them right for free.
 *
 * ## Why the conversions go through formatted strings
 *
 * The obvious implementation — `toZonedTime`, then date-fns `startOfDay`, then
 * back — works, but `startOfDay` operates in the *runtime's* timezone, so the
 * result depends on the `TZ` of whatever machine is running. That is a bug that
 * hides completely in local development in Kathmandu and appears on a UTC
 * server. Formatting to a `yyyy-MM-dd` wall-clock string in Asia/Kathmandu and
 * reading it back as a Kathmandu wall clock never touches the runtime zone at
 * all. The tests pin `TZ=UTC` for the same reason.
 */

/** The business operates on Kathmandu time. Every "day" in a report means this. */
export const BUSINESS_TIME_ZONE = 'Asia/Kathmandu';

/** `yyyy-MM-dd`, the wire format for a business date with no time attached. */
const BUSINESS_DATE_FORMAT = 'yyyy-MM-dd';
const BUSINESS_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A closed UTC interval, `start` and `end` both inclusive.
 *
 * Inclusive rather than half-open because BSON dates have millisecond
 * precision, so `end` at `.999` is genuinely the last representable instant of
 * the day — nothing can fall between it and the next day's start. The query
 * idiom is therefore `{ $gte: start, $lte: end }`, and it is the same idiom for
 * a day, a month or an arbitrary filter range.
 */
export interface DateRange {
  start: Date;
  end: Date;
}

/** The current instant. Wrapped so tests and jobs have one seam to fake. */
export function now(): Date {
  return new Date();
}

/** The Kathmandu calendar date of a UTC instant, as `yyyy-MM-dd`. */
export function toBusinessDateString(date: Date = now()): string {
  return formatInTimeZone(date, BUSINESS_TIME_ZONE, BUSINESS_DATE_FORMAT);
}

/**
 * Formats a UTC instant in Kathmandu time, for receipts, exports and emails.
 *
 * `formatInBusinessTime(invoice.createdAt, 'dd MMM yyyy, h:mm a')`
 */
export function formatInBusinessTime(date: Date, pattern: string): string {
  return formatInTimeZone(date, BUSINESS_TIME_ZONE, pattern);
}

/**
 * A UTC instant shifted so its *local* fields read as Kathmandu wall-clock time.
 *
 * Only for handing to something that reads `getHours()`/`getDay()` — a calendar
 * grid, an opening-hours check. The result is not a valid instant and must
 * never be stored.
 */
export function toBusinessTime(date: Date): Date {
  return toZonedTime(date, BUSINESS_TIME_ZONE);
}

function assertValid(date: Date, label: string): Date {
  if (!isValid(date)) {
    throw new RangeError(`${label} is not a valid Date`);
  }
  return date;
}

/**
 * First instant of the Kathmandu day containing `date`, as UTC.
 *
 * `startOfBusinessDay(new Date('2026-09-06T12:00:00Z'))` is
 * `2026-09-05T18:15:00.000Z` — 6 September, 00:00 in Kathmandu.
 */
export function startOfBusinessDay(date: Date = now()): Date {
  assertValid(date, 'startOfBusinessDay(date)');
  return fromZonedTime(`${toBusinessDateString(date)}T00:00:00.000`, BUSINESS_TIME_ZONE);
}

/**
 * Last instant of the Kathmandu day containing `date`, as UTC.
 *
 * `endOfBusinessDay(new Date('2026-09-06T12:00:00Z'))` is
 * `2026-09-06T18:14:59.999Z` — 6 September, 23:59:59.999 in Kathmandu.
 */
export function endOfBusinessDay(date: Date = now()): Date {
  assertValid(date, 'endOfBusinessDay(date)');
  return fromZonedTime(`${toBusinessDateString(date)}T23:59:59.999`, BUSINESS_TIME_ZONE);
}

/** The full UTC range of the Kathmandu day containing `date`. */
export function businessDay(date: Date = now()): DateRange {
  return { start: startOfBusinessDay(date), end: endOfBusinessDay(date) };
}

/**
 * The UTC range covering "today" in Kathmandu.
 *
 * This is what daily sales reports and day close filter on. Between 00:00 and
 * 05:45 UTC it returns the range for the *previous* UTC date, which is correct
 * and is the whole point: at 01:00 UTC it is already 06:45 in Kathmandu and the
 * salon has been open for an hour.
 */
export function today(reference: Date = now()): DateRange {
  return businessDay(reference);
}

/** Yesterday's range in Kathmandu, for day-over-day comparisons. */
export function yesterday(reference: Date = now()): DateRange {
  const start = startOfBusinessDay(reference);
  /* Stepping back a millisecond from today's start lands inside the previous
     Kathmandu day whatever its length, rather than assuming it was 24 hours. */
  return businessDay(new Date(start.getTime() - 1));
}

/**
 * Parses a `yyyy-MM-dd` business date into the UTC instant of its Kathmandu
 * midnight.
 *
 * Strict about the format: `new Date('2026-9-6')` and `new Date('06/09/2026')`
 * both "work" in JavaScript and both mean something different depending on the
 * engine and the reader's nationality. A report filter is not the place for
 * that ambiguity.
 */
export function parseBusinessDate(value: string, field = 'date'): Date {
  if (!BUSINESS_DATE_PATTERN.test(value)) {
    throw ApiError.badRequest(`"${field}" must be a date in yyyy-MM-dd format`, {
      code: 'INVALID_DATE',
      details: { field, received: value },
    });
  }

  const parsed = fromZonedTime(`${value}T00:00:00.000`, BUSINESS_TIME_ZONE);

  /* The pattern matches shapes, not calendars: "2026-02-31" passes the regex. */
  if (!isValid(parsed) || toBusinessDateString(parsed) !== value) {
    throw ApiError.badRequest(`"${field}" is not a real calendar date`, {
      code: 'INVALID_DATE',
      details: { field, received: value },
    });
  }

  return parsed;
}

/**
 * Accepts either a business date (`2026-09-06`) or a full ISO instant
 * (`2026-09-06T09:30:00Z`).
 *
 * A bare date is anchored to the *start* of the Kathmandu day; callers wanting
 * the end of one use `endOfBusinessDay`, which is what `parseDateRange` does
 * for the `to` bound.
 */
function parseFlexibleDate(value: string, field: string): Date {
  if (BUSINESS_DATE_PATTERN.test(value)) {
    return parseBusinessDate(value, field);
  }

  const parsed = parseISO(value);

  if (!isValid(parsed)) {
    throw ApiError.badRequest(`"${field}" must be a date (yyyy-MM-dd) or an ISO 8601 timestamp`, {
      code: 'INVALID_DATE',
      details: { field, received: value },
    });
  }

  return parsed;
}

export interface DateRangeInput {
  /** Inclusive lower bound. `yyyy-MM-dd` or ISO 8601. */
  from?: string | undefined;
  /** Inclusive upper bound. `yyyy-MM-dd` or ISO 8601. */
  to?: string | undefined;
}

export interface ParseDateRangeOptions {
  /**
   * Longest span allowed, in days. Defaults to a year.
   *
   * A report filter is an unauthenticated-shaped hole in an otherwise cheap
   * API: `?from=1970-01-01&to=2099-12-31` is a full collection scan and a
   * response nobody wants. A ceiling turns that into a 400 rather than a
   * database incident. Raise it per endpoint where a longer span is genuinely
   * needed.
   */
  maxDays?: number;
  /** Range used when neither bound is supplied. Defaults to today in Kathmandu. */
  fallback?: DateRange;
}

const DEFAULT_MAX_RANGE_DAYS = 366;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Turns report filter input into a validated, inclusive UTC range.
 *
 * The asymmetry in how the two bounds are anchored is deliberate and is what
 * makes `?from=2026-09-01&to=2026-09-30` mean what a person reading it expects:
 * `from` anchors to the *start* of its Kathmandu day, `to` to the *end* of its
 * own. Anchoring both to midnight would silently drop the last day of every
 * range a user asks for — an off-by-one that shows up as a monthly total quietly
 * missing its busiest day.
 *
 * A bound given as a full ISO timestamp is used exactly as given, on the
 * assumption that a caller precise enough to send one means it.
 */
export function parseDateRange(
  input: DateRangeInput,
  options: ParseDateRangeOptions = {},
): DateRange {
  const { maxDays = DEFAULT_MAX_RANGE_DAYS, fallback } = options;
  const { from, to } = input;

  if (from === undefined && to === undefined) {
    return fallback ?? today();
  }

  const start =
    from === undefined
      ? /* Only `to` given: run from the start of that same Kathmandu day, so a
           lone bound reads as "that day" rather than "everything ever until". */
        startOfBusinessDay(parseFlexibleDate(to ?? '', 'to'))
      : parseFlexibleDate(from, 'from');

  const end =
    to === undefined
      ? endOfBusinessDay(start)
      : BUSINESS_DATE_PATTERN.test(to)
        ? endOfBusinessDay(parseBusinessDate(to, 'to'))
        : parseFlexibleDate(to, 'to');

  if (start.getTime() > end.getTime()) {
    throw ApiError.badRequest('"from" must not be after "to"', {
      code: 'INVALID_DATE_RANGE',
      details: { from: start.toISOString(), to: end.toISOString() },
    });
  }

  const spanDays = (end.getTime() - start.getTime()) / MS_PER_DAY;

  if (spanDays > maxDays) {
    throw ApiError.badRequest(`Date range must not exceed ${String(maxDays)} days`, {
      code: 'DATE_RANGE_TOO_LARGE',
      details: { maxDays, requestedDays: Math.ceil(spanDays) },
    });
  }

  return { start, end };
}

/**
 * Query schema for report endpoints, for use with `validate({ query })`.
 *
 * Kept here rather than in a feature module because the shape is the same for
 * every report and the rules it encodes belong with the parsing code that
 * enforces them.
 *
 * ```ts
 * router.get('/sales', validate({ query: dateRangeQuerySchema }), handler);
 * ```
 *
 * Note that it validates *shape* only, and leaves the semantic checks — a
 * `from` after its `to`, a span wider than the ceiling — to `parseDateRange`,
 * which produces the same `ApiError` envelope with more useful detail than a
 * Zod refinement could.
 */
export const dateRangeQuerySchema = z.object({
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
});

export type DateRangeQuery = z.output<typeof dateRangeQuerySchema>;
