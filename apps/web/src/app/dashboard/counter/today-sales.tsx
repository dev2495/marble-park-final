'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { Receipt } from 'lucide-react';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusPill } from '@/components/ui/status-pill';
import { describeApolloError } from '@/lib/apollo-errors';
import { exactRupees, modeLabel, momentLabel } from '@/lib/payment-reminder';
import { CANCEL_SALE } from './counter-state';

export const salePaper = (id: string) => `/api/pdf/counter/${id}`;
const howPaid = (sale: any) => (sale.payments || []).map((row: any) => `${modeLabel(row.mode)} ${exactRupees(row.amount)}`).join(', ');

/** Today's counter sales with the money by payment type, so the drawer can be checked. */
export function TodaySales({ today, onChanged }: { today: any; onChanged: () => void }) {
  const [target, setTarget] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [cancel, state] = useMutation(CANCEL_SALE);
  const sales: any[] = today?.sales || [];

  async function confirm() {
    setError('');
    try {
      await cancel({ variables: { id: target.id, reason } });
      setNotice(`${target.orderNumber} is cancelled. The goods are back in stock. Give back ${howPaid(target)}.`);
      setTarget(null);
      onChanged();
    } catch (failure) {
      setError(describeApolloError(failure, 'CancelCounterSale').message);
    }
  }

  return (
    <section aria-labelledby="today-title" className="mp-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="today-title" className="text-lg font-semibold text-[var(--ink)]">{today?.everyone ? 'Counter sales today' : 'Your counter sales today'}</h2>
        {sales.length ? <p className="text-sm text-[var(--ink-3)]"><b className="text-[var(--ink)]">{today.count}</b> {today.count === 1 ? 'sale' : 'sales'}, <b className="tabular-nums text-[var(--ink)]">{exactRupees(today.total)}</b>{(today.totals || []).length ? <span className="tabular-nums">: {today.totals.map((row: any) => `${modeLabel(row.mode)} ${exactRupees(row.amount)}`).join(', ')}</span> : null}</p> : null}
      </div>
      {notice ? <div role="status" className="mt-3 flex items-start justify-between gap-3 rounded-lg bg-[var(--success-bg)] px-3 py-2 text-sm font-medium text-[var(--success-fg)]"><span>{notice}</span><button type="button" className="min-h-11 shrink-0 px-2 underline" onClick={() => setNotice('')}>Close</button></div> : null}
      {!sales.length ? <EmptyState compact icon={Receipt} title="No counter sale yet today" description="Each sale shows here with its receipt." /> : (
        <ul className="mt-3 divide-y divide-[var(--line)]">
          {sales.map((sale) => (
            <li key={sale.id} className="grid gap-x-4 gap-y-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
              <div className="min-w-0 text-sm">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><Link href={`/dashboard/orders/${sale.id}`} className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline">{sale.orderNumber}</Link><span className="font-medium text-[var(--ink)] [overflow-wrap:anywhere]">{sale.customer.name}</span>{sale.cancelled ? <StatusPill tone="neutral">Cancelled</StatusPill> : null}</p>
                <p className="mt-0.5 text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{momentLabel(sale.createdAt)}{today.everyone && sale.seller ? `, by ${sale.seller}` : ''}. {sale.items.map((item: any) => `${item.name} ${item.quantityText}`).slice(0, 2).join(', ')}{sale.items.length > 2 ? ` and ${sale.items.length - 2} more` : ''}</p>
                {sale.cancelReason ? <p className="text-[13px] text-[var(--ink-3)]">{sale.cancelReason}</p> : null}
              </div>
              <p className="text-sm sm:text-right"><b className={`tabular-nums ${sale.cancelled ? 'text-[var(--ink-4)] line-through' : 'text-[var(--ink)]'}`}>{exactRupees(sale.total)}</b><span className="ml-2 text-[13px] text-[var(--ink-3)] sm:ml-0 sm:block">{howPaid(sale)}</span></p>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                <Button asChild variant="outline" className="h-11"><a href={salePaper(sale.id)} target="_blank" rel="noreferrer">Print</a></Button>
                {sale.canCancel ? <Button type="button" variant="ghost" className="h-11 text-[var(--danger-fg)]" onClick={() => { setTarget(sale); setReason(''); setError(''); setNotice(''); }}>Cancel sale</Button> : null}
                {sale.cancelRefusal ? <Button asChild variant="ghost" className="h-11" title={sale.cancelRefusal}><Link href={`/dashboard/returns?search=${encodeURIComponent(sale.orderNumber)}`}>Record a return</Link></Button> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        key={target?.id || 'none'} open={Boolean(target)} onOpenChange={(open) => { if (!open) setTarget(null); }} tone="danger"
        title={`Cancel ${target?.orderNumber || 'this sale'}?`} description={target ? `Take the goods back first. They go back into stock, and you give back ${howPaid(target)}.` : undefined}
        confirmLabel="Cancel sale" cancelLabel="Keep it" busy={state.loading} confirmDisabled={!reason} onConfirm={confirm}
      >
        <div className="stack-3">
          <ReasonPicker use="order_cancel" onChange={setReason} label="Why is it cancelled?" />
          {error ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
        </div>
      </ConfirmDialog>
    </section>
  );
}
