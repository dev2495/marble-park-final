import { remarkOf } from '@marble-park/pricing-contract/line-remark';

/** The remarks written on the quote, by order line id. Lines without one are left out. */
export async function remarksByOrderLine(db: any, salesOrderLineIds: Array<string | null | undefined>): Promise<Map<string, string>> {
  const ids = Array.from(new Set(salesOrderLineIds.filter(Boolean))) as string[];
  if (!ids.length) return new Map();
  const rows: any[] = await db.salesOrderLine.findMany({ where: { id: { in: ids } }, select: { id: true, metadata: true } });
  return new Map(rows.map((row): [string, string] => [row.id, remarkOf(row)]).filter(([, remark]) => remark));
}

/** The same lines, each with its `remark` when it has one. */
export async function withRemarks<T extends { salesOrderLineId?: string | null }>(db: any, lines: T[]): Promise<Array<T & { remark?: string }>> {
  const remarks = await remarksByOrderLine(db, lines.map((line) => line?.salesOrderLineId));
  return remarks.size ? lines.map((line) => (line?.salesOrderLineId && remarks.has(line.salesOrderLineId) ? { ...line, remark: remarks.get(line.salesOrderLineId) } : line)) : lines;
}
