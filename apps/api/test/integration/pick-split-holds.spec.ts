import { Harness, Session } from '../harness';
import { groupHoldsByPickIdentity } from '../../src/modules/dispatch/dispatch.service';
import { expectStockBooksAgree } from '../stock-helpers';

/**
 * SO/2026/0045 (1 Dec 2026): one order line held the same lot in two pieces (4 when the order was made,
 * 2 more when another order was cancelled). "Create pick list" made a pick line per piece and hit the
 * unique key (pick list, order line, lot, location), so the whole pick failed.
 */
describe('pick list: an order line holding one lot in several pieces', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  it('groups holds by order line, lot and location', () => {
    const rows = groupHoldsByPickIdentity([
      { id: 'a', salesOrderLineId: 'L1', lotId: 'T1', locationId: 'G', quantity: 4 },
      { id: 'b', salesOrderLineId: 'L1', lotId: 'T1', locationId: 'G', quantity: 2 },
      { id: 'c', salesOrderLineId: 'L1', lotId: 'T2', locationId: 'G', quantity: 1 },
      { id: 'd', salesOrderLineId: 'L2', lotId: 'T1', locationId: 'G', quantity: 3 },
    ]);
    expect(rows.map((row) => [row.id, row.quantity, row.holdIds])).toEqual([['a', 6, ['a', 'b']], ['c', 1, ['c']], ['d', 3, ['d']]]);
  });

  it('a line filled in two steps from the same lot gets one pick line, and ships whole', async () => {
    const w = await h.world(admin, { stock: 6 });
    const other = await w.directOrder({ qty: 2 });
    const order = await w.directOrder({ qty: 6 }); // 4 held, 2 waiting
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelSalesOrder(id: $id, reason: $reason) }`, { id: other.id, reason: 'Customer changed mind' });

    const line = (await h.prisma.salesOrderLine.findFirst({ where: { salesOrderId: order.id } }))!;
    const holds = await h.prisma.lotReservation.findMany({ where: { salesOrderLineId: line.id, status: 'reserved', quantity: { gt: 0 } } });
    expect(holds.length).toBe(2); // the case from production: same lot, same godown, two pieces
    expect(new Set(holds.map((row) => `${row.lotId}:${row.locationId}`)).size).toBe(1);

    const pick = await w.pick(order.id);
    expect(pick.lines.map((row: any) => Number(row.requestedQuantity))).toEqual([6]);
    const challan = await w.challan(order.id, pick.id);
    await w.dispatch(challan.id);
    const after = (await h.prisma.salesOrderLine.findUnique({ where: { id: line.id } }))!;
    expect(after.dispatchedQuantity).toBe(6);
    expect(await h.prisma.lotReservation.count({ where: { salesOrderLineId: line.id, status: 'reserved' } })).toBe(0);
    await expectStockBooksAgree(h, w.product.id);
  });

  it('a second pick after a part pick takes only what is left of both pieces', async () => {
    const w = await h.world(admin, { stock: 6 });
    const other = await w.directOrder({ qty: 2 });
    const order = await w.directOrder({ qty: 6 });
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelSalesOrder(id: $id, reason: $reason) }`, { id: other.id, reason: 'Customer changed mind' });
    const line = (await h.prisma.salesOrderLine.findFirst({ where: { salesOrderId: order.id } }))!;
    const lot = (await h.prisma.lotReservation.findFirst({ where: { salesOrderLineId: line.id, status: 'reserved' } }))!;
    const create = (lines?: any[]) => admin.gql(`mutation($input: CreatePickListInput!) { createPickList(input: $input) }`, {
      input: { salesOrderId: order.id, locationId: w.location.id, ...(lines ? { lines: JSON.stringify(lines) } : {}) },
    });
    const first = (await create([{ salesOrderLineId: line.id, lotId: lot.lotId, locationId: w.location.id, quantity: 5 }])).createPickList;
    expect(first.lines.map((row: any) => Number(row.requestedQuantity))).toEqual([5]);
    await expect(create([{ salesOrderLineId: line.id, lotId: lot.lotId, locationId: w.location.id, quantity: 2 }])).rejects.toThrow(/only 1 unpicked/);
  });
});
