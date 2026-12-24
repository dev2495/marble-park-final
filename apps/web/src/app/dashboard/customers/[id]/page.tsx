'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { ArrowLeft, MessageCircle, Phone } from 'lucide-react';
import { BillingNames } from '@/components/bill-to/billing-names';
import { RecordPaymentDialog, type CashTarget } from '@/components/cash-orders/cash-money-dialogs';
import { TakeAdvanceDialog, UseAdvanceDialog, type UseTarget } from '@/components/cash-orders/customer-advance';
import { CustomerLedger } from '@/components/customers/customer-ledger';
import { EditCustomer } from '@/components/customers/edit-customer';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { QueryErrorBanner } from '@/components/query-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { dayLabel, daysAgo, exactRupees, whatsappHref } from '@/lib/payment-reminder';
import { cn, statusLabel } from '@/lib/utils';
import { AdvancePanel } from './advance-panel';
import { CustomerTimeline } from './timeline';

const PAGE = gql`query CustomerPage($id: ID!) { customerPage(id: $id) }`;
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-IN')} ${count === 1 ? one : many}`;
const back = <Link href="/dashboard/customers" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--brand-700)] underline-offset-4 hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Customers</Link>;

function orderState(row: any): { tone: 'success' | 'warning' | 'info' | 'neutral'; text: string } {
  if (row.ready) return { tone: 'success', text: row.waiting ? 'Some goods ready' : 'Goods ready' };
  if (row.onRoad) return { tone: 'info', text: 'On the road' };
  if (row.waiting) return { tone: 'warning', text: 'Waiting for goods' };
  return { tone: 'neutral', text: row.partSent ? 'Part sent' : 'Open' };
}

/** One customer: what they owe, what is on its way, and everything that happened. */
export default function CustomerPage() {
  const id = String(useParams()?.id || '');
  const { data, loading, error, refetch } = useQuery(PAGE, { variables: { id }, skip: !id, fetchPolicy: 'cache-and-network' });
  const page = data?.customerPage;
  useDocumentTitle(page?.customer?.name || 'Customer');
  const [paying, setPaying] = useState<CashTarget | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [using, setUsing] = useState<UseTarget | null>(null);
  const [editing, setEditing] = useState(false);
  const [billing, setBilling] = useState(false);
  const [notice, setNotice] = useState('');
  const [changed, setChanged] = useState(0);
  const again = async () => { setChanged((count) => count + 1); await refetch(); };

  if (error && !page) {
    if (isAccessRefused(error)) {
      if (!/no quote, order or lead/i.test(error.message)) return <NoAccessState area="customer pages" pageTitle="Customer" />;
      return (
        <div className="stack-4 pb-10">{back}
          <div className="mp-panel"><EmptyState title="This customer is not one of yours yet" description="This page opens when you have a quote, an order or a lead with them. If you need it sooner, ask the owner." action={<Button asChild className="h-11"><Link href={`/dashboard/quotes/new?customer=${encodeURIComponent(id)}`}>New quote</Link></Button>} /></div>
        </div>
      );
    }
    return <div className="stack-4 pb-10">{back}<QueryErrorBanner error={error} onRetry={() => refetch()} /></div>;
  }
  if (!page) return loading ? <div role="status" aria-label="Loading the customer" className="stack-5 pb-10"><Skeleton className="h-20 w-full" /><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div> : null;

  const { customer, money, openOrders, quotes, returns, cashWaiting, can, sees } = page;
  const target = (row: any): CashTarget => ({ salesOrderId: row.id, orderNumber: row.orderNumber, customer: { name: customer.name, mobile: customer.phone }, whatsappNumber: customer.whatsapp, bill: row.bill, received: row.received, credits: row.credits, balance: row.balance, cashWaiting: row.cashWaiting });
  const advance = money.advance;
  const canUse = Number(advance?.available) > 0;
  const cashOrders = can.payOnOrder ? money.orders.filter((row: any) => row.paymentMode === 'cash') : [];
  const startPaying = () => { if (cashOrders.length === 1) setPaying(target(cashOrders[0])); else setChoosing(true); };
  const figures: Array<{ value: string; label: string; note: string; warn?: boolean; good?: boolean }> = [
    { value: exactRupees(money.toPay), label: 'Still to pay', note: money.orderCount ? `On ${plural(money.orderCount, 'order')}, since ${dayLabel(money.since)}` : 'Nothing is due', warn: money.toPay > 0 },
    ...(advance?.available > 0 ? [{ value: exactRupees(advance.available), label: 'Advance with us', note: advance.waiting > 0 ? `${exactRupees(advance.waiting)} more waits for the office` : 'To use on their next order', good: true }] : []),
    { value: String(openOrders.count), label: openOrders.count === 1 ? 'Open order' : 'Open orders', note: openOrders.readyCount ? `${openOrders.readyCount} ${openOrders.readyCount === 1 ? 'has' : 'have'} goods ready` : openOrders.rows.some((row: any) => row.onRoad) ? 'Goods are on the road' : openOrders.count ? 'No goods ready yet' : 'Nothing left to send' },
    ...(sees.quotes ? [{ value: String(quotes.count), label: quotes.count === 1 ? 'Quote waiting' : 'Quotes waiting', note: quotes.rows[0] ? `${quotes.rows[0].sent ? 'Sent' : 'Made'} ${daysAgo(quotes.rows[0].at)}` : 'None open' }] : []),
    { value: String(returns.count), label: returns.count === 1 ? 'Return' : 'Returns', note: returns.last ? `Last on ${dayLabel(returns.last.at)}` : 'Nothing came back' },
    ...(cashWaiting.count ? [{ value: exactRupees(cashWaiting.amount), label: 'Waiting for the office', note: 'Entered, not counted as paid yet', warn: true }] : []),
  ];

  return (
    <div className="stack-5 pb-10">
      {back}
      <PageHeader
        title={<span className="[overflow-wrap:anywhere]">{customer.name}</span>}
        description={[customer.city, page.salesperson ? `Sold by ${page.salesperson}` : '', customer.walkIn ? 'Counter sales without a name' : `Customer since ${dayLabel(customer.since)}`].filter(Boolean).join('. ')}
        actions={<>
          {can.quote ? <Button asChild variant="outline" className="h-11"><Link href={`/dashboard/quotes/new?customer=${encodeURIComponent(customer.id)}`}>New quote</Link></Button> : null}
          {can.takeAdvance ? <Button type="button" variant="outline" className="h-11" onClick={() => setAdvancing(true)}>Take advance</Button> : null}
          {can.payOnAccount ? <Button asChild className="h-11"><Link href={`/dashboard/payments?customerId=${encodeURIComponent(customer.id)}`}>Record payment</Link></Button>
            : cashOrders.length ? <Button type="button" className="h-11" onClick={startPaying}>Record payment</Button> : null}
        </>}
      />
      <div className="flex flex-wrap items-center gap-2">
        {customer.phone ? <Button asChild variant="outline" className="h-11 tabular-nums"><a href={`tel:${customer.phone}`}><Phone className="mr-2 h-4 w-4" aria-hidden="true" />Call {customer.phone}</a></Button> : null}
        {customer.whatsapp ? <Button asChild variant="outline" className="h-11"><a href={whatsappHref(customer.whatsapp, `Namaste ${customer.name},\n\n`)} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />WhatsApp</a></Button> : null}
        {can.edit ? <Button type="button" variant="ghost" className="h-11" onClick={() => setEditing(true)}>Edit details</Button> : null}
      </div>
      {notice ? <div role="status" className="flex items-center justify-between gap-3 rounded-lg bg-[var(--success-bg)] px-4 py-2 text-sm font-medium text-[var(--success-fg)]"><span>{notice}</span><button type="button" className="min-h-11 shrink-0 px-2 underline" onClick={() => setNotice('')}>Close</button></div> : null}
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      <dl className={cn('mp-panel grid grid-cols-2 gap-x-4 gap-y-5 p-4 sm:p-5', figures.length > 5 ? 'lg:grid-cols-6' : figures.length > 4 ? 'lg:grid-cols-5' : 'lg:grid-cols-4')}>
        {figures.map((figure) => (
          <div key={figure.label} className="flex min-w-0 flex-col">
            <dt className="order-2 text-sm font-medium text-[var(--ink-2)]">{figure.label}</dt>
            <dd className={cn('order-1 text-2xl font-bold tabular-nums [overflow-wrap:anywhere]', figure.warn ? 'text-[var(--warning-fg)]' : figure.good ? 'text-[var(--success-fg)]' : 'text-[var(--ink)]')}>{figure.value}</dd>
            <dd className="order-3 text-[13px] leading-5 text-[var(--ink-3)]">{figure.note}</dd>
          </div>
        ))}
      </dl>
      {sees.ownOnly ? <p className="text-sm text-[var(--ink-3)]">You see your own quotes and orders with this customer, and the money on those orders only.</p> : null}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 stack-5">
          {can.statement ? <CustomerLedger customerId={customer.id} refreshKey={changed} /> : null}
          <CustomerTimeline id={customer.id} ownOnly={sees.ownOnly} showQuotes={sees.quotes} showNotes={sees.quotes} refreshKey={changed} />
        </div>
        <div className="min-w-0 stack-5 max-lg:order-first">
          {advance?.receipts?.length ? <AdvancePanel receipts={advance.receipts} canRefund={can.refund} onDone={async (message) => { setNotice(message); await again(); }} /> : null}
          {money.orders.length ? (
            <Panel title="Still to pay">
              {money.orders.map((row: any) => (
                <li key={row.id} className="py-2.5">
                  <div className="flex items-start justify-between gap-3 text-sm"><div className="min-w-0"><OrderNumber row={row} /><p className="text-[13px] text-[var(--ink-3)]">{dayLabel(row.createdAt)}{row.cashWaiting > 0 ? `. ${exactRupees(row.cashWaiting)} waits for the office` : ''}</p></div><b className="shrink-0 tabular-nums text-[var(--ink)]">{exactRupees(row.balance)}</b></div>
                  <div className="mt-2 flex flex-wrap justify-end gap-2 empty:hidden">{canUse && row.balance > row.cashWaiting ? <Button type="button" variant="outline" className="h-11" aria-label={`Use the advance on ${row.orderNumber}`} onClick={() => setUsing({ salesOrderId: row.id, orderNumber: row.orderNumber, balance: row.balance, waiting: row.cashWaiting })}>Use advance</Button> : null}{can.payOnOrder && row.paymentMode === 'cash' ? <Button type="button" variant="outline" className="h-11" aria-label={`Take payment for ${row.orderNumber}`} onClick={() => setPaying(target(row))}>Take payment</Button> : null}</div>
                </li>
              ))}
              {money.orderCount > money.orders.length ? <li className="py-2.5 text-[13px] text-[var(--ink-3)]">and {plural(money.orderCount - money.orders.length, 'more order')}</li> : null}
            </Panel>
          ) : null}
          {openOrders.rows.length ? (
            <Panel title="Open orders">
              {openOrders.rows.map((row: any) => { const state = orderState(row); return (
                <li key={row.id} className="flex items-start justify-between gap-3 py-2.5">
                  <div className="min-w-0 text-sm"><OrderNumber row={row} /><p className="text-[13px] text-[var(--ink-3)]">{row.promisedDate ? `Promised ${dayLabel(row.promisedDate)}` : `Placed ${dayLabel(row.createdAt)}`}{row.onCredit ? '. On credit' : ''}</p></div>
                  <StatusPill tone={state.tone}>{state.text}</StatusPill>
                </li>
              ); })}
              {openOrders.count > openOrders.rows.length ? <li className="py-2.5 text-[13px]"><Link href={`/dashboard/orders?search=${encodeURIComponent(customer.phone || customer.name)}`} className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline">See all {openOrders.count} in the order book</Link></li> : null}
            </Panel>
          ) : null}
          {quotes.rows.length ? (
            <Panel title="Quotes waiting">
              {quotes.rows.map((row: any) => (
                <li key={row.id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0"><Link href={`/dashboard/quotes/${row.id}`} className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline [overflow-wrap:anywhere]">{row.quoteNumber}</Link><p className="text-[13px] text-[var(--ink-3)]">{statusLabel(row.status)}, {dayLabel(row.at)}</p></div>
                  <b className="shrink-0 tabular-nums text-[var(--ink)]">{exactRupees(row.total)}</b>
                </li>
              ))}
              {quotes.count > quotes.rows.length ? <li className="py-2.5 text-[13px] text-[var(--ink-3)]">and {plural(quotes.count - quotes.rows.length, 'more quote')}</li> : null}
            </Panel>
          ) : null}
          {customer.walkIn ? null : (
            <section aria-label="Details" className="mp-panel p-4 text-sm sm:p-5">
              <h2 className="text-base font-semibold text-[var(--ink)]">Details</h2>
              <dl className="mt-2 stack-2 [overflow-wrap:anywhere]">
                {([['Address', customer.address], ['Email', customer.email], ['GSTIN', customer.gstNo], ['Note', customer.notes]] as Array<[string, string]>).filter(([, value]) => value).map(([label, value]) => <div key={label}><dt className="text-[13px] text-[var(--ink-3)]">{label}</dt><dd className="whitespace-pre-line text-[var(--ink)]">{value}</dd></div>)}
                <div><dt className="text-[13px] text-[var(--ink-3)]">Billing names</dt><dd className="text-[var(--ink)]">{customer.billingNames.length ? customer.billingNames.map((row: any) => [row.name, row.gstin].filter(Boolean).join(', ')).join('; ') : 'Own name only'}</dd></div>
              </dl>
              {can.edit ? <Button type="button" variant="link" className="mt-1 h-11 px-0" onClick={() => setBilling(true)}>Change billing names</Button> : null}
            </section>
          )}
        </div>
      </div>

      <TakeAdvanceDialog customer={{ id: customer.id, name: customer.name, whatsapp: customer.whatsapp }} owing={can.payOnOrder ? cashOrders : []} open={advancing} onClose={() => setAdvancing(false)} onDone={again}
        onForOrder={(row) => { setAdvancing(false); const order = cashOrders.find((entry: any) => entry.id === row.id); if (order) setPaying(target(order)); }} />
      <UseAdvanceDialog target={using} held={advance} onClose={() => setUsing(null)} onDone={async (message) => { setNotice(message); await again(); }} />
      <RecordPaymentDialog target={paying} onClose={() => setPaying(null)} onDone={again} />
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent showClose className="max-w-md">
          <DialogHeader><DialogTitle>Which order is this payment for?</DialogTitle></DialogHeader>
          <ul className="stack-2">{cashOrders.map((row: any) => <li key={row.id}><Button type="button" variant="outline" className="h-auto min-h-12 w-full justify-between gap-3 whitespace-normal px-4 text-left" onClick={() => { setChoosing(false); setPaying(target(row)); }}><span>{row.orderNumber}, {dayLabel(row.createdAt)}</span><b className="tabular-nums">{exactRupees(row.balance)}</b></Button></li>)}</ul>
        </DialogContent>
      </Dialog>
      <Dialog open={editing} onOpenChange={setEditing} dismissOnOverlay={false}>
        <DialogContent showClose className="max-w-xl">
          <DialogHeader><DialogTitle>Edit details</DialogTitle></DialogHeader>
          {editing ? <EditCustomer customer={{ ...customer, mobile: customer.phone, siteAddress: customer.address }} onCancel={() => setEditing(false)} onSaved={async (name) => { setEditing(false); setNotice(`${name}: details saved.`); await again(); }} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={billing} onOpenChange={(open) => { setBilling(open); if (!open) void refetch(); }}>
        <DialogContent showClose className="max-w-xl">
          <DialogHeader><DialogTitle>Billing names</DialogTitle></DialogHeader>
          {billing ? <BillingNames customer={customer} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function OrderNumber({ row }: { row: any }) {
  return <Link href={`/dashboard/orders/${row.id}`} className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline">{row.orderNumber}</Link>;
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return <section aria-label={title} className="mp-panel p-4 sm:p-5"><h2 className="text-base font-semibold text-[var(--ink)]">{title}</h2><ul className="mt-1 divide-y divide-[var(--line)]">{children}</ul></section>;
}
