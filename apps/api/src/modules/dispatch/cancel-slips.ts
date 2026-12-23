import { slipCancelledTx } from '../transport/trip-costs';

/**
 * The only place that marks a slip as cancelled. Its part of the trip's freight goes to the slips that still
 * go, and a trip with none left owes nothing until someone says so. Goods, picks and reasons are the caller's.
 * `slip-cancel-paths.spec.ts` fails when another file writes this status itself.
 */
export async function cancelSlipsTx(tx: any, slips: Array<{ id: string; loadId: string | null; remarks?: string | null }>, actorUserId: string, remark = '') {
  const cancelled: any[] = [];
  for (const slip of slips) {
    cancelled.push(await tx.dispatchChallan.update({
      where: { id: slip.id },
      data: { status: 'cancelled', ...(remark ? { remarks: [String(slip.remarks || '').trim(), remark].filter(Boolean).join('\n') } : {}), updatedAt: new Date() },
    }));
  }
  for (const loadId of new Set(slips.map((slip) => slip.loadId).filter(Boolean))) await slipCancelledTx(tx, loadId as string, actorUserId);
  return cancelled;
}
