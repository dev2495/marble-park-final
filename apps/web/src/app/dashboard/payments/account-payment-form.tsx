'use client';

import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { PaymentFields, emptyPayment, paymentButton, paymentInput, paymentIssue, paymentOutcome, paymentWaits, usePaymentRules, type PaymentDraft } from '@/components/cash-orders/payment-fields';
import { describeApolloError } from '@/lib/apollo-errors';
import { exactRupees, requestKey } from '@/lib/payment-reminder';

const RECORD_PAYMENT = gql`mutation RecordCustomerPayment($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`;
const SELECT = 'h-11 w-full rounded-lg border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]';

/** A payment from the customer's account: for one order, one invoice, or kept as an advance. */
export function AccountPaymentForm({ customer, account, onClose, onDone }: { customer: any; account: any; onClose: () => void; onDone: (message: string) => void | Promise<unknown> }) {
  const [draft, setDraft] = useState<PaymentDraft>({ ...emptyPayment(), mode: 'upi' });
  const [orderId, setOrderId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [notes, setNotes] = useState('');
  const [autoAllocate, setAutoAllocate] = useState(true);
  const [error, setError] = useState('');
  // One key for this opened form, so a double press saves one payment.
  const [key] = useState(() => requestKey(`account-pay:${customer.id}`));
  const [record, state] = useMutation(RECORD_PAYMENT);
  const rules = usePaymentRules();
  const invoices: any[] = (account?.invoices || []).filter((row: any) => Number(row.openAmount) > 0);
  const balanceOf = new Map<string, number>((account?.ordersWithBalance || []).map((row: any) => [row.id, Number(row.balance)]));
  // A credit order is offered only when it has something to pay here (Settings).
  const orders: any[] = (account?.salesOrders || []).filter((row: any) => row.paymentMode === 'cash' || balanceOf.has(row.id));
  const waits = paymentWaits(rules, draft.mode);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const issue = paymentIssue(draft);
    setError(issue);
    if (issue) return;
    try {
      const saved = (await record({ variables: { input: { customerId: customer.id, salesOrderId: orderId || null, salesInvoiceId: invoiceId || null, ...paymentInput(draft), notes: notes.trim(), autoAllocate, idempotencyKey: key } } })).data?.recordCustomerPayment;
      await onDone(saved?.request ? `${exactRupees(saved.request.amount)} was sent to the office to confirm. It is not counted yet.` : `Receipt ${saved?.receiptNumber} saved for ${exactRupees(saved?.amount)}.`);
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'RecordCustomerPayment').message);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-lg">
        <form onSubmit={submit} className="stack-4">
          <DialogHeader>
            <DialogTitle>Record a payment</DialogTitle>
            <DialogDescription>From {customer.name}.</DialogDescription>
          </DialogHeader>
          <PaymentFields value={draft} onChange={setDraft} />
          {orders.length ? <Field label="For which order" hint={`Keep it as an advance when it is not for one order.${rules && !rules.creditOrders ? ' Money for a credit order is not entered here.' : ''}`}>
            <select value={orderId} onChange={(event) => { setOrderId(event.target.value); setInvoiceId(''); }} className={SELECT}>
              <option value="">No order, keep it as an advance</option>
              {orders.map((order) => <option key={order.id} value={order.id}>{order.orderNumber}, {balanceOf.has(order.id) ? `${exactRupees(balanceOf.get(order.id))} still to pay` : 'nothing to pay'}</option>)}
            </select>
          </Field> : null}
          {invoices.length ? <Field label="For which invoice" hint="Only if it is for one invoice.">
            <select value={invoiceId} onChange={(event) => setInvoiceId(event.target.value)} className={SELECT}>
              <option value="">No single invoice</option>
              {invoices.filter((row) => !orderId || row.salesOrderId === orderId).map((row) => <option key={row.id} value={row.id}>{row.invoiceNumber}, {exactRupees(row.openAmount)} open</option>)}
            </select>
          </Field> : null}
          {invoices.length ? <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-[var(--ink-2)]"><input type="checkbox" className="h-5 w-5" checked={autoAllocate} onChange={(event) => setAutoAllocate(event.target.checked)} />Use it on open invoices now, oldest first</label> : null}
          <Field label="Note" hint="If needed"><Textarea rows={2} value={notes} maxLength={500} onChange={(event) => setNotes(event.target.value)} /></Field>
          <p className={`rounded-lg px-3 py-2 text-sm ${waits ? 'bg-[var(--warning-bg)] text-[var(--warning-fg)]' : 'bg-[var(--bg-soft)] text-[var(--ink-3)]'}`}>{paymentOutcome(rules, draft.mode)}</p>
          {error ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Cancel</Button>
            <Button type="submit" className="h-auto min-h-11 whitespace-normal" loading={state.loading}>{paymentButton(rules, draft.mode, Number(draft.amount || 0))}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
