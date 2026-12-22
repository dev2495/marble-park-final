import { BadRequestException } from '@nestjs/common';

// What a customer already owes or has committed on credit, against their limit.
export async function customerCreditPositionTx(tx: any, customerId: string) {
  const profile = await tx.customerCreditProfile.findUnique({ where: { customerId } });
  const creditLimit = Number(profile?.creditLimit || 0);
  const [ledger, creditOrders] = await Promise.all([
    tx.customerLedgerEntry.aggregate({
      where: { customerId },
      _sum: { debit: true, credit: true },
    }),
    tx.salesOrder.findMany({
      where: { customerId, paymentMode: 'credit', status: { not: 'cancelled' } },
      select: { id: true, totalAmount: true },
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
  const unbilledCommitment = creditOrders.reduce(
    (sum: number, order: any) => sum + Math.max(0, Number(order.totalAmount || 0) - Number(billedByOrder.get(order.id) || 0)),
    0,
  );
  const ledgerExposure = Number(ledger._sum.debit || 0) - Number(ledger._sum.credit || 0);
  const exposure = Math.max(0, ledgerExposure + unbilledCommitment);
  return {
    creditHold: Boolean(profile?.creditHold),
    holdReason: profile?.holdReason || '',
    creditLimit,
    exposure: Number(exposure.toFixed(2)),
    available: creditLimit > 0 ? Number(Math.max(0, creditLimit - exposure).toFixed(2)) : null,
  };
}

export async function assertCustomerCreditAvailableTx(tx: any, customerId: string, additionalAmount: number) {
  const position = await customerCreditPositionTx(tx, customerId);
  if (position.creditHold) {
    throw new BadRequestException(position.holdReason || 'This customer is on credit hold. Release the hold before selling more to them on credit.');
  }
  if (position.creditLimit <= 0) return;
  if (position.exposure + additionalAmount > position.creditLimit + 0.01) {
    throw new BadRequestException(`Credit limit exceeded. Current committed exposure is ₹${position.exposure.toFixed(2)} against a limit of ₹${position.creditLimit.toFixed(2)}.`);
  }
}
