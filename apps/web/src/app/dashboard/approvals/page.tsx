'use client';

import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { BadgeIndianRupee } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CustomerLink } from '@/components/customers/customer-link';
import { QueryErrorBanner } from '@/components/query-state';
import { NoAccessState } from '@/components/no-access-state';
import { useBusyAction } from '@/hooks/use-busy-action';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { Pager } from '@/components/ui/pager';
import { Skeleton } from '@/components/ui/skeleton';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { CashWaitingSection } from '@/components/cash-orders/cash-waiting';

// Things that wait for a yes: cash to confirm (anyone with "Confirm cash received") and quotes priced
// below the lowest rate (owner, admin, or someone given "Price approvals"). Each person sees their part.

const APPROVER = gql`query ApprovalsViewer { me { id role effectivePermissions permissionOverrides } }`;
const APPROVALS = gql`
  query OwnerApprovals($skip: Float, $take: Float) {
    quotePage(status: "pending_approval", sort: "oldest", skip: $skip, take: $take)
  }
`;
const APPROVE_QUOTE = gql`mutation ApproveQuote($id: ID!, $note: String) { approveQuote(id: $id, note: $note) { id status approvalStatus } }`;
const REJECT_QUOTE = gql`mutation RejectQuote($id: ID!, $note: String!) { rejectQuote(id: $id, note: $note) { id status approvalStatus } }`;

function money(value: unknown) { return `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`; }

export default function ApprovalsPage() {
  const viewer = useQuery(APPROVER, { fetchPolicy: 'cache-and-network' });
  const me = viewer.data?.me;
  const rights: string[] = me?.effectivePermissions || [];
  const confirmsCash = rights.includes('payments.confirm_cash');
  // Same rule as the server: owner and admin decide prices, or someone given "Price approvals" by hand.
  // A sales manager holds the right by role and sees the list, but the owner decides.
  const override = (me?.permissionOverrides || {})['approvals.manage'];
  const decidesPrices = override === true || (override !== false && ['admin', 'owner'].includes(String(me?.role || '')));
  const seesPrices = decidesPrices || rights.includes('approvals.manage');

  if (!me) {
    return (
      <div className="stack-5 pb-10">
        <PageHeader title="Approvals" />
        {viewer.error ? <QueryErrorBanner error={viewer.error} onRetry={() => viewer.refetch()} /> : <div role="status" aria-label="Loading approvals" className="stack-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>}
      </div>
    );
  }
  if (!confirmsCash && !seesPrices) return <NoAccessState area="approvals" pageTitle="Approvals" />;
  return (
    <div className="stack-6 pb-10">
      <PageHeader title="Approvals" description={confirmsCash && seesPrices ? 'Cash to confirm, and quotes below the lowest rate or above the discount limit.' : confirmsCash ? 'Cash taken by sales counts only after you confirm you have it.' : 'Quotes priced below the lowest rate.'} />
      {confirmsCash ? <CashWaitingSection /> : null}
      {seesPrices ? <PriceApprovals canDecide={decidesPrices} /> : null}
    </div>
  );
}

/** Every quote waiting for a price decision, oldest first. */
function PriceApprovals({ canDecide }: { canDecide: boolean }) {
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const { data, loading, error, refetch } = useQuery(APPROVALS, { variables: { skip: (page - 1) * pageSize, take: pageSize }, fetchPolicy: 'cache-and-network' });
  const [approveQuote, approving] = useMutation(APPROVE_QUOTE);
  const [rejectQuote, rejecting] = useMutation(REJECT_QUOTE);
  const busy = useBusyAction();
  const [target, setTarget] = useState<{ kind: 'approve' | 'refuse'; quote: any } | null>(null);
  const [reason, setReason] = useState('');
  const quotes: any[] = data?.quotePage?.rows || [];
  const total = Number(data?.quotePage?.total ?? quotes.length);
  // Deciding the last quote on a later page: step back to a page that still has some.
  useEffect(() => { if (data && !quotes.length && page > 1) setPage((current) => Math.max(1, current - 1)); }, [data, quotes.length, page]);
  const open = (kind: 'approve' | 'refuse', quote: any) => { approving.reset(); rejecting.reset(); setReason(''); setTarget({ kind, quote }); };
  const approve = target?.kind === 'approve';
  const failure = approving.error || rejecting.error;
  const decide = () => target ? void busy.run('decide', async () => {
    if (approve) await approveQuote({ variables: { id: target.quote.id, note: reason || null } });
    else await rejectQuote({ variables: { id: target.quote.id, note: reason } });
    setTarget(null);
    await refetch();
  }).catch(() => undefined) : undefined;

  return (
    <section className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]" aria-labelledby="price-approvals">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
        <div className="min-w-0">
          <h2 id="price-approvals" className="text-lg font-semibold text-[var(--ink)]">Quotes waiting for a price decision</h2>
          <p className="text-sm text-[var(--ink-4)]">{canDecide ? 'Approve the price, or send the quote back to its salesperson.' : 'The owner decides these.'}</p>
        </div>
        {total ? <p className="text-sm font-semibold tabular-nums text-[var(--ink-2)]">{total.toLocaleString('en-IN')} waiting</p> : null}
      </header>
      {error ? <div className="p-4"><QueryErrorBanner error={error} onRetry={() => refetch()} /></div> : null}
      {loading && !data ? <div role="status" aria-label="Loading quotes" className="stack-3 p-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div> : null}
      {data && !quotes.length ? <EmptyState icon={BadgeIndianRupee} title="No quote is waiting" description="A quote below the lowest rate, or above the discount limit in Settings, shows here before it can go to the customer." /> : null}
      <ul className="divide-y divide-[var(--line)]">
        {quotes.map((quote) => (
          <li key={quote.id} className="grid gap-3 px-4 py-4 sm:grid-cols-[1fr_auto] sm:items-center lg:grid-cols-[1fr_auto_auto] lg:gap-6">
            <div className="min-w-0">
              <Link href={`/dashboard/quotes/${quote.id}`} className="break-words text-base font-semibold text-[var(--brand-700)] hover:underline">{quote.quoteNumber}</Link>
              <p className="break-words text-sm font-medium text-[var(--ink)]"><CustomerLink id={quote.customer?.id} name={quote.customer?.name} /></p>
              <p className="text-sm text-[var(--ink-4)]">Sales: {quote.owner?.name || 'nobody yet'}{quote.projectName ? `. ${quote.projectName}` : ''}</p>
              {quote.approval?.availabilityIssues?.length > 0 ? <p className="mt-1 text-sm text-[var(--warning-fg)]">{quote.approval.availabilityIssues.length === 1 ? '1 item is' : `${quote.approval.availabilityIssues.length} items are`} short in stock</p> : null}
            </div>
            <div className="sm:text-right"><p className="text-xl font-semibold tabular-nums text-[var(--ink)]">{money(quote.commercialTotal)}</p><p className="text-sm text-[var(--ink-4)]">{Number(quote.approval?.totalDiscountPercent) > 0 ? `${quote.approval.totalDiscountPercent}% below MRP in total${Number(quote.approval.totalDiscountPercent) > Number(quote.approval.discountLimitPercent ?? 100) ? `, limit ${quote.approval.discountLimitPercent}%` : ''}` : Number(quote.discountPercent) > 0 ? `${quote.discountPercent}% off the whole quote` : 'No discount on the whole quote'}</p></div>
            {canDecide ? <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-1">
              <Button className="min-h-11" onClick={() => open('approve', quote)}>Approve price</Button>
              <Button variant="outline" className="min-h-11" onClick={() => open('refuse', quote)}>Refuse price</Button>
            </div> : null}
          </li>
        ))}
      </ul>
      {total > pageSize ? <div className="border-t border-[var(--line)] px-4"><Pager page={page} pageSize={pageSize} total={total} onPageChange={setPage} itemLabel="quotes" /></div> : null}

      <ConfirmDialog
        open={Boolean(target)}
        onOpenChange={(next) => { if (!next) setTarget(null); }}
        title={target ? `${approve ? 'Approve' : 'Refuse'} the price on ${target.quote.quoteNumber}?` : ''}
        description={approve ? `${target?.quote.customer?.name || 'The customer'}'s quote goes ahead at ${money(target?.quote.commercialTotal)}.` : 'The quote goes back to its salesperson with your reason. If the new price is still below the lowest rate, it comes back here.'}
        confirmLabel={approve ? 'Approve price' : 'Refuse price'}
        cancelLabel="Not yet"
        tone={approve ? 'default' : 'danger'}
        busy={busy.isBusy('decide')}
        confirmDisabled={!approve && !reason}
        onConfirm={decide}
      >
        <div className="stack-3">
          {target ? <ReasonPicker key={`${target.kind}-${target.quote.id}`} use={approve ? 'price_approved' : 'price_refused'} label={approve ? 'Reason, if you want to keep one' : 'Reason for the salesperson'} required={!approve} onChange={setReason} /> : null}
          {failure ? <QueryErrorBanner error={failure} /> : null}
        </div>
      </ConfirmDialog>
    </section>
  );
}
