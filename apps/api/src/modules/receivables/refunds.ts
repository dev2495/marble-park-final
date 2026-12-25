// Money paid back to customers. A receipt keeps its full amount when money from it is paid back, so any
// "payments received" figure is the receipts less these, each on the day the money went out.

export const REFUND_SOURCE_TYPES = ['AdvanceRefund', 'CreditNoteRefund'];

/** Refunds shaped like receipts with the amount below zero, to add to a list of receipts. */
export async function refundsAsReceipts(db: any, effectiveAt: Record<string, Date>, where: Record<string, any> = {}): Promise<Array<{ amount: number; receivedAt: Date; customerId: string; paymentMode: string; refund: true }>> {
  const rows: any[] = await db.customerLedgerEntry.findMany({
    where: { ...where, sourceType: { in: REFUND_SOURCE_TYPES }, effectiveAt },
    select: { debit: true, effectiveAt: true, customerId: true, metadata: true },
  });
  return rows.map((row) => ({ amount: -Number(row.debit || 0), receivedAt: row.effectiveAt, customerId: row.customerId, paymentMode: String((row.metadata as any)?.paymentMode || 'cash'), refund: true as const }));
}
