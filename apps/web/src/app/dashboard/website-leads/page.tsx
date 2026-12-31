'use client';

import { useDeferredValue, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation } from '@apollo/client/react';
import { ArrowRight, Globe, MessageCircle, Phone, RefreshCcw, RotateCcw, Search, UserCheck, UserPlus, X } from 'lucide-react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { QueryErrorBanner } from '@/components/query-state';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Pager } from '@/components/ui/pager';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';

const ENQUIRIES = gql`query WebsiteEnquiries($status: String, $search: String, $take: Float, $skip: Float) { websiteEnquiries(status: $status, search: $search, take: $take, skip: $skip) }`;
const CONTACT = gql`mutation ContactWebsiteEnquiry($id: ID!, $by: String!) { contactWebsiteEnquiry(id: $id, by: $by) }`;
const SET_STATUS = gql`mutation SetWebsiteEnquiryStatus($id: ID!, $status: String!) { setWebsiteEnquiryStatus(id: $id, status: $status) }`;
const CONVERT = gql`mutation ConvertWebsiteEnquiry($id: ID!) { convertWebsiteEnquiry(id: $id) }`;

const PAGE_SIZE = 25;
const STATUS: Record<string, { label: string; tone: StatusTone }> = {
  new: { label: 'New', tone: 'warning' },
  contacted: { label: 'Contacted', tone: 'info' },
  converted: { label: 'Lead made', tone: 'success' },
  closed: { label: 'Closed', tone: 'neutral' },
};
const TABS: Array<[string, string]> = [['new', 'New'], ['contacted', 'Contacted'], ['converted', 'Lead made'], ['closed', 'Closed'], ['', 'All']];

function since(value: string) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}

function greeting(row: any) {
  const about = row.product || (row.needs || []).join(', ');
  return `https://wa.me/91${row.mobile}?text=${encodeURIComponent(`Hello ${row.name}, this is Marble Park, Vapi. Thank you for your enquiry on our website${about ? ` about ${about}` : ''}. How can we help you?`)}`;
}

export default function WebsiteLeadsPage() {
  const router = useRouter();
  const [status, setStatus] = useState('new');
  const [typed, setTyped] = useState('');
  const search = useDeferredValue(typed.trim());
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [status, search]);
  const { data, loading, error, refetch } = useQuery(ENQUIRIES, {
    variables: { status: status || undefined, search: search || undefined, take: PAGE_SIZE, skip: (page - 1) * PAGE_SIZE }, fetchPolicy: 'cache-and-network', pollInterval: 30000,
  });
  const [contact] = useMutation(CONTACT);
  const [changeStatus] = useMutation(SET_STATUS);
  const [convert] = useMutation(CONVERT);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [said, setSaid] = useState('');
  const result = data?.websiteEnquiries;
  const rows: any[] = result?.rows || [];
  const counts: Record<string, number> = result?.counts || {};
  // The last row of the last page moved on: step back to the page that still has people on it.
  const lastPage = Math.max(1, Math.ceil((result?.total || 0) / PAGE_SIZE));
  useEffect(() => { if (result && page > lastPage) setPage(lastPage); }, [result, page, lastPage]);

  async function run(row: any, work: () => Promise<unknown>, done?: string) {
    setProblem('');
    setSaid('');
    setBusy(row.id);
    try {
      await work();
      if (done) setSaid(done);
      await refetch();
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'This could not be saved. Please try again.');
    } finally {
      setBusy('');
    }
  }

  // The phone or WhatsApp opens by itself (it is a link); this only notes who took it.
  const reached = (row: any, by: 'call' | 'whatsapp') => { if (row.status === 'new') void run(row, () => contact({ variables: { id: row.id, by } }), `${row.name} moved to Contacted.`); };

  async function makeLead(row: any) {
    setProblem('');
    setBusy(row.id);
    try {
      const leadId = (await convert({ variables: { id: row.id } })).data?.convertWebsiteEnquiry?.leadId;
      if (!leadId) throw new Error('The lead could not be made. Please try again.');
      router.push(`/dashboard/leads/${leadId}`);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'The lead could not be made. Please try again.');
      setBusy('');
    }
  }

  return (
    <div className="stack-5 pb-10">
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      <header className="mp-page-header">
        <div className="min-w-0">
          <h1 className="mp-page-title">Website leads</h1>
          <p className="mp-page-sub">People who left their number on marblepark.in. Call or message them, then make a lead if they are buying.</p>
        </div>
        <div className="mp-page-actions">
          <Button type="button" variant="outline" disabled={loading} loading={loading && Boolean(data)} onClick={() => refetch()}><RefreshCcw className="mr-2 h-4 w-4" />Refresh</Button>
        </div>
      </header>

      <section aria-label="Find website leads" className="flex flex-col gap-3 rounded-r4 border border-[var(--line)] bg-[var(--surface)] p-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Status">
          {TABS.map(([value, label]) => (
            <button key={value || 'all'} type="button" aria-pressed={status === value} onClick={() => setStatus(value)} className={`h-11 rounded-full border px-4 text-sm font-semibold sm:h-9 ${status === value ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--surface)]' : 'border-[var(--line)] text-[var(--ink-3)]'}`}>
              {label}{value && counts[value] ? <span className="ml-1.5 tabular-nums">{counts[value]}</span> : null}
            </button>
          ))}
        </div>
        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-4)]" aria-hidden="true" />
          <Input type="search" value={typed} onChange={(event) => setTyped(event.target.value)} aria-label="Search website leads" placeholder="Name, mobile or product" className="pl-9" />
        </div>
      </section>

      <p aria-live="polite" className={said ? 'text-sm text-[var(--ink-3)]' : 'sr-only'}>{said}</p>
      {problem ? <p role="alert" className="rounded-r3 border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{problem}</p> : null}
      {loading && !data ? <div role="status" aria-label="Loading website leads" className="stack-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-28 w-full" /></div> : null}
      {!loading && !error && !rows.length ? (
        <EmptyState icon={Globe} className="rounded-r4 border border-dashed border-[var(--line)] bg-[var(--surface)]"
          title={search ? 'Nothing matches this search' : status === 'new' ? 'No one is waiting' : 'Nothing here yet'}
          description={search ? 'Try part of the name or the last digits of the mobile.' : status === 'new' ? 'New enquiries from the website appear here by themselves.' : 'Website leads move here as you work on them.'} />
      ) : null}

      <ul className="stack-3">
        {rows.map((row) => {
          const working = busy === row.id;
          const state = STATUS[row.status] || STATUS.new;
          const open = row.status === 'new' || row.status === 'contacted';
          const wantsWhatsApp = row.prefer === 'whatsapp';
          const call = <Button key="call" asChild variant={open && !wantsWhatsApp ? 'default' : 'outline'}><a href={`tel:+91${row.mobile}`} onClick={() => reached(row, 'call')}><Phone className="mr-2 h-4 w-4" />Call</a></Button>;
          const whatsapp = <Button key="whatsapp" asChild variant={open && wantsWhatsApp ? 'default' : 'outline'}><a href={greeting(row)} target="_blank" rel="noreferrer" onClick={() => reached(row, 'whatsapp')}><MessageCircle className="mr-2 h-4 w-4" />WhatsApp</a></Button>;
          return (
            <li key={row.id} className="rounded-r4 border border-[var(--line)] bg-[var(--surface)] p-4 shadow-sm-soft">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="break-words text-lg font-semibold text-[var(--ink)]">{row.name}</h2>
                    <StatusPill tone={state.tone}>{state.label}</StatusPill>
                    {row.customer ? <Link href={`/dashboard/customers/${row.customer.id}`} className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 hover:underline"><UserCheck className="h-3.5 w-3.5" aria-hidden="true" />{row.status === 'converted' ? 'Customer' : 'Existing customer'}</Link> : null}
                  </div>
                  <p className="mt-1 text-sm text-[var(--ink-3)]">
                    <span className="font-mono text-[var(--ink-2)]">{row.mobile}</span>
                    {row.city ? ` · ${row.city}` : ''} · {since(row.createdAt)}{row.handledBy ? ` · with ${row.handledBy}` : ''}
                  </p>
                  {(row.needs || []).length ? <p className="mt-2 text-sm font-semibold text-[var(--ink)]">{row.needs.join(', ')}</p> : null}
                  {row.product ? <p className="mt-1 text-sm text-[var(--ink-2)]">Asked about {row.product}</p> : null}
                  {row.note ? <p className="mt-1 max-w-prose break-words text-sm text-[var(--ink-2)]">{row.note}</p> : null}
                  <p className="mt-1 text-sm text-[var(--ink-3)]">Prefers {wantsWhatsApp ? 'WhatsApp' : 'a call'}{row.campaign ? ` · ${row.campaign}` : ''}</p>
                </div>
                <div className="flex flex-wrap gap-2 lg:justify-end">
                  {wantsWhatsApp ? [whatsapp, call] : [call, whatsapp]}
                  {row.status === 'converted'
                    ? row.canOpenLead ? <Button asChild variant="outline"><Link href={`/dashboard/leads/${row.leadId}`}>Open lead<ArrowRight className="ml-2 h-4 w-4" /></Link></Button> : row.leadOwner ? <span className="self-center text-sm text-[var(--ink-3)]">Lead with {row.leadOwner}</span> : null
                    : row.status === 'closed'
                      ? <Button type="button" variant="ghost" disabled={working} onClick={() => run(row, () => changeStatus({ variables: { id: row.id, status: 'new' } }), `${row.name} is open again.`)}><RotateCcw className="mr-1.5 h-4 w-4" />Reopen</Button>
                      : <>
                          <Button type="button" variant="outline" disabled={working} loading={working} onClick={() => makeLead(row)}><UserPlus className="mr-2 h-4 w-4" />Make lead</Button>
                          <Button type="button" variant="ghost" disabled={working} onClick={() => run(row, () => changeStatus({ variables: { id: row.id, status: 'closed' } }), `${row.name} moved to Closed.`)}><X className="mr-1.5 h-4 w-4" />Close</Button>
                        </>}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {result && result.total > PAGE_SIZE ? <Pager page={page} pageSize={PAGE_SIZE} total={result.total} onPageChange={setPage} itemLabel="website leads" /> : null}
    </div>
  );
}
