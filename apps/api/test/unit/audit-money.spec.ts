import { priceQuoteLines } from '@marble-park/pricing-contract';
import { LineMoney, nextPart } from '../../src/modules/common/money-parts';

const quote = (lines: Array<[number, number]>, discount: number) => priceQuoteLines(
  lines.map(([rate, quantity]) => ({ mrpInclusive: rate, nrpInclusive: rate, priceRateBasis: 'PIECE', nrpMode: 'FIXED_NRP', nrpInput: rate, quantity, taxRate: 18 })) as any,
  { mode: 'FIXED_AMOUNT', value: discount },
) as any;
const sum = (rows: any[], field: string) => Math.round(rows.reduce((total, row) => total + Number(row[field]) * 100, 0)) / 100;

describe('whole-quote discount on a last line worth a few paise', () => {
  const twenty = Array.from({ length: 20 }, () => [100.01, 1] as [number, number]);
  it.each([999.95, 999.88, 1500.03, 2000.25])('%d is shared exactly, never below zero and never above a line', (discount) => {
    const { lines, totals } = quote([...twenty, [0.05, 1]], discount);
    expect(sum(lines, 'quoteDiscountAllocatedInclusive')).toBe(discount);
    expect(totals.quoteDiscountInclusive).toBe(discount);
    for (const line of lines) {
      expect(line.quoteDiscountAllocatedInclusive).toBeGreaterThanOrEqual(0);
      expect(line.quoteDiscountAllocatedInclusive).toBeLessThanOrEqual(line.specialValueInclusive);
    }
  });
  it('leaves an ordinary quote as it was: the last line takes the rounding', () => {
    expect(quote([[100, 1], [100, 1], [100, 1]], 100).lines.map((line: any) => line.quoteDiscountAllocatedInclusive)).toEqual([33.33, 33.33, 33.34]);
  });
});

describe('a line billed or returned in parts', () => {
  const line = { taxableValue: 300.09, taxAmount: 54.02, grossLineTotal: 354.11, quoteDiscountAllocatedInclusive: 10 };
  it('adds up to the line to the paisa, with value and GST adding up on every part', () => {
    const parts: any[] = [];
    for (let index = 0; index < 3; index += 1) parts.push({ quantity: 1, ...new LineMoney(line, 3, parts).next(1) });
    for (const field of ['taxableValue', 'taxAmount', 'grossLineTotal', 'quoteDiscountAllocatedInclusive'] as const) expect(sum(parts, field)).toBe(line[field]);
    for (const part of parts) expect(part.grossLineTotal).toBeCloseTo(part.taxableValue + part.taxAmount, 6);
  });
  it('does not charge an earlier price difference again after the line changed', () => {
    expect(nextPart(200, 2, 1, { quantity: 1, amount: 150 })).toBe(100);
  });
  it('stands alone when more goes out than the line has', () => {
    expect(nextPart(300, 3, 1, { quantity: 3, amount: 300 })).toBe(100);
  });
});
