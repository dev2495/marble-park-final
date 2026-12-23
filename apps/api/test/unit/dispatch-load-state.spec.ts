import { chooseBatches } from '../../src/modules/dispatch/dispatch-load.service';
import { join } from 'path';

// Loaded by path at run time. A plain import would pull the web app into the API's own build and move dist/src/main.js.
const { batchesFor, fitQuantity, mixedItems, quantityText, reconcile, setQuantity, stepQuantity, typedQuantity } = require(join(__dirname, '../../../web/src/app/dashboard/dispatch/load-state'));

/** The small sums the dispatch screen does while staff tick, beside the server's own choice of batches. */
const batch = (lotId: string, quantity: number, shade: string | null, day: number) => ({
  lotId, lotNumber: lotId, locationId: 'G', place: 'Rack', shade, shadeNotMarked: false, shadeText: shade ? `Shade ${shade}` : 'Shade not written', receivedAt: `2026-12-0${day}T00:00:00.000Z`, quantity, text: '',
});
const amount = (quantity: number) => ({ quantity, text: '' });
const line = (over: Record<string, any> = {}): any => {
  const batches = over.batches || [batch('old', 10, '12', 1), batch('mid', 30, '04', 2), batch('new', 6, '12', 3)];
  const ready = batches.reduce((sum: number, row: any) => sum + row.quantity, 0);
  return {
    id: 'L1', name: 'Tile', sku: 'T', finish: null, brand: null, category: 'Tiles', room: null, specialOrder: false, productId: 'P', unit: 'Box', step: 4, piecesPerBox: 4, soldBy: 'BOX', isTile: true,
    ordered: amount(80), sent: amount(0), onSlips: amount(0), ready: amount(ready), toCome: amount(80 - ready), sentShades: [], ...over, batches,
  };
};
const order = (lines: any[]) => ({ salesOrderId: 'O', orderNumber: 'SO', customer: { id: 'C', name: 'Asha' }, area: '', salesperson: null, deliverComplete: false, due: 0, nothingToPay: false, daysHere: 0, arrivedAt: '', promisedDate: null, lines, hiddenLines: 0, waitingLines: 0, left: [] });

describe('dispatch screen sums', () => {
  it('chooses the same batches as the server', () => {
    for (const sentShades of [[], ['04'], ['12']]) {
      const item = line({ sentShades });
      for (const quantity of [4, 12, 16, 20, 28, 40, 46]) {
        const server = chooseBatches(item.batches.map((row: any) => ({ lotId: row.lotId, locationId: row.locationId, quantity: row.quantity, shade: row.shade, receivedAt: new Date(row.receivedAt).getTime() })), quantity, sentShades);
        expect({ quantity, sentShades, batches: batchesFor(item, quantity, null).map((row: any) => [row.lotId, row.going]) }).toEqual({ quantity, sentShades, batches: server.map((row) => [row.lotId, row.quantity]) });
      }
    }
  });
  it('keeps to whole boxes, or everything that is here', () => {
    const item = line();
    expect([fitQuantity(item, 7), fitQuantity(item, 46), fitQuantity(item, 99), fitQuantity(item, -3), fitQuantity(item, NaN)]).toEqual([4, 46, 46, 0, 0]);
    expect([stepQuantity(item, 44, 1), stepQuantity(item, 46, -1), stepQuantity(item, 4, -1), stepQuantity(item, 0, 1)]).toEqual([46, 44, 0, 4]);
  });
  it('sees two shades only when a new one joins, and drops a reason that no longer applies', () => {
    const item = line();
    let picked = setQuantity({}, order([item]), item, 46);
    expect(mixedItems(picked.O)).toEqual(['P']);
    picked = { O: { ...picked.O, mixedShadeReason: 'Customer agreed' } };
    expect(setQuantity(picked, order([item]), item, 44).O.mixedShadeReason).toBe('Customer agreed');
    expect(setQuantity(picked, order([item]), item, 16).O.mixedShadeReason).toBe('');
    expect(mixedItems(setQuantity({}, order([item]), line({ sentShades: ['12'] }), 28).O)).toEqual(['P']);
    expect(mixedItems(setQuantity({}, order([item]), line({ sentShades: ['04', '12'] }), 46).O)).toEqual([]);
  });
  it('brings a load down to what is left, says so, and leaves unchecked orders alone', () => {
    const item = line();
    const picked = setQuantity({}, order([item]), item, 46);
    const less = line({ batches: [batch('mid', 10, '04', 2)] });
    const result = reconcile(picked, [order([less])], ['O']);
    expect(result.picked.O.lines.L1.quantity).toBe(10);
    expect(result.changes[0]).toMatch(/2 Box \+ 2 pc is left.*changed from 11 Box \+ 2 pc/);
    expect(reconcile(picked, [], ['O'])).toMatchObject({ picked: {}, changes: [expect.stringMatching(/no longer here/)] });
    expect(reconcile(picked, [], []).picked).toEqual(picked);
  });
  it('reads, types and sends stone in sq ft with two decimals; tiles and pieces read as before', () => {
    const slab = line({ unit: 'sq ft', step: 100, piecesPerBox: 1, soldBy: null, isTile: false, isStone: true, batches: [batch('slab', 2150, null, 1), batch('cut', 1235, null, 2)] });
    expect([2150, 1235, 5, 0, 123456789].map((quantity) => quantityText(slab, quantity))).toEqual(['21.50 sq ft', '12.35 sq ft', '0.05 sq ft', '0.00 sq ft', '12,34,567.89 sq ft']);
    expect(['21.50', '12.35', '0.05', '.05', '12.', '1,234.5', '', '1.1', '8.2'].map((text) => typedQuantity(true, text))).toEqual([2150, 1235, 5, 5, 1200, 123450, 0, 110, 820]);
    for (const text of ['12.345', '-1', 'abc', '1.2.3', '.']) expect([text, typedQuantity(true, text)]).toEqual([text, NaN]);
    expect([fitQuantity(slab, 1235), fitQuantity(slab, 5), fitQuantity(slab, 2150), fitQuantity(slab, 9999)]).toEqual([1235, 5, 2150, 3385]);
    expect([stepQuantity(slab, 1235, 1), stepQuantity(slab, 1235, -1), stepQuantity(slab, 5, -1), stepQuantity(slab, 3300, 1), stepQuantity(slab, 3385, -1)]).toEqual([1300, 1200, 0, 3385, 3300]);
    expect(batchesFor(slab, 2155, null).map((row: any) => [row.lotId, row.going])).toEqual([['slab', 2150], ['cut', 5]]);
    const picked = setQuantity({}, order([slab]), slab, 2155);
    expect(reconcile(picked, [order([{ ...slab, batches: [batch('cut', 1235, null, 2)], ready: amount(1235) }])], ['O']).changes[0]).toMatch(/12\.35 sq ft is left.*changed from 21\.55 sq ft/);
    expect(['4', '4.5', '-1'].map((text) => typedQuantity(false, text))).toEqual([4, NaN, NaN]);
    expect([quantityText(line(), 46), quantityText(line({ step: 1, piecesPerBox: 1, soldBy: null, unit: 'pc' }), 5), quantityText(line({ step: 1, soldBy: 'PIECE' }), 5)]).toEqual(['11 Box + 2 pc', '5 pc', '1 Box + 1 pc']);
  });
});
