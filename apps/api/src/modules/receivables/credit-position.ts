import { BadRequestException } from '@nestjs/common';
import { creditMoneyTracked } from './credit-tracking';
import { loadReturnedBeforeInvoice } from './order-money';

// What a customer already owes or has committed on credit, against their limit.
export async function customerCreditPositionTx(tx: any, customerId: string) {
  const profile = await tx.customerCreditProfile.findUnique({ where: { customerId } });
  // Without payments on credit orders nobody can tell what is still owed, so a limit would only ever fill up. The hold still works.
  if (!(await creditMoneyTracked(tx))) return { tracked: false, creditHold: Boolean(profile?.creditHold), holdReason: profile?.holdReason || '', creditLimit: 0, exposure: 0, balance: 0, available: null };
  const creditLimit = Number(profile?.creditLimit || 0);
  const [ledger, creditOrders] = await Promise.all([
    tx.customerLedgerEntry.aggregate({
      where: { customerId },
      _sum: { debit: true, credit: true },
    }),
    tx.salesOrder.findMany({
      where: { customerId, paymentMode: 'credit', status: { not: 'cancelled' } },
      select: { id: true, totalAmount: true, chargesTotal: true },
    }),
  ]);
  const orderIds = creditOrders.map((order: any) => order.id);
  const billed = orderIds.length
    ? await tx.salesInvoice.groupBy({
        by: ['salesOrderId'],
        where: { salesOrderId: { in: orderIds }, status: { not: 'void' } },
        _sum: { totalAmount: true },
      })
    : [];
  const billedByOrder = new Map(billed.map((row: any) => [row.salesOrderId, Number(row._sum?.totalAmount || 0)]));
  // Goods that came back before they were billed will never be billed, so they use no credit. Freight stays, as on the order.
  const returnedBefore = await loadReturnedBeforeInvoice(tx, orderIds);
  const unbilledCommitment = creditOrders.reduce((sum: number, order: any) => {
    const total = Number(order.totalAmount || 0);
    const returned = Math.min(Math.max(0, total - Number(order.chargesTotal || 0)), (returnedBefore.get(order.id) || 0) / 100);
    return sum + Math.max(0, total - returned - Number(billedByOrder.get(order.id) || 0));
  }, 0);
  const ledgerExposure = Number(ledger._sum.debit || 0) - Number(ledger._sum.credit || 0);
  const balance = ledgerExposure + unbilledCommitment;
  const exposure = Math.max(0, balance);
  return {
    tracked: true, creditHold: Boolean(profile?.creditHold),
    holdReason: profile?.holdReason || '',
    creditLimit,
    exposure: Number(exposure.toFixed(2)),
    /** The same before it stops at zero: below zero the customer has money with the shop. */
    balance: Number(balance.toFixed(2)),
    available: creditLimit > 0 ? Number(Math.max(0, creditLimit - exposure).toFixed(2)) : null,
  };
}

/** `advanceUsed`: money the shop already holds that this order uses, so only the rest is new credit. */
export async function assertCustomerCreditAvailableTx(tx: any, customerId: string, additionalAmount: number, advanceUsed = 0) {
  const position = await customerCreditPositionTx(tx, customerId);
  if (position.creditHold) {
    throw new BadRequestException(position.holdReason || 'This customer is on credit hold. Release the hold before selling more to them on credit.');
  }
  if (position.creditLimit <= 0) return;
  // The held money is in `balance` as well, so count it once: never less than what this order leaves open.
  if (Math.max(position.balance + additionalAmount, additionalAmount - advanceUsed) > position.creditLimit + 0.01) {
    throw new BadRequestException(`Credit limit exceeded. Current committed exposure is ₹${position.exposure.toFixed(2)} against a limit of ₹${position.creditLimit.toFixed(2)}.`);
  }
}
