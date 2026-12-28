'use client';

import { useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ArrowDown, ArrowUp, Pencil, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton } from '@/components/ui/skeleton';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { QueryErrorBanner } from '@/components/query-state';
import { useBusyAction } from '@/hooks/use-busy-action';
import { cn } from '@/lib/utils';
import { serverMessage } from '@/lib/server-errors';

const DATA = gql`query ReasonMaster { reasonMaster }`;
const SAVE = gql`mutation SaveReasonCode($input: SaveReasonCodeInput!) { saveReasonCode(input: $input) }`;

type Reason = { id: string; code: string; label: string; needsNote: boolean; status: string; sortOrder: number; updatedAt: string; used: number; lastUsedAt: string | null };
type Use = { key: string; label: string; group: string; prefix: string; otherCount: number; reasons: Reason[] };
type Form = { id?: string; label: string; code: string; needsNote: boolean; updatedAt?: string };

const day = (value: string | null) => (value ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function ReasonsPage() {
  const { data, loading, error, refetch } = useQuery(DATA, { fetchPolicy: 'cache-and-network' });
  const [save] = useMutation(SAVE);
  const busy = useBusyAction();
  const [useKey, setUseKey] = useState('');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [formError, setFormError] = useState('');
  const [actionError, setActionError] = useState('');

  const uses = useMemo<Use[]>(() => data?.reasonMaster?.uses || [], [data?.reasonMaster?.uses]);
  const groups: string[] = data?.reasonMaster?.groups || [];
  const term = search.trim().toLowerCase();
  const shown = uses.filter((row) => !term || row.label.toLowerCase().includes(term) || row.reasons.some((reason) => reason.label.toLowerCase().includes(term) || reason.code.toLowerCase().includes(term)));
  const current = shown.find((row) => row.key === useKey) || shown[0];

  if (error && isAccessRefused(error) && !data) return <NoAccessState area="reasons" pageTitle="Reasons" />;

  const text = (caught: any) => serverMessage(caught, 'Could not save. Try again.');
  const change = (key: string, inputs: Array<Record<string, unknown>>) => busy.run(key, async () => {
    setActionError('');
    try { for (const input of inputs) await save({ variables: { input } }); } catch (caught) { setActionError(text(caught)); }
    await refetch();
  });
  const basis = (row: Reason) => ({ id: row.id, label: row.label, needsNote: row.needsNote, status: row.status, expectedUpdatedAt: row.updatedAt });
  const move = (index: number, by: -1 | 1) => {
    const rows = [...current.reasons];
    const [row] = rows.splice(index, 1);
    rows.splice(index + by, 0, row);
    // Number the list again from 10, and save only the rows whose place changed.
    return change(`move-${row.id}`, rows.map((item, at) => ({ item, sortOrder: (at + 1) * 10 })).filter(({ item, sortOrder }) => item.sortOrder !== sortOrder).map(({ item, sortOrder }) => ({ ...basis(item), sortOrder })));
  };
  const submit = () => busy.run('save', async () => {
    if (!form || !current) return;
    setFormError('');
    if (form.label.trim().length < 3) { setFormError('Write the reason as staff should see it.'); return; }
    try {
      await save({ variables: { input: { id: form.id, use: form.id ? undefined : current.key, label: form.label.trim(), code: form.code.trim() || undefined, needsNote: form.needsNote, expectedUpdatedAt: form.updatedAt } } });
      setForm(null);
      await refetch();
    } catch (caught) { setFormError(text(caught)); }
  });

  return (
    <div className="stack-5 pb-10">
      <PageHeader title="Reasons" description="Staff pick from these lists when they cancel, return, correct or explain something. “Other” is always there and asks them to write the reason." />
      {error && data ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {actionError ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-4 py-3 text-sm font-medium text-[var(--danger-fg)]">{actionError}</p> : null}
      {error && !data ? (
        <EmptyState title="Could not load the reasons" description="Check your connection and try again." action={<Button variant="outline" onClick={() => refetch()}>Try again</Button>} />
      ) : loading && !data ? (
        <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]" role="status" aria-label="Loading"><Skeleton className="h-96 w-full" /><Skeleton className="h-96 w-full" /></div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
          <div className="stack-3">
            <label className="relative block">
              <span className="sr-only">Search reasons</span>
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
              <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search a list or a reason" className="h-11 pl-10" />
            </label>
            <div className="lg:hidden">
              <Field label="Used for">
                <select value={current?.key || ''} onChange={(event) => setUseKey(event.target.value)} className="h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm font-medium text-[var(--ink)]">
                  {groups.map((group) => { const rows = shown.filter((row) => row.group === group); return rows.length ? <optgroup key={group} label={group}>{rows.map((row) => <option key={row.key} value={row.key}>{row.label}</option>)}</optgroup> : null; })}
                </select>
              </Field>
            </div>
            <nav aria-label="Lists of reasons" className="mp-panel hidden max-h-[70vh] overflow-y-auto p-2 lg:block">
              {groups.map((group) => {
                const rows = shown.filter((row) => row.group === group);
                if (!rows.length) return null;
                return (
                  <div key={group} className="pb-2">
                    <h2 className="px-3 pb-1 pt-2 text-[13px] font-semibold text-[var(--ink-4)]">{group}</h2>
                    {rows.map((row) => (
                      <button key={row.key} type="button" aria-current={row.key === current?.key ? 'true' : undefined} onClick={() => setUseKey(row.key)} className={cn('flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]', row.key === current?.key ? 'bg-[var(--brand-50)] font-semibold text-[var(--brand-700)]' : 'font-medium text-[var(--ink-2)] hover:bg-[var(--bg-soft)]')}>
                        {row.label}<span className="tabular-nums text-[13px] text-[var(--ink-4)]">{row.reasons.filter((reason) => reason.status === 'active').length}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </nav>
          </div>

          {!current ? <EmptyState title="No reason matches" description="Try another word." action={<Button variant="outline" onClick={() => setSearch('')}>Clear search</Button>} /> : (
            <section className="mp-panel overflow-hidden" aria-labelledby="reason-list-title">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3.5 sm:px-5">
                <h2 id="reason-list-title" className="text-lg font-semibold text-[var(--ink)]">{current.label}</h2>
                <Button className="h-11" onClick={() => { setFormError(''); setForm({ label: '', code: '', needsNote: false }); }}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add reason</Button>
              </div>
              <ol>
                {current.reasons.map((row, index) => {
                  const off = row.status !== 'active';
                  return (
                    <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--line)] px-4 py-2.5 sm:px-5">
                      <div className="flex gap-1">
                        <Button variant="ghost" size="icon" className="h-10 w-10" aria-label={`Move ${row.label} up`} disabled={index === 0 || Boolean(busy.busyKey)} onClick={() => move(index, -1)}><ArrowUp className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" className="h-10 w-10" aria-label={`Move ${row.label} down`} disabled={index === current.reasons.length - 1 || Boolean(busy.busyKey)} onClick={() => move(index, 1)}><ArrowDown className="h-4 w-4" /></Button>
                      </div>
                      <div className="min-w-0 flex-[1_1_200px]">
                        <p className={cn('text-[15px] font-semibold', off ? 'text-[var(--ink-4)]' : 'text-[var(--ink)]')}>{row.label}</p>
                        <p className="text-[13px] text-[var(--ink-4)]">{row.code}{row.needsNote ? ', asks for a note' : ''}. {row.used ? `Used ${row.used} ${row.used === 1 ? 'time' : 'times'}, last on ${day(row.lastUsedAt)}` : 'Not used yet'}</p>
                      </div>
                      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-[var(--ink-2)]">
                        <input type="checkbox" className="h-5 w-5 accent-[var(--brand-600)]" checked={!off} disabled={Boolean(busy.busyKey)} onChange={() => change(`status-${row.id}`, [{ ...basis(row), status: off ? 'active' : 'inactive' }])} />
                        In use<span className="sr-only">: {row.label}</span>
                      </label>
                      <Button variant="outline" className="h-11" onClick={() => { setFormError(''); setForm({ id: row.id, label: row.label, code: row.code, needsNote: row.needsNote, updatedAt: row.updatedAt }); }}><Pencil className="mr-2 h-4 w-4" aria-hidden="true" />Edit<span className="sr-only"> {row.label}</span></Button>
                    </li>
                  );
                })}
              </ol>
              <p className="px-4 py-3 text-sm text-[var(--ink-3)] sm:px-5"><span className="font-semibold">Other</span> is always last in the list. {current.otherCount ? `Staff wrote their own reason ${current.otherCount} ${current.otherCount === 1 ? 'time' : 'times'}.` : 'Nobody has needed it yet.'}</p>
            </section>
          )}
        </div>
      )}

      <Dialog open={Boolean(form)} onOpenChange={(open) => { if (!open && !busy.isBusy('save')) setForm(null); }}>
        <DialogContent className="max-w-md">
          {form ? (
            <form noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }} className="stack-4">
              <DialogHeader>
                <DialogTitle>{form.id ? 'Edit reason' : 'Add reason'}</DialogTitle>
                <DialogDescription>For: {current?.label}. Records already saved keep the old wording.</DialogDescription>
              </DialogHeader>
              <Field label="What staff see" required error={formError || undefined}>
                <Input data-autofocus value={form.label} maxLength={80} className="h-11" placeholder="Customer changed their mind" onChange={(event) => setForm({ ...form, label: event.target.value })} />
              </Field>
              <Field label="Code" hint="Leave empty and one is made for you.">
                <Input value={form.code} maxLength={12} className="h-11 uppercase" onChange={(event) => setForm({ ...form, code: event.target.value })} />
              </Field>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-[var(--ink-2)]">
                <input type="checkbox" className="h-5 w-5 accent-[var(--brand-600)]" checked={form.needsNote} onChange={(event) => setForm({ ...form, needsNote: event.target.checked })} />
                Staff must add a note
              </label>
              <DialogFooter>
                <Button type="button" variant="outline" className="h-11" disabled={busy.isBusy('save')} onClick={() => setForm(null)}>Cancel</Button>
                <Button type="submit" className="h-11" loading={busy.isBusy('save')}>Save reason</Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
