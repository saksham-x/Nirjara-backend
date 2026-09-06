import { ApiError } from '@/core/api-error.js';

/**
 * Money as integer paisa.
 *
 * ## Why paisa, and why never a float
 *
 * `0.1 + 0.2 === 0.30000000000000004`. A binary float cannot represent most
 * decimal fractions exactly, so rupee arithmetic drifts: sum a hundred invoice
 * lines and the total is a paisa off, and the day-close report never balances.
 * Storing the smallest indivisible unit as an integer removes the problem
 * rather than papering over it — every amount in this system is an integer
 * count of paisa, in the database, in the API, and in memory.
 *
 * Rupees appear at exactly two edges: parsing what a human typed, and
 * formatting what a human reads. Both live in this file.
 *
 * ## The rounding rule
 *
 * **Half away from zero**, everywhere, unless a call site explicitly asks for
 * something else.
 *
 * `Rs. 12.345` becomes `1235` paisa; `-12.345` becomes `-1235`. This is the
 * rule people are taught at school and the one a customer checking a receipt by
 * hand will apply, which matters more at a shop counter than the statistical
 * neutrality of banker's rounding. It is also symmetric, so refunding a charge
 * cannot leave a stray paisa behind the way half-to-even can.
 *
 * `Math.round` is deliberately not used on its own: it rounds half *up* toward
 * positive infinity, so `Math.round(-0.5)` is `-0`, and a refund would then
 * round differently from the charge it reverses.
 *
 * Amounts are never rounded silently mid-calculation. The two places rounding
 * can happen — `percentage` and `allocate` — say so in their names and their
 * documentation, and `allocate` guarantees the parts still sum to the whole.
 */

export const PAISA_PER_RUPEE = 100;

/**
 * Largest amount accepted, ~Rs. 900 billion expressed in paisa.
 *
 * Far below `Number.MAX_SAFE_INTEGER` so that the intermediate products inside
 * `percentage` and `allocate` stay exact. Any real amount in a salon is orders
 * of magnitude smaller; a value above this is a bug or an injected number, and
 * failing loudly beats silently losing precision.
 */
export const MAX_PAISA = 9e13;

/** How a value falling between two paisa is resolved. */
export type RoundingMode =
  /** Half away from zero. The default; see the note above. */
  | 'nearest'
  /** Toward negative infinity. Use where the customer must not be overcharged. */
  | 'floor'
  /** Toward positive infinity. Use where a fee must not be undercharged. */
  | 'ceil'
  /** Toward zero, discarding the fraction. */
  | 'truncate';

/**
 * Percentages are honoured to four decimal places (0.0001%), which is well past
 * anything a VAT or commission rate needs and keeps intermediates exact.
 */
const PERCENT_SCALE = 10_000;

function roundHalfAwayFromZero(value: number): number {
  /* Math.round breaks the symmetry at .5 for negatives, so the sign is taken
     out first and put back afterwards. */
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/** Applies a rounding mode to a fractional paisa value. */
export function roundPaisa(value: number, mode: RoundingMode = 'nearest'): number {
  switch (mode) {
    case 'nearest':
      return roundHalfAwayFromZero(value);
    case 'floor':
      return Math.floor(value);
    case 'ceil':
      return Math.ceil(value);
    case 'truncate':
      return Math.trunc(value);
  }
}

/** True for a finite integer paisa amount inside the supported range. */
export function isPaisa(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= MAX_PAISA;
}

/**
 * Guards an amount at the boundary of a calculation.
 *
 * Throws a plain `RangeError`, not an `ApiError`: reaching this means a
 * programming error — a float that was never converted, an amount that skipped
 * validation — and that is a 500, not a message to show a customer. Values that
 * come from a person go through `parse`, which throws a 400 instead.
 */
export function assertPaisa(value: number, label = 'amount'): number {
  if (!isPaisa(value)) {
    throw new RangeError(
      `${label} must be an integer number of paisa within +/-${String(MAX_PAISA)}, received ${String(value)}`,
    );
  }
  return value;
}

/**
 * Compares the digits after the paisa place against one half.
 *
 * Done on the digit string rather than by dividing, because the whole point of
 * this path is to never let a binary float decide a rounding boundary.
 * Returns -1 below a half, 0 exactly a half, 1 above.
 */
function compareRemainderToHalf(digits: string): -1 | 0 | 1 {
  const first = digits[0];

  if (first === undefined || first < '5') {
    return -1;
  }
  if (first > '5') {
    return 1;
  }
  /* Leading 5: exactly a half only if everything after it is zero. */
  return /[1-9]/.test(digits.slice(1)) ? 1 : 0;
}

/**
 * Builds paisa from an exact decimal, given as its digit strings.
 *
 * The sign is carried separately and the magnitude is always non-negative, so
 * each rounding mode has one unambiguous meaning: `floor` and `ceil` are
 * defined toward negative and positive infinity, which is a different answer
 * for a negative amount than "away from zero" would be.
 */
function paisaFromDecimalParts(
  sign: 1 | -1,
  wholePart: string,
  fractionPart: string,
  mode: RoundingMode,
): number {
  const rupees = Number(wholePart === '' ? '0' : wholePart);
  const paisaDigits = fractionPart.slice(0, 2).padEnd(2, '0');
  const beyondPaisa = fractionPart.slice(2);

  if (!Number.isSafeInteger(rupees)) {
    throw new RangeError(`Amount is too large to represent exactly: ${wholePart}`);
  }

  let magnitude = rupees * PAISA_PER_RUPEE + Number(paisaDigits);
  const hasRemainder = /[1-9]/.test(beyondPaisa);

  switch (mode) {
    case 'nearest':
      /* >= 0 means "at least a half", and the magnitude is non-negative, so
         rounding it up is rounding away from zero. */
      if (compareRemainderToHalf(beyondPaisa) >= 0) {
        magnitude += 1;
      }
      break;
    case 'truncate':
      break;
    case 'floor':
      /* Toward negative infinity: a negative amount grows in magnitude. */
      if (sign === -1 && hasRemainder) {
        magnitude += 1;
      }
      break;
    case 'ceil':
      if (sign === 1 && hasRemainder) {
        magnitude += 1;
      }
      break;
  }

  return sign * magnitude;
}

/**
 * Rupees to paisa. `toPaisa(12.345)` is `1235`.
 *
 * ## Why this goes via the number's decimal string
 *
 * The obvious `Math.round(rupees * 100)` is wrong twice over. `12.34 * 100` is
 * `1233.9999999999998`, so truncating loses a paisa on roughly every third
 * amount; and `1.005 * 100` is `100.49999999999999`, so even rounding gives
 * `100` where a person reading `1.005` expects `101`.
 *
 * `String(rupees)` gives the *shortest decimal that round-trips to this double*
 * — `'1.005'`, `'12.34'` — which is precisely the decimal the author of the
 * literal (or the JSON) meant. Rounding that digit string is exact, and makes
 * `toPaisa(1.005)` and `parse('1.005')` agree instead of differing by a paisa
 * for reasons no reader could be expected to reconstruct.
 *
 * This does not rescue a number that was *already* damaged by arithmetic —
 * `toPaisa(0.1 + 0.2)` is `30`, because `String(0.1 + 0.2)` is
 * `'0.30000000000000004'` and that genuinely is the value it was handed. The
 * rule stands: do the arithmetic in paisa, convert once, at the edge.
 */
export function toPaisa(rupees: number, mode: RoundingMode = 'nearest'): number {
  if (!Number.isFinite(rupees)) {
    throw new RangeError(`Expected a finite number of rupees, received ${String(rupees)}`);
  }

  const text = String(Math.abs(rupees));

  /* Exponential notation means a magnitude below ~1e-7 rupees (a ten-thousandth
     of a paisa, which rounds to nothing) or above 1e21 (which the range check
     rejects). Neither is worth a decimal path. */
  if (text.includes('e')) {
    return assertPaisa(roundPaisa(rupees * PAISA_PER_RUPEE, mode), 'rupees');
  }

  const [wholePart = '0', fractionPart = ''] = text.split('.');

  return assertPaisa(
    paisaFromDecimalParts(rupees < 0 ? -1 : 1, wholePart, fractionPart, mode),
    'rupees',
  );
}

/**
 * Paisa to rupees, as a float.
 *
 * **For display and serialisation only.** The returned number is subject to
 * exactly the float problems this module exists to avoid, so never feed it back
 * into a calculation — do the arithmetic in paisa and convert once, at the end.
 */
export function fromPaisa(paisa: number): number {
  return assertPaisa(paisa) / PAISA_PER_RUPEE;
}

export interface FormatOptions {
  /** Prefix. Defaults to `'Rs. '`. Pass `''` for a bare number. */
  symbol?: string;
  /** Show the paisa part. Default true, so `Rs. 1,200.00` rather than `Rs. 1,200`. */
  decimals?: boolean;
  /**
   * Digit grouping.
   *
   * `'international'` (the default) groups in thousands: `1,234,567.50`.
   * `'south-asian'` uses the lakh/crore grouping familiar from Nepali and
   * Indian receipts: `12,34,567.50`.
   *
   * International is the default because the highest-volume consumers are
   * exports — spreadsheets and accounting software — which expect it, and
   * because the two agree for every amount below a lakh, which is almost all of
   * them. Printed receipts can opt into the other per call site rather than
   * this being a global switch nobody remembers is there.
   */
  grouping?: 'international' | 'south-asian';
}

/** `Intl` instances are expensive to construct and are reused across calls. */
const NUMBER_FORMATS = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: string, fractionDigits: number): Intl.NumberFormat {
  const key = `${locale}:${String(fractionDigits)}`;
  let existing = NUMBER_FORMATS.get(key);

  if (existing === undefined) {
    existing = new Intl.NumberFormat(locale, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
      useGrouping: true,
    });
    NUMBER_FORMATS.set(key, existing);
  }

  return existing;
}

/**
 * Formats paisa for a human: `format(123450)` is `'Rs. 1,234.50'`.
 *
 * Grouping and the decimal separator come from `Intl` rather than hand-rolled
 * string surgery, so both conventions are correct without this file owning a
 * table of separator rules.
 */
export function format(paisa: number, options: FormatOptions = {}): string {
  const { symbol = 'Rs. ', decimals = true, grouping = 'international' } = options;

  assertPaisa(paisa);

  /* en-IN is the locale that implements lakh/crore grouping; en-US is plain
     thousands. Only the grouping is taken from the locale — the symbol is ours,
     because neither locale would produce "Rs.". */
  const locale = grouping === 'south-asian' ? 'en-IN' : 'en-US';

  /* Formatted from a sign-stripped value so the minus lands before the symbol
     ("-Rs. 5.00"), which is how a credit note is written, rather than between
     them ("Rs. -5.00"). */
  const sign = paisa < 0 ? '-' : '';
  const magnitude = Math.abs(paisa);
  const whole = Math.trunc(magnitude / PAISA_PER_RUPEE);
  const remainder = magnitude % PAISA_PER_RUPEE;

  /* `decimals: false` rounds to the nearest rupee rather than truncating, by
     the module's usual half-away-from-zero rule. Truncating would make a column
     of figures visibly under-sum its own total, which is worse than the
     alternative in the one place this option is used: a summary a person reads.
     Never compute from a value that has been through here.

     Reassembled as a float only for Intl, which is the one consumer that wants
     one, and only after the integer split has already fixed both digits. */
  const value = decimals
    ? whole + remainder / PAISA_PER_RUPEE
    : roundHalfAwayFromZero(magnitude / PAISA_PER_RUPEE);

  return `${sign}${symbol}${numberFormat(locale, decimals ? 2 : 0).format(value)}`;
}

/**
 * Anything a person might reasonably type into an amount field: an optional
 * sign, an optional currency prefix, grouping commas in either convention, and
 * at most two decimal places.
 *
 * Everything else is rejected rather than guessed at — `12.3.4` is a typo, and
 * silently reading it as `12.3` is how a customer gets charged the wrong amount.
 */
const MONEY_INPUT =
  /^([+-]?)\s*(?:(?:rs\.?|npr|रू\.?|₹)\s*)?((?:\d{1,3}(?:,\d{2,3})*|\d+)(?:\.\d{1,2})?)$/i;

/**
 * Parses user input into paisa, or returns `null`.
 *
 * The non-throwing half of the pair — use it inside a Zod `refine`/`transform`,
 * or anywhere a failure is not exceptional.
 */
export function tryParse(input: string | number): number | null {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || Math.abs(input) * PAISA_PER_RUPEE > MAX_PAISA) {
      return null;
    }
    return toPaisa(input);
  }

  const match = MONEY_INPUT.exec(input.trim());

  if (match === null) {
    return null;
  }

  const [, sign = '', digits = ''] = match;
  const [wholePart = '0', fractionPart = ''] = digits.replaceAll(',', '').split('.');

  /* The pattern puts no ceiling on how many digits someone can type, and
     `paisaFromDecimalParts` throws past the exact-integer range. A number too
     big to represent is a rejected input here, not a crash. */
  if (!Number.isSafeInteger(Number(wholePart))) {
    return null;
  }

  /* The same exact-decimal path `toPaisa` uses. Going via Number() on the whole
     string and multiplying by 100 would reintroduce the float error this
     module exists to avoid — '0.07' * 100 is 7.000000000000001 — and would
     make a typed amount and a literal amount disagree. The regex has already
     capped the input at two decimal places, so no rounding happens here. */
  const total = paisaFromDecimalParts(sign === '-' ? -1 : 1, wholePart, fractionPart, 'nearest');

  return isPaisa(total) ? total : null;
}

/**
 * Parses user input into paisa, throwing a 400 if it cannot.
 *
 * Throws `ApiError` rather than a plain `Error` because the only caller is a
 * request handler acting on something a person typed: that is a bad request,
 * not a server fault, and it should reach the client through the standard error
 * envelope with the field name attached.
 */
export function parse(input: string | number, field = 'amount'): number {
  const paisa = tryParse(input);

  if (paisa === null) {
    throw ApiError.badRequest(
      `"${field}" is not a valid amount. Expected something like 1250 or 1,250.50`,
      { code: 'INVALID_AMOUNT', details: { field } },
    );
  }

  return paisa;
}

/**
 * A percentage of an amount, rounded once, explicitly.
 *
 * `percentage(125000, 13)` — 13% VAT on Rs. 1,250 — is `16250` paisa.
 *
 * The rate is scaled to an integer before it ever touches the amount, so a rate
 * that is not exactly representable in binary (13.1 is not) contributes its
 * representation error once, four decimal places below anything that could
 * change the result, instead of propagating through the multiplication.
 */
export function percentage(paisa: number, percent: number, mode: RoundingMode = 'nearest'): number {
  assertPaisa(paisa);

  if (!Number.isFinite(percent)) {
    throw new RangeError(`Expected a finite percentage, received ${String(percent)}`);
  }

  const scaledPercent = Math.round(percent * PERCENT_SCALE);
  const product = paisa * scaledPercent;

  if (!Number.isSafeInteger(product)) {
    throw new RangeError(
      `Computing ${String(percent)}% of ${String(paisa)} paisa exceeds exact integer precision`,
    );
  }

  return roundPaisa(product / (PERCENT_SCALE * 100), mode);
}

/**
 * Splits an amount across weighted parts so the parts sum **exactly** to the
 * amount.
 *
 * ```
 * allocate(10000, [1, 1, 1])       // [3334, 3333, 3333]  -> sums to 10000
 * allocate(-500,  [3, 1])          // [-375, -125]
 * allocate(999,   [50000, 25000])  // [666, 333]
 * ```
 *
 * ## Why not multiply each weight by the ratio and round
 *
 * Because rounding each part on its own loses or invents paisa. A Rs. 100
 * discount split three ways gives 33.33 three times, which is 99.99 — and then
 * the invoice total does not match the sum of its lines and somebody loses an
 * afternoon to it. Both directions the business needs this run into it:
 * spreading a bill-level discount back over line items, and splitting a service
 * charge between the staff who performed the service.
 *
 * ## The rule
 *
 * Largest remainder (Hamilton's method). Each part takes its exact integer
 * share, then the paisa left over are handed out one each to the parts with the
 * largest discarded fraction. Ties go to the earlier index, so the result is
 * deterministic: re-running the same split cannot move a paisa between two line
 * items, and a stored allocation can be recomputed and compared.
 *
 * Remainders are compared as exact integers (`amount * weight mod totalWeight`),
 * never as floats, so the ordering cannot flip on a value that happens to land
 * on a representation boundary.
 *
 * ## Constraints
 *
 * Weights must be non-negative integers, which every real weight here already
 * is: a line total in paisa, a headcount, a whole-number ratio. Fractional
 * ratios should be scaled by the caller — `[33.3, 33.4, 33.3]` becomes
 * `[333, 334, 333]` — because that is the caller choosing the precision of
 * their own split rather than this function guessing it for them.
 *
 * If every weight is zero the amount is split as evenly as possible.
 * "Proportional to nothing" has no other sensible reading, and throwing would
 * make allocating across zero-value lines a special case at every call site.
 */
export function allocate(paisa: number, weights: readonly number[]): number[] {
  assertPaisa(paisa);

  if (weights.length === 0) {
    return [];
  }

  for (const [index, weight] of weights.entries()) {
    if (!Number.isInteger(weight) || weight < 0) {
      throw new RangeError(
        `allocate() weights must be non-negative integers; weights[${String(index)}] is ${String(weight)}`,
      );
    }
  }

  const totalWeight = weights.reduce((total, weight) => total + weight, 0);

  /* All-zero weights: fall back to an equal split by treating every part as
     weight 1, which the same largest-remainder pass below then distributes. */
  const effective = totalWeight === 0 ? weights.map(() => 1) : weights;
  const effectiveTotal = totalWeight === 0 ? weights.length : totalWeight;

  /* The sign is handled by allocating the magnitude and negating. That keeps
     the floor/remainder arithmetic on non-negative integers, where "largest
     remainder" means one unambiguous thing, and it guarantees that allocating a
     refund mirrors the allocation of the charge it reverses. */
  const sign = paisa < 0 ? -1 : 1;
  const magnitude = Math.abs(paisa);

  if (!Number.isSafeInteger(magnitude * Math.max(...effective))) {
    throw new RangeError('allocate() inputs are too large to distribute without losing precision');
  }

  const shares = effective.map((weight) => {
    const numerator = magnitude * weight;
    const base = Math.floor(numerator / effectiveTotal);
    return { base, remainder: numerator - base * effectiveTotal };
  });

  const result = shares.map((share) => share.base);
  let leftover = magnitude - result.reduce((total, share) => total + share, 0);

  /* Ordered by remainder descending, then index ascending — the tiebreak that
     makes the result stable. */
  const order = shares
    .map((share, index) => ({ index, remainder: share.remainder }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);

  for (const { index } of order) {
    if (leftover <= 0) {
      break;
    }
    result[index] = (result[index] ?? 0) + 1;
    leftover -= 1;
  }

  return sign === -1 ? result.map((share) => -share) : result;
}

/** Sums paisa amounts, checking each one is a real integer amount as it goes. */
export function sum(amounts: readonly number[]): number {
  return assertPaisa(
    amounts.reduce<number>((total, amount) => total + assertPaisa(amount), 0),
    'sum',
  );
}
