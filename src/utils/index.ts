/**
 * Public surface of the shared utilities.
 *
 * Money and date each export a `format` and a `parse`, so they are re-exported
 * under namespaces rather than flattened: `money.format(total)` and
 * `formatInBusinessTime(at, ...)` read unambiguously at a call site, whereas a
 * bare imported `format` does not.
 */
export * as money from '@/utils/money.js';
export type { FormatOptions, RoundingMode } from '@/utils/money.js';

export {
  BUSINESS_TIME_ZONE,
  businessDay,
  dateRangeQuerySchema,
  endOfBusinessDay,
  formatInBusinessTime,
  now,
  parseBusinessDate,
  parseDateRange,
  startOfBusinessDay,
  toBusinessDateString,
  toBusinessTime,
  today,
  yesterday,
  type DateRange,
  type DateRangeInput,
  type DateRangeQuery,
  type ParseDateRangeOptions,
} from '@/utils/date.js';
