const paisa = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/**
 * The next part of an amount when a line is billed or returned in several goes. Each part is what brings the
 * running total to its right place, so the parts add up to the line to the paisa. When the line itself changed
 * in between (a new price, more pieces), the earlier parts belong to other figures: this part then stands alone.
 */
export function nextPart(total: number, whole: number, quantity: number, taken: { quantity: number; amount: number }): number {
  const alone = paisa(total * quantity / whole);
  const upTo = taken.quantity + quantity;
  if (upTo > whole + 1e-6) return alone;
  const running = paisa(paisa(total * upTo / whole) - taken.amount);
  return running >= 0 && Math.abs(running - alone) <= 0.05 ? running : alone;
}

type Money = { taxableValue?: any; taxAmount?: any; grossLineTotal?: any; quoteDiscountAllocatedInclusive?: any };

/** Splits one line's money over its parts, in order. `earlier` are the parts already saved. */
export class LineMoney {
  private taken = { quantity: 0, taxableValue: 0, taxAmount: 0, grossLineTotal: 0, quoteDiscountAllocatedInclusive: 0 };

  constructor(private line: Money, private whole: number, earlier: Array<Money & { quantity: number }> = []) {
    for (const part of earlier) this.add(part.quantity, part);
  }

  next(quantity: number) {
    const share = (field: keyof Money) => nextPart(Number(this.line[field] || 0), this.whole, quantity, { quantity: this.taken.quantity, amount: this.taken[field] });
    const taxableValue = share('taxableValue');
    const taxAmount = share('taxAmount');
    // Value and GST always add up to the total printed beside them, when they do so on the line itself.
    const addsUp = Math.abs(Number(this.line.taxableValue || 0) + Number(this.line.taxAmount || 0) - Number(this.line.grossLineTotal || 0)) < 0.005;
    const part = {
      taxableValue, taxAmount,
      grossLineTotal: addsUp ? paisa(taxableValue + taxAmount) : share('grossLineTotal'),
      quoteDiscountAllocatedInclusive: share('quoteDiscountAllocatedInclusive'),
    };
    this.add(quantity, part);
    return part;
  }

  private add(quantity: number, part: Money) {
    this.taken.quantity += Number(quantity || 0);
    for (const field of ['taxableValue', 'taxAmount', 'grossLineTotal', 'quoteDiscountAllocatedInclusive'] as const) this.taken[field] = paisa(this.taken[field] + Number(part[field] || 0));
  }
}
