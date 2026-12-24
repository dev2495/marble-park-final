import { BadRequestException } from '@nestjs/common';

// Credit orders and money. The shop books an order on credit to send the goods and to have it in the credit
// list; what is owed and paid on it is kept elsewhere. So a credit order carries no money here: nothing to
// pay, no payments, no advance, no invoice, and it is not in the ledger, the month or "money due".
//
// Two cases still count like any other order: the owner turned on "Track payments on credit orders" in
// Settings, or money was ever recorded on that order (a receipt, an invoice or a credit note, also one that
// was cancelled since), so an order that is in the books never drops out of them, and a cancelled receipt or
// invoice can be entered again the right way.

export async function creditMoneyTracked(db: any): Promise<boolean> {
  const row = await db.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { trackCreditMoney: true } });
  return Boolean(row?.trackCreditMoney);
}

/** Orders of `where` that are only a tag and a dispatch job, with their value. */
export async function creditOrdersWithoutMoney(db: any, where: Record<string, any> = {}): Promise<Map<string, { customerId: string; total: number }>> {
  const result = new Map<string, { customerId: string; total: number }>();
  if (await creditMoneyTracked(db)) return result;
  const orders: any[] = await db.salesOrder.findMany({ where: { AND: [where, { paymentMode: { not: 'cash' } }] }, select: { id: true, customerId: true, totalAmount: true } });
  if (!orders.length) return result;
  const ids = orders.map((row) => row.id);
  const on = { salesOrderId: { in: ids } }; const select = { salesOrderId: true }; const distinct = ['salesOrderId'];
  const used = new Set((await Promise.all([
    db.customerPayment.findMany({ where: on, select, distinct }),
    db.salesInvoice.findMany({ where: on, select, distinct }),
    db.creditNote.findMany({ where: on, select, distinct }),
  ])).flat().map((row: any) => row.salesOrderId));
  for (const row of orders) if (!used.has(row.id)) result.set(row.id, { customerId: row.customerId, total: Number(row.totalAmount || 0) });
  return result;
}

/** Refuses money or an invoice on a credit order that carries none. `what` finishes "…, so ___". */
export async function refuseMoneyOnCreditOrder(db: any, salesOrderId: string | null | undefined, what = 'no payment is recorded on it') {
  if (!salesOrderId) return;
  if (!(await creditOrdersWithoutMoney(db, { id: salesOrderId })).size) return;
  const order = await db.salesOrder.findUnique({ where: { id: salesOrderId }, select: { orderNumber: true } });
  throw new BadRequestException({ code: 'CREDIT_ORDER_NO_MONEY', message: `${order?.orderNumber || 'This order'} is a credit order, so ${what}. It is kept for dispatch and the credit list only.` });
}
