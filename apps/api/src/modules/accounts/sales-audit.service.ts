import { BadRequestException, Injectable } from '@nestjs/common';
import { indiaDayKey, parseDayKey, startOfIndiaDay } from '../common/india-time';
import { basicPaise, familyOf, fromPaise, liveLine, toPaise } from '../common/order-basics';
import { PrismaService } from '../prisma/prisma.service';
import type { FileData } from './account-file';

const DAY_MS = 86400000;
export type AuditFilters = { month?: string | null; from?: string | null; to?: string | null; ownerId?: string | null };

const dayWords = (key: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${key}T00:00:00Z`));

/** A month ("2026-12"), or days from-to; the current month when nothing is asked. */
export function auditPeriod(filters: AuditFilters) {
  const from = parseDayKey(filters.from); const to = parseDayKey(filters.to);
  if (filters.from && !from) throw new BadRequestException('The from date could not be read');
  if (filters.to && !to) throw new BadRequestException('The to date could not be read');
  if (from || to) {
    const first = from || to!; const last = to || indiaDayKey();
    if (first > last) throw new BadRequestException('The from date is after the to date');
    return { from: startOfIndiaDay(first), to: new Date(startOfIndiaDay(last).getTime() + DAY_MS), label: `${dayWords(first)} to ${dayWords(last)}`, key: `${first}-to-${last}` };
  }
  const month = String(filters.month || indiaDayKey().slice(0, 7));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BadRequestException('Choose a month');
  const [year, number] = month.split('-').map(Number);
  const next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
  return {
    from: startOfIndiaDay(`${month}-01`), to: startOfIndiaDay(`${next}-01`), key: month,
    label: new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${month}-01T00:00:00Z`)),
  };
}

/**
 * Monthly sales audit per salesperson (client requirement 29 Dec 2026). Basic amounts: before GST, without
 * freight or loading. An order counts in the month it was made, whole, counter sales too; a cancelled order
 * does not count. Goods that came back come off in the month they came back.
 */
@Injectable()
export class SalesAuditService {
  constructor(private readonly prisma: PrismaService) {}

  private get db() { return this.prisma as any; }

  async report(filters: AuditFilters) {
    const period = auditPeriod(filters);
    const range = { gte: period.from, lt: period.to };
    const orders: any[] = await this.db.salesOrder.findMany({
      where: { createdAt: range, status: { not: 'cancelled' }, ...(filters.ownerId ? { ownerId: filters.ownerId } : {}) },
      select: {
        id: true, orderNumber: true, quoteId: true, createdAt: true, status: true, channel: true, ownerId: true, totalAmount: true, chargesTotal: true, customer: { select: { name: true } },
        lineItems: { select: { category: true, unit: true, isTileSpecial: true, status: true, orderedQuantity: true, taxableValue: true, taxAmount: true, taxRate: true, grossLineTotal: true, lineTotal: true } },
      }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const cameBack: any[] = await this.db.returnOrder.findMany({ where: { status: 'received', OR: [{ receivedAt: range }, { receivedAt: null, createdAt: range }] }, select: { id: true, returnNumber: true, receivedAt: true, createdAt: true } });
    const returnLines: any[] = cameBack.length ? await this.db.returnLine.findMany({
      where: { returnOrderId: { in: cameBack.map((row) => row.id) }, status: 'received', salesOrderLineId: { not: null } },
      select: { returnOrderId: true, taxableValue: true, taxAmount: true, grossLineTotal: true, salesOrderLine: { select: { order: { select: { id: true, orderNumber: true, quoteId: true, status: true, ownerId: true, customer: { select: { name: true } } } } } } },
    }) : [];
    const returnById = new Map(cameBack.map((row) => [row.id, row]));

    const details: any[] = orders.map((order) => {
      const lines = order.lineItems.filter(liveLine);
      const sums = { tiles: 0, sanitary: 0, other: 0 };
      for (const line of lines) sums[familyOf(line)] += basicPaise(line);
      const basic = sums.tiles + sums.sanitary + sums.other;
      const gross = toPaise(order.totalAmount); const charges = toPaise(order.chargesTotal);
      return { kind: 'order', id: order.id, orderId: order.id, number: order.orderNumber, quoteId: order.quoteId, date: order.createdAt, customerName: order.customer?.name || 'Customer', ownerId: order.ownerId, status: order.channel === 'counter' && order.status === 'open' ? 'counter' : order.status, channel: order.channel, gross, charges, gst: gross - charges - basic, basic, ...sums, returned: 0 };
    });
    // One row per return and order.
    const returns = new Map<string, any>();
    for (const line of returnLines) {
      const order = line.salesOrderLine?.order;
      if (!order || order.status === 'cancelled' || (filters.ownerId && order.ownerId !== filters.ownerId)) continue;
      const head: any = returnById.get(line.returnOrderId);
      const key = `${line.returnOrderId}:${order.id}`;
      const row = returns.get(key) || { kind: 'return', id: key, orderId: order.id, number: head.returnNumber, orderNumber: order.orderNumber, quoteId: order.quoteId, date: head.receivedAt || head.createdAt, customerName: order.customer?.name || 'Customer', ownerId: order.ownerId, status: 'returned', gross: 0, charges: 0, gst: 0, basic: 0, tiles: 0, sanitary: 0, other: 0, returned: 0 };
      const basic = toPaise(line.taxableValue); const gross = toPaise(line.grossLineTotal) || basic + toPaise(line.taxAmount);
      row.gross -= gross; row.gst -= gross - basic; row.basic -= basic; row.returned += basic;
      returns.set(key, row);
    }
    details.push(...returns.values());
    details.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const quoteIds = Array.from(new Set(details.map((row) => row.quoteId).filter(Boolean)));
    const [quotes, people] = await Promise.all([
      quoteIds.length ? this.db.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, quoteNumber: true } }) : [],
      this.db.user.findMany({ where: { OR: [{ id: { in: Array.from(new Set(details.map((row) => row.ownerId))) } }, { active: true, role: { in: ['sales', 'sales_manager'] } }] }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    const quoteNumber = new Map((quotes as any[]).map((row) => [row.id, row.quoteNumber]));
    const nameOf = new Map((people as any[]).map((row) => [row.id, row.name]));

    const bySeller = new Map<string, any>();
    const total = { orders: 0, tiles: 0, sanitary: 0, other: 0, returned: 0, basic: 0 };
    for (const row of details) {
      const sums = bySeller.get(row.ownerId) || { ownerId: row.ownerId, ownerName: nameOf.get(row.ownerId) || 'Salesperson', orders: 0, tiles: 0, sanitary: 0, other: 0, returned: 0, basic: 0 };
      for (const target of [sums, total]) {
        target.orders += row.kind === 'order' ? 1 : 0;
        for (const key of ['tiles', 'sanitary', 'other', 'returned', 'basic'] as const) target[key] += row[key];
      }
      bySeller.set(row.ownerId, sums);
    }
    const money = (row: any) => ({ ...row, ...Object.fromEntries(['gross', 'charges', 'gst', 'basic', 'tiles', 'sanitary', 'other', 'returned'].filter((key) => key in row).map((key) => [key, fromPaise(row[key])])) });
    return {
      periodLabel: period.label, periodKey: period.key,
      rows: Array.from(bySeller.values()).sort((a, b) => b.basic - a.basic || a.ownerName.localeCompare(b.ownerName)).map(money),
      totals: money(total),
      details: details.map((row) => money({ ...row, quoteNumber: quoteNumber.get(row.quoteId) || null, ownerName: nameOf.get(row.ownerId) || 'Salesperson' })),
      people: (people as any[]).map((row) => ({ id: row.id, name: row.name })),
    };
  }

  async file(filters: AuditFilters): Promise<FileData> {
    const report = await this.report(filters);
    const person = filters.ownerId ? report.people.find((row) => row.id === filters.ownerId)?.name || 'Salesperson' : 'All';
    const STATUS: Record<string, string> = { open: 'Confirmed', counter: 'Counter sale', dispatched: 'On the way', delivered: 'Delivered', closed: 'Closed', returned: 'Goods returned' };
    return {
      title: 'Monthly sales audit', fileName: `marble-park-sales-audit-${report.periodKey}`,
      notes: [['Period', report.periodLabel], ['Salesperson', person], ['Amounts', 'Basic, before GST, without freight and loading. Cancelled orders are left out; goods returned come off in the month they came back.'], ['Made on', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]],
      tables: [
        { title: 'Summary', columns: [{ key: 'ownerName', label: 'Salesperson' }, { key: 'orders', label: 'Confirmed orders', kind: 'num' }, { key: 'tiles', label: 'Tiles basic', kind: 'inr' }, { key: 'sanitary', label: 'CP & sanitary basic', kind: 'inr' }, { key: 'other', label: 'Other goods basic', kind: 'inr' }, { key: 'returned', label: 'Less returns', kind: 'inr' }, { key: 'basic', label: 'Total basic sales', kind: 'inr' }], rows: report.rows, totals: report.totals },
        {
          title: 'Orders', columns: [{ key: 'ownerName', label: 'Salesperson', width: 18 }, { key: 'number', label: 'Order / return', width: 18 }, { key: 'source', label: 'Quote / order', width: 18 }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'customerName', label: 'Customer' }, { key: 'gross', label: 'Gross total', kind: 'inr' }, { key: 'gst', label: 'GST left out', kind: 'inr' }, { key: 'charges', label: 'Freight left out', kind: 'inr' }, { key: 'basic', label: 'Basic amount', kind: 'inr' }, { key: 'state', label: 'Status', width: 16 }],
          rows: report.details.map((row: any) => ({ ...row, source: row.kind === 'return' ? row.orderNumber : row.quoteNumber || 'Direct', state: STATUS[row.status] || row.status })),
          totals: Object.fromEntries(['gross', 'gst', 'charges', 'basic'].map((key) => [key, fromPaise(report.details.reduce((sum: number, row: any) => sum + toPaise(row[key]), 0))])),
        },
      ],
    };
  }
}
