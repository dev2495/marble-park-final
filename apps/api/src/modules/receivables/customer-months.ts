import { BadRequestException } from '@nestjs/common';
import { loadSentDue } from './sent-due';
import { listReturnedBeforeInvoice } from './order-money';
import { creditOrdersWithoutMoney } from './credit-tracking';

// The month, customer by customer: what they owed at the start, what they ordered, what they
// paid, what came back, and what they owe at the end. Built from orders, receipts, refunds,
// credit notes and returns, so it works whether or not invoices are made here.
//
// closing = opening + ordered - received - returned, always. For the current month the closing
// of a customer equals the sum of their open order balances less any extra or unused money.
// "Ordered" uses each order's value as it stands today, so an order changed or cancelled later
// also changes the month it was made in. Credit orders that carry no money (credit-tracking.ts) are not in it.

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const IST = 330 * 60000;

/** 'YYYY-MM' in India time; this month when empty. Refuses a month that has not started. */
export function monthRange(month?: string | null, now = new Date()) {
  const india = new Date(now.getTime() + IST);
  const current = `${india.getUTCFullYear()}-${String(india.getUTCMonth() + 1).padStart(2, '0')}`;
  const text = String(month || '').trim() || current;
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text);
  if (!match || Number(match[1]) < 2000) throw new BadRequestException('Choose a month.');
  if (text > current) throw new BadRequestException('That month has not started yet.');
  const year = Number(match[1]); const index = Number(match[2]) - 1;
  return { month: text, isCurrent: text === current, from: new Date(Date.UTC(year, index, 1) - IST), to: new Date(Date.UTC(year, index + 1, 1) - IST) };
}

type Sums = { opening: number; ordered: number; orders: number; received: number; refunded: number; returned: number };

export async function customerMonths(db: any, args: { month?: string | null; search?: string | null; skip?: number | null; take?: number | null }, now = new Date()) {
  const range = monthRange(args.month, now);
  const before = { lt: range.from };
  const within = { gte: range.from, lt: range.to };
  const onlyTag = await creditOrdersWithoutMoney(db, { status: { not: 'cancelled' } });
  const live = { status: { not: 'cancelled' } };
  const refundTypes = { in: ['AdvanceRefund', 'CreditNoteRefund'] };
  const by = ['customerId'];
  const orders = (createdAt: any) => db.salesOrder.groupBy({ by, where: { ...live, createdAt }, _sum: { totalAmount: true }, _count: { _all: true } });
  const receipts = (receivedAt: any) => db.customerPayment.groupBy({ by, where: { status: 'posted', receivedAt }, _sum: { amount: true } });
  const refunds = (effectiveAt: any) => db.customerLedgerEntry.groupBy({ by, where: { sourceType: refundTypes, effectiveAt }, _sum: { debit: true } });
  const credits = (issuedAt: any) => db.creditNote.groupBy({ by, where: { status: 'issued', customerId: { not: null }, issuedAt }, _sum: { amount: true } });
  const [ordersBefore, ordersIn, receiptsBefore, receiptsIn, refundsBefore, refundsIn, creditsBefore, creditsIn, returns]: any[] = await Promise.all([
    orders(before), orders(within), receipts(before), receipts(within), refunds(before), refunds(within), credits(before), credits(within),
    listReturnedBeforeInvoice(db, onlyTag),
  ]);
  const rows = new Map<string, Sums>();
  const at = (id: string) => { if (!rows.has(id)) rows.set(id, { opening: 0, ordered: 0, orders: 0, received: 0, refunded: 0, returned: 0 }); return rows.get(id)!; };
  for (const row of ordersBefore) at(row.customerId).opening += paise(row._sum.totalAmount);
  for (const row of receiptsBefore) at(row.customerId).opening -= paise(row._sum.amount);
  for (const row of refundsBefore) at(row.customerId).opening += paise(row._sum.debit);
  for (const row of creditsBefore) at(row.customerId).opening -= paise(row._sum.amount);
  for (const row of ordersIn) { const sum = at(row.customerId); sum.ordered += paise(row._sum.totalAmount); sum.orders += row._count._all; }
  // Credit orders that carry no money come out again, each from the month it was made in.
  for (const row of onlyTag.values()) {
    if (row.createdAt < range.from) at(row.customerId).opening -= paise(row.total);
    else if (row.createdAt < range.to) { const sum = at(row.customerId); sum.ordered -= paise(row.total); sum.orders -= 1; }
  }
  for (const row of receiptsIn) at(row.customerId).received += paise(row._sum.amount);
  for (const row of refundsIn) at(row.customerId).refunded += paise(row._sum.debit);
  for (const row of creditsIn) at(row.customerId).returned += paise(row._sum.amount);
  for (const row of returns as Array<{ customerId: string; at: Date; value: number }>) {
    if (row.at < range.from) at(row.customerId).opening -= row.value;
    else if (row.at < range.to) at(row.customerId).returned += row.value;
  }

  const sentDue = range.isCurrent ? await loadSentDue(db) : null;
  const ids = [...rows].filter(([, sum]) => sum.opening || sum.ordered || sum.received || sum.refunded || sum.returned).map(([id]) => id);
  const customers: any[] = ids.length ? await db.customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, mobile: true, city: true } }) : [];
  const search = String(args.search || '').trim().toLowerCase();
  const digits = search.replace(/[\s+()-]/g, '');
  const matches = (customer: any) => !search || [customer.name, customer.mobile, customer.city].join(' ').toLowerCase().includes(search)
    || (/^\d{4,}$/.test(digits) && String(customer.mobile || '').replace(/\D/g, '').includes(digits));
  const all = customers.filter(matches).map((customer) => {
    const sum = rows.get(customer.id)!;
    const received = sum.received - sum.refunded;
    return { customer, ...sum, received, closing: sum.opening + sum.ordered - received - sum.returned, sentDue: sentDue ? paise(sentDue.byCustomer.get(customer.id)?.due) : null };
  }).sort((a, b) => b.closing - a.closing || String(a.customer.name).localeCompare(String(b.customer.name)) || a.customer.id.localeCompare(b.customer.id));
  const total = (pick: (row: (typeof all)[number]) => number) => all.reduce((sum, row) => sum + pick(row), 0) / 100;
  const take = Math.min(Math.max(Math.trunc(Number(args.take || 50)), 1), 5000);
  const skip = Math.max(Math.trunc(Number(args.skip || 0)), 0);
  return {
    creditLeftOut: onlyTag.size > 0,
    month: range.month, isCurrent: range.isCurrent, from: range.from.toISOString(), to: range.to.toISOString(), total: all.length,
    totals: {
      opening: total((row) => row.opening), ordered: total((row) => row.ordered), orders: all.reduce((sum, row) => sum + row.orders, 0),
      received: total((row) => row.received), refunded: total((row) => row.refunded), returned: total((row) => row.returned), closing: total((row) => row.closing),
      // Customers who owe and customers whose money is held are different things, so both are shown.
      owed: total((row) => Math.max(0, row.closing)), held: total((row) => Math.max(0, -row.closing)), sentDue: sentDue ? total((row) => row.sentDue || 0) : null,
    },
    rows: all.slice(skip, skip + take).map((row) => ({
      customerId: row.customer.id, customer: row.customer, orders: row.orders,
      opening: row.opening / 100, ordered: row.ordered / 100, received: row.received / 100, refunded: row.refunded / 100, returned: row.returned / 100, closing: row.closing / 100,
      sentDue: row.sentDue == null ? null : row.sentDue / 100,
    })),
  };
}
