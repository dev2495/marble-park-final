'use client';

import { useEffect, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useBusyAction } from '@/hooks/use-busy-action';
import { describeApolloError } from '@/lib/apollo-errors';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { exactRupees } from '@/lib/payment-reminder';
import { money } from './order-format';

const CANCEL_ORDER = gql`mutation CancelSalesOrder($id: ID!, $reason: String!, $cancelPurchaseOrderIds: [ID!]) { cancelSalesOrder(id: $id, reason: $reason, cancelPurchaseOrderIds: $cancelPurchaseOrderIds) }`;
const OPEN_POS = gql`query SalesOrderOpenPurchaseOrders($id: ID!) { salesOrderOpenPurchaseOrders(id: $id) }`;
// Money entered for the order that the office has not confirmed yet.
const WAITING_MONEY = gql`query CancelDialogMoney($id: ID!) { orderMoney(salesOrderId: $id) }`;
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
  const { data: moneyData } = useQuery(WAITING_MONEY, { variables: { id: order?.id }, skip: !order, fetchPolicy: 'network-only' });
  const cashWaiting = (order && moneyData?.orderMoney?.salesOrderId === order.id ? moneyData.orderMoney.cashWaiting || [] : []).reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0);
  const charges = order && moneyData?.orderMoney?.salesOrderId === order.id ? Number(moneyData.orderMoney.chargesTotal || 0) : 0;
  const mayCancelPo = ['admin', 'owner'].includes(meData?.me?.role);
  const openPos: any[] = order && !poLoading ? poData?.salesOrderOpenPurchaseOrders || [] : [];
  const undecided = openPos.some((po) => !choices[po.id]);

  const confirm = () => busy.run('cancel-order', async () => {
    if (!order) return;
    setError('');
    try {
      const result = (await cancelOrder({ variables: { id: order.id, reason, cancelPurchaseOrderIds: openPos.filter((po) => choices[po.id] === 'cancel').map((po) => po.id) } })).data?.cancelSalesOrder;
      const advance = Number(result?.advance?.amount || 0);
      const kept = (result?.purchaseOrdersKept || []).map((po: any) => po.poNumber).join(', ');
      const dropped = (result?.purchaseOrdersCancelled || []).map((po: any) => `${po.poNumber} (${po.vendorName})`).join(', ');
      const notice = `${order.orderNumber} cancelled. Held stock is free again${result?.pickListIds?.length ? ', its pick list is cancelled' : ''}${result?.challanIds?.length ? ' and slips that have not left are cancelled' : ''}.${kept ? ` Goods on ${kept} are still coming and go to this customer's next order for them, or to stock.` : ''}${dropped ? ` Cancelled on ${dropped}: tell the supplier.` : ''}${advance > 0 ? ` Advance of ${money(advance)} is still held for this customer. Choose to refund it or move it to their account.` : ''}`;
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
      description="Held stock goes back on the shelf, waiting quantities and purchase needs not yet ordered are closed, and the pick list and slips that have not left are cancelled. Money already received stays on the customer's account. Goods that left the warehouse must be returned first."
      confirmLabel="Cancel order"
      cancelLabel="Keep order"
      tone="danger"
      busy={busy.isBusy('cancel-order')}
      confirmDisabled={!reason || poLoading || Boolean(poError) || undecided}
      onConfirm={confirm}
    >
      <p className="mb-3 rounded-lg bg-[var(--bg-soft)] px-3 py-2 text-xs font-semibold text-[var(--ink-3)]">Only the quantity changed? Keep this order. Open it, press Change on the line and choose Increase or Reduce.</p>
      {cashWaiting > 0 ? <p role="status" className="mb-3 rounded-lg bg-[var(--warning-bg)] px-3 py-2 text-sm font-medium text-[var(--warning-fg)]">{exactRupees(cashWaiting)} entered for this order is still waiting for the office. Cancelling does not settle it: the office still has to confirm it, which keeps it on the customer&apos;s account, or say it was not received.</p> : null}
      {charges > 0 ? <p className="mb-3 rounded-lg bg-[var(--bg-soft)] px-3 py-2 text-sm text-[var(--ink-2)]">{exactRupees(charges)} for freight or loading is on this order and goes with it. If another order should carry it, add it there on the Money tab.</p> : null}
      <ReasonPicker key={order?.id} use="order_cancel" label="Why is the order cancelled?" onChange={setReason} />
      {poLoading ? <p className="mt-3 text-sm text-[var(--ink-4)]">Checking purchase orders…</p> : null}
      {poError ? <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">Could not check this order&apos;s purchase orders. <button type="button" className="underline" onClick={() => void refetchPos()}>Try again</button></p> : null}
      {openPos.length ? <div className="mt-3 max-h-72 stack-2 overflow-y-auto">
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
