import { describe, expect, it } from 'vitest';

import {
  allocate,
  assertPaisa,
  format,
  fromPaisa,
  MAX_PAISA,
  parse,
  percentage,
  roundPaisa,
  sum,
  toPaisa,
  tryParse,
} from '@/utils/money.js';

describe('toPaisa', () => {
  it('converts whole and fractional rupees', () => {
    expect(toPaisa(0)).toBe(0);
    expect(toPaisa(1)).toBe(100);
    expect(toPaisa(1234.5)).toBe(123_450);
  });

  it('survives the float values that make naive conversion wrong', () => {
    /* 12.34 * 100 is 1233.9999999999998 and 8.29 * 100 is 828.9999999999999.
       Truncating either loses a paisa on an amount a customer typed. */
    expect(toPaisa(12.34)).toBe(1234);
    expect(toPaisa(8.29)).toBe(829);
    expect(toPaisa(0.07)).toBe(7);

    /* The one Math.round(x * 100) also gets wrong: 1.005 * 100 is
       100.49999999999999, so rounding the product gives 100. Going via the
       decimal string gives the answer a person reading "1.005" expects. */
    expect(toPaisa(1.005)).toBe(101);
    expect(toPaisa(2.675)).toBe(268);
  });

  it('agrees with parse() wherever both accept the value', () => {
    /* If these ever diverge, the same amount means two different things
       depending on whether it arrived as a JSON number or as a typed string. */
    for (const value of [12.34, 0.07, 8.29, 1234.5, 0, 1, -25.25]) {
      expect(toPaisa(value)).toBe(parse(String(value)));
    }
  });

  it('accepts a third decimal place where parse() deliberately refuses one', () => {
    /* Not an inconsistency. A number literal with three decimals is a value the
       program computed, and rounding it is the only thing to do. Three decimals
       *typed into a form* is a typo, and rounding it silently is how someone
       gets charged an amount they never entered — so parse rejects it. */
    expect(toPaisa(1.005)).toBe(101);
    expect(tryParse('1.005')).toBeNull();
  });

  it('cannot rescue a number that arithmetic already damaged', () => {
    /* The documented limit. String(0.1 + 0.2) is '0.30000000000000004', and
       that genuinely is the value handed over — hence the rule that arithmetic
       happens in paisa and conversion happens once, at the edge. */
    expect(toPaisa(0.1 + 0.2)).toBe(30);
  });

  it('rounds half away from zero, symmetrically', () => {
    expect(toPaisa(0.125)).toBe(13);
    expect(toPaisa(-0.125)).toBe(-13);
    /* The whole reason Math.round is not used directly: Math.round(-0.5) is -0,
       so a refund would round differently from the charge it reverses. */
    expect(toPaisa(-0.005)).toBe(-1);
    expect(toPaisa(0.005)).toBe(1);
  });

  it('honours an explicit rounding mode', () => {
    expect(toPaisa(1.239, 'floor')).toBe(123);
    expect(toPaisa(1.231, 'ceil')).toBe(124);
    expect(toPaisa(-1.239, 'truncate')).toBe(-123);
    expect(toPaisa(-1.239, 'floor')).toBe(-124);
  });

  it('rejects values that are not finite', () => {
    expect(() => toPaisa(Number.NaN)).toThrow(RangeError);
    expect(() => toPaisa(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('roundPaisa', () => {
  it('applies each mode at the .5 boundary in both directions', () => {
    expect(roundPaisa(2.5)).toBe(3);
    expect(roundPaisa(-2.5)).toBe(-3);
    expect(roundPaisa(2.5, 'floor')).toBe(2);
    expect(roundPaisa(-2.5, 'floor')).toBe(-3);
    expect(roundPaisa(2.5, 'ceil')).toBe(3);
    expect(roundPaisa(-2.5, 'ceil')).toBe(-2);
    expect(roundPaisa(2.9, 'truncate')).toBe(2);
    expect(roundPaisa(-2.9, 'truncate')).toBe(-2);
  });
});

describe('fromPaisa / assertPaisa', () => {
  it('converts back to rupees', () => {
    expect(fromPaisa(123_450)).toBe(1234.5);
    expect(fromPaisa(-7)).toBe(-0.07);
  });

  it('refuses anything that is not an integer amount', () => {
    expect(() => fromPaisa(12.5)).toThrow(RangeError);
    expect(() => assertPaisa(MAX_PAISA + 1)).toThrow(RangeError);
    expect(() => assertPaisa(Number.NaN)).toThrow(RangeError);
  });
});

describe('format', () => {
  it('formats the documented example', () => {
    expect(format(123_450)).toBe('Rs. 1,234.50');
  });

  it('always shows both paisa digits', () => {
    expect(format(0)).toBe('Rs. 0.00');
    expect(format(5)).toBe('Rs. 0.05');
    expect(format(50)).toBe('Rs. 0.50');
    expect(format(100)).toBe('Rs. 1.00');
  });

  it('puts the sign before the symbol', () => {
    expect(format(-123_450)).toBe('-Rs. 1,234.50');
  });

  it('groups per the chosen convention', () => {
    expect(format(123_456_750)).toBe('Rs. 1,234,567.50');
    expect(format(123_456_750, { grouping: 'south-asian' })).toBe('Rs. 12,34,567.50');
    /* Below a lakh the two conventions agree, which is why international is a
       safe default for a salon. */
    expect(format(999_900, { grouping: 'south-asian' })).toBe('Rs. 9,999.00');
  });

  it('honours symbol and decimals options', () => {
    expect(format(123_450, { symbol: '' })).toBe('1,234.50');
    /* decimals: false rounds to the nearest rupee rather than truncating, so a
       column of summary figures does not visibly under-sum its own total. */
    expect(format(123_450, { decimals: false })).toBe('Rs. 1,235');
    expect(format(123_440, { decimals: false })).toBe('Rs. 1,234');
    expect(format(-123_450, { decimals: false })).toBe('-Rs. 1,235');
  });
});

describe('parse / tryParse', () => {
  it('accepts what a person actually types', () => {
    expect(tryParse('1250')).toBe(125_000);
    expect(tryParse('1,250.50')).toBe(125_050);
    expect(tryParse('Rs. 1,250.50')).toBe(125_050);
    expect(tryParse('rs1250')).toBe(125_000);
    expect(tryParse('NPR 40')).toBe(4000);
    expect(tryParse('  99.9  ')).toBe(9990);
    expect(tryParse('-25.25')).toBe(-2525);
    expect(tryParse('12,34,567.50')).toBe(123_456_750);
  });

  it('is exact for the values that break float multiplication', () => {
    expect(tryParse('0.07')).toBe(7);
    expect(tryParse('8.29')).toBe(829);
    expect(tryParse('1234.56')).toBe(123_456);
  });

  it('rejects ambiguous or malformed input instead of guessing', () => {
    expect(tryParse('12.3.4')).toBeNull();
    expect(tryParse('12.345')).toBeNull();
    expect(tryParse('abc')).toBeNull();
    expect(tryParse('')).toBeNull();
    expect(tryParse('1e5')).toBeNull();
    expect(tryParse('$50')).toBeNull();
    expect(tryParse(Number.NaN)).toBeNull();
  });

  it('throws a 400-shaped ApiError from parse', () => {
    expect(() => parse('nonsense', 'total')).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'INVALID_AMOUNT' }),
    );
    expect(parse('1,250.50')).toBe(125_050);
  });
});

describe('percentage', () => {
  it('computes VAT and discounts', () => {
    expect(percentage(125_000, 13)).toBe(16_250);
    expect(percentage(100_000, 10)).toBe(10_000);
    expect(percentage(0, 13)).toBe(0);
    expect(percentage(125_000, 0)).toBe(0);
  });

  it('rounds half away from zero at the boundary', () => {
    /* 50% of 1 paisa is exactly 0.5. */
    expect(percentage(1, 50)).toBe(1);
    expect(percentage(-1, 50)).toBe(-1);
    expect(percentage(3, 50)).toBe(2);
    expect(percentage(1, 50, 'floor')).toBe(0);
    expect(percentage(1, 50, 'ceil')).toBe(1);
  });

  it('handles fractional rates without float drift', () => {
    expect(percentage(100_000, 2.5)).toBe(2500);
    expect(percentage(100_000, 13.1)).toBe(13_100);
    expect(percentage(299_900, 7.5)).toBe(22_493);
  });

  it('rejects rates that are not finite', () => {
    expect(() => percentage(100, Number.NaN)).toThrow(RangeError);
  });
});

describe('allocate', () => {
  it('splits evenly when it can', () => {
    expect(allocate(9000, [1, 1, 1])).toStrictEqual([3000, 3000, 3000]);
  });

  it('distributes the remainder without losing or inventing paisa', () => {
    /* The canonical failure: 100.00 three ways is 33.33 each, which is 99.99.
       Largest remainder gives the extra paisa to the first part instead. */
    const parts = allocate(10_000, [1, 1, 1]);
    expect(parts).toStrictEqual([3334, 3333, 3333]);
    expect(sum(parts)).toBe(10_000);
  });

  it('weights proportionally', () => {
    expect(allocate(10_000, [3, 1])).toStrictEqual([7500, 2500]);
    expect(allocate(999, [50_000, 25_000])).toStrictEqual([666, 333]);
  });

  it('mirrors exactly for negative amounts, so a refund reverses its charge', () => {
    const charge = allocate(10_000, [1, 1, 1]);
    const refund = allocate(-10_000, [1, 1, 1]);
    expect(refund).toStrictEqual(charge.map((part) => -part));
    expect(sum(refund)).toBe(-10_000);
  });

  it('always sums exactly to the total, across many awkward splits', () => {
    const amounts = [1, 7, 99, 100, 999, 1000, 12_345, 999_999, 1_000_003];
    const weightSets = [
      [1, 1, 1],
      [1, 2, 3],
      [7, 11, 13, 17],
      [1, 1, 1, 1, 1, 1, 1],
      [999, 1],
      [1, 0, 0],
      [5],
    ];

    for (const amount of amounts) {
      for (const weights of weightSets) {
        const parts = allocate(amount, weights);
        expect(parts).toHaveLength(weights.length);
        expect(sum(parts)).toBe(amount);
        expect(parts.every((part) => Number.isInteger(part))).toBe(true);
      }
    }
  });

  it('gives every paisa to the only weighted part', () => {
    expect(allocate(1000, [1, 0, 0])).toStrictEqual([1000, 0, 0]);
  });

  it('is deterministic: ties go to the earlier index', () => {
    expect(allocate(10_000, [1, 1, 1])).toStrictEqual(allocate(10_000, [1, 1, 1]));
    /* Two paisa left over, three equal claims: the first two win. */
    expect(allocate(11, [1, 1, 1])).toStrictEqual([4, 4, 3]);
  });

  it('splits evenly when every weight is zero', () => {
    expect(allocate(10, [0, 0, 0, 0])).toStrictEqual([3, 3, 2, 2]);
    expect(sum(allocate(10, [0, 0, 0, 0]))).toBe(10);
  });

  it('handles the degenerate inputs', () => {
    expect(allocate(1000, [])).toStrictEqual([]);
    expect(allocate(0, [1, 2, 3])).toStrictEqual([0, 0, 0]);
    expect(allocate(1, [1, 1, 1])).toStrictEqual([1, 0, 0]);
  });

  it('rejects fractional or negative weights rather than guessing a scale', () => {
    expect(() => allocate(1000, [33.3, 33.4, 33.3])).toThrow(RangeError);
    expect(() => allocate(1000, [1, -1])).toThrow(RangeError);
  });
});

describe('sum', () => {
  it('adds amounts and validates each one', () => {
    expect(sum([])).toBe(0);
    expect(sum([100, 250, -50])).toBe(300);
    expect(() => sum([100, 1.5])).toThrow(RangeError);
  });
});
