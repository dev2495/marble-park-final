'use client';

import { useEffect, useState } from 'react';
import { gql, useMutation, useQuery } from '@apollo/client';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useBusyAction } from '@/hooks/use-busy-action';
import { describeApolloError } from '@/lib/apollo-errors';
import { money } from './order-format';

const CANCEL_ORDER = gql`mutation CancelSalesOrder($id: ID!, $reason: String!, $cancelPurchaseOrderIds: [ID!]) { cancelSalesOrder(id: $id, reason: $reason, cancelPurchaseOrderIds: $cancelPurchaseOrderIds) }`;
const OPEN_POS = gql`query SalesOrderOpenPurchaseOrders($id: ID!) { salesOrderOpenPurchaseOrders(id: $id) }`;
const ME = gql`query CancelDialogMe { me { id role } }`;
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
  // What happens to each open purchase order of this order: the person cancelling must say.
  const [choices, setChoices] = useState<Record<string, 'keep' | 'cancel'>>({});
  useEffect(() => { setReason(''); setError(''); setChoices({}); }, [order?.id]);
  const { data: poData, loading: poLoading, error: poError, refetch: refetchPos } = useQuery(OPEN_POS, { variables: { id: order?.id }, skip: !order, fetchPolicy: 'network-only' });
  const { data: meData } = useQuery(ME, { skip: !order });
  const mayCancelPo = ['admin', 'owner'].includes(meData?.me?.role);
  const openPos: any[] = order && !poLoading ? poData?.salesOrderOpenPurchaseOrders || [] : [];
  const undecided = openPos.some((po) => !choices[po.id]);

  const confirm = () => busy.run('cancel-order', async () => {
    if (!order) return;
    setError('');
    try {
      const result = (await cancelOrder({ variables: { id: order.id, reason: reason.trim(), cancelPurchaseOrderIds: openPos.filter((po) => choices[po.id] === 'cancel').map((po) => po.id) } })).data?.cancelSalesOrder;
      const advance = Number(result?.advance?.amount || 0);
      const kept = (result?.purchaseOrdersKept || []).map((po: any) => po.poNumber).join(', ');
      const dropped = (result?.purchaseOrdersCancelled || []).map((po: any) => `${po.poNumber} (${po.vendorName})`).join(', ');
      const notice = `${order.orderNumber} cancelled. Held stock is free again${result?.pickListIds?.length ? ', its pick list is cancelled' : ''}${result?.challanIds?.length ? ' and pending challans are cancelled' : ''}.${kept ? ` Goods on ${kept} are still coming and go to this customer's next order for them, or to stock.` : ''}${dropped ? ` Cancelled on ${dropped}: tell the supplier.` : ''}${advance > 0 ? ` Advance of ${money(advance)} is still held for this customer. Choose to refund it or move it to their account.` : ''}`;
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
      confirmDisabled={!reason.trim() || poLoading || Boolean(poError) || undecided}
      onConfirm={confirm}
    >
      <p className="mb-3 rounded-lg bg-[var(--bg-soft)] px-3 py-2 text-xs font-semibold text-[var(--ink-3)]">Only the quantity changed? Keep this order. Open it, press Change on the line and choose Increase or Reduce.</p>
      <label className="block text-sm font-semibold text-[var(--ink-2)]" htmlFor="cancel-order-reason">Why is the order cancelled? (required)</label>
      <textarea id="cancel-order-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} placeholder="For example: customer changed their mind, ordered by mistake" className="mt-1.5 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm" />
      {poLoading ? <p className="mt-3 text-sm text-[var(--ink-4)]">Checking purchase orders…</p> : null}
      {poError ? <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">Could not check this order&apos;s purchase orders. <button type="button" className="underline" onClick={() => void refetchPos()}>Try again</button></p> : null}
      {openPos.length ? <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
        <p className="text-sm font-semibold text-[var(--ink-2)]">{openPos.length === 1 ? 'A purchase order is' : `${openPos.length} purchase orders are`} still open for this order. What should happen? (required)</p>
        {openPos.map((po) => <fieldset key={po.id} className="rounded-lg border border-[var(--line)] p-3">
          <legend className="px-1 text-sm font-bold text-[var(--ink)]">{po.poNumber} · {po.vendorName}</legend>
          <p className="break-words text-xs text-[var(--ink-4)]">{po.lines.map((line: any) => `${line.quantity} ${String(line.unit || '').toLowerCase()} ${line.sku}`).join(', ')}</p>
          <label className="mt-2 flex items-start gap-2 text-sm"><input type="radio" className="mt-1" name={`po-${po.id}`} checked={choices[po.id] === 'keep'} onChange={() => setChoices((now) => ({ ...now, [po.id]: 'keep' }))} /><span>Keep it. The goods go to this customer&apos;s replacement order, or to stock.</span></label>
          <label className={`mt-1 flex items-start gap-2 text-sm ${mayCancelPo ? '' : 'opacity-60'}`}><input type="radio" className="mt-1" name={`po-${po.id}`} disabled={!mayCancelPo} checked={choices[po.id] === 'cancel'} onChange={() => setChoices((now) => ({ ...now, [po.id]: 'cancel' }))} /><span>{po.otherLines ? `Take these items off the PO. Its other ${po.otherLines === 1 ? 'item stays' : `${po.otherLines} items stay`}.` : 'Cancel the PO.'}{mayCancelPo ? ' I will tell the supplier.' : ' Only an owner or admin can do this.'}</span></label>
        </fieldset>)}
      </div> : null}
      {error ? <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{error}</p> : null}
    </ConfirmDialog>
  );
}
