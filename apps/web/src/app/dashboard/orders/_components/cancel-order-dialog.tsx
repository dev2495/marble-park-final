'use client';

import { useEffect, useState } from 'react';
import { gql, useMutation } from '@apollo/client';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useBusyAction } from '@/hooks/use-busy-action';
import { describeApolloError } from '@/lib/apollo-errors';
import { money } from './order-format';

const CANCEL_ORDER = gql`mutation CancelSalesOrder($id: ID!, $reason: String!) { cancelSalesOrder(id: $id, reason: $reason) }`;
/** Same roles as Cancel quote on the API. */
export const CANCEL_ROLES = ['admin', 'owner', 'sales_manager'];

/**
 * Cancel an order: the same dialog, words and mutation on the order book and the order page.
 * `onDone` gets the notice to show (and a link when an advance is still held for the customer).
 */
export function CancelOrderDialog({ order, onClose, onDone }: {
  order: { id: string; orderNumber: string; customerId?: string | null } | null;
  onClose: () => void;
  onDone: (result: { notice: string; href: string }) => void | Promise<void>;
}) {
  const [cancelOrder] = useMutation(CANCEL_ORDER);
  const busy = useBusyAction();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { setReason(''); setError(''); }, [order?.id]);

  const confirm = () => busy.run('cancel-order', async () => {
    if (!order) return;
    setError('');
    try {
      const result = (await cancelOrder({ variables: { id: order.id, reason: reason.trim() } })).data?.cancelSalesOrder;
      const advance = Number(result?.advance?.amount || 0);
      const onPo = (result?.demandsOnPurchaseOrder || []).length;
      const notice = `${order.orderNumber} cancelled. Held stock is free again${result?.pickListIds?.length ? ', its pick list is cancelled' : ''}${result?.challanIds?.length ? ' and pending challans are cancelled' : ''}.${onPo ? ` ${onPo} item${onPo === 1 ? ' is' : 's are'} already on a purchase order and will arrive as free stock.` : ''}${advance > 0 ? ` Advance of ${money(advance)} is still held for this customer. Choose to refund it or move it to their account.` : ''}`;
      const href = advance > 0 && order.customerId ? `/dashboard/payments?customerId=${encodeURIComponent(order.customerId)}` : '';
      setReason('');
      await onDone({ notice, href });
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'CancelSalesOrder').message);
    }
  });

  return (
    <ConfirmDialog
      open={Boolean(order)}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={`Cancel ${order?.orderNumber || 'this order'}?`}
      description="Held stock goes back on the shelf, waiting quantities and purchase needs not yet ordered are closed, and the pick list and pending challans are cancelled. Money already received stays on the customer's account. Goods that left the warehouse must be returned first."
      confirmLabel="Cancel order"
      cancelLabel="Keep order"
      tone="danger"
      busy={busy.isBusy('cancel-order')}
      confirmDisabled={!reason.trim()}
      onConfirm={confirm}
    >
      <label className="block text-sm font-semibold text-[var(--ink-2)]" htmlFor="cancel-order-reason">Why is the order cancelled? (required)</label>
      <textarea id="cancel-order-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} placeholder="For example: customer changed their mind, ordered by mistake" className="mt-1.5 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm" />
      {error ? <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{error}</p> : null}
    </ConfirmDialog>
  );
}
