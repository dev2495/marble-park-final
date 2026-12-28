import { addToBatch, batchesInput, shortBy, takeRestElsewhere, withBatches, type BatchQty } from '../../../web/src/app/dashboard/counter/counter-batches';

const batch = (lotId: string, free: number) => ({ lotId, text: `Batch ${lotId}`, free, freeText: `${free} pc` });
const line = { batches: [] as BatchQty[], qty: '' as string | number };
const read = (row: typeof line) => [row.qty, row.batches.map((entry) => [entry.lotId, entry.qty])];

describe('batches of one line at the counter', () => {
  it('each scan adds to its own batch; a typed item has none; the quantity is the sum', () => {
    let row = addToBatch(line, batch('A', 5), false);
    row = addToBatch(row, batch('A', 5), false);
    row = addToBatch(row, batch('B', 9), false);
    row = addToBatch(row, null, false);
    expect(read(row)).toEqual([4, [['A', 2], ['B', 1], [null, 1]]]);
    expect(batchesInput(row)).toEqual({ batches: [{ lotId: 'A', qty: 2 }, { lotId: 'B', qty: 1 }] });
    expect(batchesInput(addToBatch(line, null, false))).toEqual({});
  });

  it('stone waits for its sq ft, and adds without float noise', () => {
    const row = addToBatch(addToBatch(line, batch('A', 20.5), true), batch('B', 9), true);
    expect(read(row)).toEqual(['', [['A', ''], ['B', '']]]);
    expect(withBatches(row, row.batches.map((entry, index) => ({ ...entry, qty: index ? '0.2' : '12.1' }))).qty).toBe(12.3);
  });

  it('more than the batch has: the rest moves to another batch only when the seller says so', () => {
    const row = withBatches(line, [{ ...batch('A', 2), qty: '5' }]);
    expect(shortBy(row.batches[0])).toBe(3);
    expect(batchesInput(row)).toEqual({ batches: [{ lotId: 'A', qty: 5 }] });
    expect(read(takeRestElsewhere(row, 'A'))).toEqual([5, [['A', 2], [null, 3]]]);
    expect(read(takeRestElsewhere(withBatches(line, [{ ...batch('A', 0), qty: 2 }, { lotId: null, text: '', free: 0, freeText: '', qty: 1 }]), 'A'))).toEqual([3, [[null, 3]]]);
    expect(takeRestElsewhere(addToBatch(line, batch('A', 5), false), 'A').batches).toHaveLength(1);
  });
});
