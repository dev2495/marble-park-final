import { indiaCalendarDay } from '../common/india-day';
import type { PrismaService } from '../prisma/prisma.service';
import { BACK_FROM_CUSTOMER, CUTTING_WASTAGE, SENT_TO_CUSTOMER } from '../common/stock-movement';
import { areaText } from '@marble-park/pricing-contract/box-quantity';
import { wastageLimit, wastagePercent } from '../operations/stone-count';

const two = (value: number) => Math.round(value * 100) / 100;
const day = (value: Date) => indiaCalendarDay(value);

/**
 * Stone lost in cutting, by batch, for the counts and stock corrections approved in a period. Used = sent to customers less what
 * came back in the same period. Wastage % = wastage / (used + wastage).
 */
export async function stoneWastageReport(prisma: PrismaService, range: { from: Date; to: Date; label: string }, filters: { locationId?: string; category?: string; search?: string }, canCost: boolean) {
  const entries: any[] = await prisma.inventoryLotLedgerEntry.findMany({
    where: {
      createdAt: { gte: range.from, lte: range.to }, type: { in: [CUTTING_WASTAGE, SENT_TO_CUSTOMER, ...BACK_FROM_CUSTOMER] },
      ...(filters.locationId ? { locationId: filters.locationId } : {}),
      product: { baseUom: 'SQFT100', ...(filters.category ? { category: filters.category } : {}) },
    } as any,
    select: { lotId: true, type: true, onHandDelta: true, unitCost: true, createdAt: true, sourceDocumentNo: true, product: { select: { id: true, sku: true, name: true, category: true } }, lot: { select: { lotNumber: true, supplierBatch: true, unitCost: true } } } as any,
  });
  const limit = await wastageLimit(prisma);
  const lots = new Map<string, any>();
  for (const entry of entries) {
    const row = lots.get(entry.lotId) || { product: entry.product, lot: entry.lot, used: 0, wastage: 0, value: 0, missingCost: false, last: null, counts: new Set<string>() };
    const moved = Number(entry.onHandDelta || 0);
    if (entry.type === CUTTING_WASTAGE) {
      const cost = Number(entry.unitCost || 0) || Number(entry.lot?.unitCost || 0);
      row.wastage -= moved; row.value -= moved * cost; if (!cost) row.missingCost = true;
      if (entry.sourceDocumentNo) row.counts.add(entry.sourceDocumentNo);
      if (!row.last || entry.createdAt > row.last) row.last = entry.createdAt;
    } else row.used -= moved;
    lots.set(entry.lotId, row);
  }
  const all = Array.from(lots.values());
  const rows = all.filter((row) => row.wastage > 0).map((row) => {
    const used = two(Math.max(0, row.used) / 100); const wastage = two(row.wastage / 100); const percent = wastagePercent(used, wastage);
    return {
      id: row.lot.lotNumber, name: row.product.name, sku: row.product.sku, batch: row.lot.lotNumber, block: row.lot.supplierBatch || '', used, wastage, percent: percent / 100,
      status: percent > limit ? 'Over the limit' : 'Within the limit', ...(canCost ? { cost: two(row.value) } : {}), count: Array.from(row.counts).join(', '), last: day(row.last), href: '/dashboard/inventory/stock-count',
    };
  }).sort((a, b) => b.wastage - a.wastage);
  const wastage = two(rows.reduce((sum, row) => sum + row.wastage, 0));
  const used = two(all.reduce((sum, row) => sum + Math.max(0, row.used), 0) / 100);
  const percent = wastagePercent(used, wastage);
  const byItem = Array.from(rows.reduce((map, row) => map.set(row.name, (map.get(row.name) || 0) + row.wastage), new Map<string, number>()).entries()).map(([label, v]) => ({ label, v: two(v) })).sort((a, b) => b.v - a.v).slice(0, 12);
  const uncosted = all.some((row) => row.missingCost);
  return {
    notices: canCost && uncosted ? [{ level: 'partial', text: 'Some of these batches have no buying cost, so the value lost is more than shown.', href: '/dashboard/inventory?stockState=missing_cost', action: 'Enter lot costs' }] : [],
    empty: rows.length ? null : { title: 'No cutting wastage in this period', body: 'When a stone count is short and the reason is cutting wastage, it is listed here after the count is approved. A stock correction for cutting wastage is listed too.', href: '/dashboard/inventory/stock-count', action: 'Open stock count' },
    kpis: [
      { key: 'wastage', label: 'Wasted in cutting', value: wastage, format: 'num', sub: 'sq ft' }, { key: 'used', label: 'Sent to customers', value: used, format: 'num', sub: 'sq ft, less what came back' },
      { key: 'percent', label: 'Wastage', value: percent / 100, format: 'pct1', sub: `limit ${limit}%`, warn: percent > limit },
      ...(canCost ? [{ key: 'cost', label: 'Value lost', value: two(rows.reduce((sum, row) => sum + Number(row.cost || 0), 0)), format: 'inr', sub: 'at buying cost' }] : []),
      { key: 'over', label: 'Batches over the limit', value: rows.filter((row) => row.status === 'Over the limit').length, format: 'num', sub: `of ${rows.length}` },
    ],
    charts: byItem.length ? [{ key: 'items', type: 'hbar', span: 'full', title: 'Wastage by item', sub: 'Sq ft', kind: 'num', rows: byItem.map((row) => ({ ...row, vl: `${areaText(row.v)} sq ft` })) }] : [],
    table: {
      title: 'Stone wastage by batch', exportName: 'stone-wastage', empty: 'No wastage in this period.',
      columns: [{ key: 'name', label: 'Item', sub: 'sku' }, { key: 'batch', label: 'Batch', mono: true }, { key: 'block', label: 'Block' }, { key: 'used', label: 'Used (sq ft)', kind: 'num' }, { key: 'wastage', label: 'Wastage (sq ft)', kind: 'num' }, { key: 'percent', label: 'Wastage %', kind: 'pct', d: 1 }, { key: 'status', label: 'Limit', kind: 'chip' }, ...(canCost ? [{ key: 'cost', label: 'Value at cost', kind: 'inr' }] : []), { key: 'count', label: 'Count or correction' }, { key: 'last', label: 'Last counted', kind: 'date' }],
      rows,
    },
  };
}
