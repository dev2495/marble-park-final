'use client';

import { useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { Archive, Building2, Pencil, Plus, Star } from 'lucide-react';
import { gstinStateCode, normalizeBillTo, STATE_CODES } from '@marble-park/pricing-contract/document-party';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useBusyAction } from '@/hooks/use-busy-action';
import { describeApolloError } from '@/lib/apollo-errors';
import { CUSTOMER_BILLING_PROFILES, SAVE_CUSTOMER_BILLING_PROFILE } from './bill-to-picker';

const ARCHIVE_PROFILE = gql`
  mutation ArchiveCustomerBillingProfile($id: ID!) {
    archiveCustomerBillingProfile(id: $id)
  }
`;

const STATES = Array.from(new Set(Object.values(STATE_CODES))).sort();
type Form = { id?: string; name: string; gstin: string; address: string; city: string; state: string; isDefault: boolean };
const EMPTY: Form = { name: '', gstin: '', address: '', city: '', state: '', isDefault: false };

/**
 * A customer's saved billing names (their own, or companies of theirs): add, edit, make default, archive.
 * Documents already made out to a name keep their own copy, so edits and archiving never change them.
 */
export function BillingNames({ customer }: { customer: { id: string; name?: string | null } }) {
  const [showArchived, setShowArchived] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<any>(null);
  const busy = useBusyAction();
  const { data, loading, refetch } = useQuery(CUSTOMER_BILLING_PROFILES, { variables: { customerId: customer.id, includeArchived: true }, fetchPolicy: 'cache-and-network' });
  const [save] = useMutation(SAVE_CUSTOMER_BILLING_PROFILE);
  const [archive] = useMutation(ARCHIVE_PROFILE);
  const all: any[] = useMemo(() => data?.customerBillingProfiles || [], [data]);
  const live = all.filter((row) => !row.archivedAt);
  const archived = all.filter((row) => row.archivedAt);
  const gstinState = form && gstinStateCode(form.gstin) ? STATE_CODES[gstinStateCode(form.gstin) as string] : null;

  const submit = () => busy.run('save', async () => {
    if (!form) return;
    setError(null);
    try {
      normalizeBillTo({ name: form.name, gstin: form.gstin, address: form.address, city: form.city, state: form.state });
    } catch (problem: any) {
      setError(problem?.message || 'Check the billing name.');
      return;
    }
    try {
      await save({ variables: { input: { id: form.id || null, customerId: customer.id, name: form.name, gstin: form.gstin || null, address: form.address || null, city: form.city || null, state: gstinState ? null : form.state || null, isDefault: form.isDefault } } });
      setForm(null);
      await refetch();
    } catch (problem) {
      setError(describeApolloError(problem).message);
    }
  });

  const makeDefault = (row: any) => busy.run(`default:${row.id}`, async () => {
    setError(null);
    try {
      await save({ variables: { input: { id: row.id, customerId: customer.id, name: row.name, gstin: row.gstin || null, address: row.address || null, city: row.city || null, state: row.gstin ? null : row.state || null, isDefault: true } } });
      await refetch();
    } catch (problem) {
      setError(describeApolloError(problem).message);
    }
  });

  return (
    <div className="stack-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-[var(--ink)]">Billing names</p>
          <p className="text-xs text-[var(--ink-4)]">Quotes, orders and invoices can be made out to these. {customer.name || 'The customer'} stays the contact.</p>
        </div>
        {!form ? <Button type="button" size="sm" variant="outline" onClick={() => { setForm({ ...EMPTY }); setError(null); }}><Plus className="mr-1.5 h-3.5 w-3.5" />Add</Button> : null}
      </div>

      {loading && !all.length ? <p className="text-xs text-[var(--ink-4)]">Loading…</p> : null}
      {!loading && !live.length && !form ? <p className="text-xs text-[var(--ink-4)]">No other billing names. Documents go out in the customer&apos;s own name.</p> : null}

      <ul className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)]">
        {live.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2 p-3">
            <Building2 className="h-4 w-4 shrink-0 text-[var(--ink-4)]" />
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-semibold text-[var(--ink)]">{row.name}{row.isDefault ? <span className="ml-2 rounded-full bg-[var(--bg-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--ink-3)]">Default</span> : null}</p>
              <p className="break-words text-xs text-[var(--ink-4)]">{[row.gstin ? `GSTIN ${row.gstin}` : 'No GSTIN', [row.address, row.city].filter(Boolean).join(', '), row.state].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="flex gap-1">
              {row.canEdit && !row.isDefault ? <Button type="button" size="sm" variant="ghost" loading={busy.isBusy(`default:${row.id}`)} onClick={() => makeDefault(row)} title="Make default"><Star className="mr-1 h-3.5 w-3.5" />Default</Button> : null}
              {row.canEdit ? <><Button type="button" size="icon" variant="ghost" aria-label={`Edit ${row.name}`} onClick={() => { setForm({ id: row.id, name: row.name, gstin: row.gstin || '', address: row.address || '', city: row.city || '', state: row.state || '', isDefault: row.isDefault }); setError(null); }}><Pencil className="h-3.5 w-3.5" /></Button>
              <Button type="button" size="icon" variant="ghost" aria-label={`Archive ${row.name}`} onClick={() => setArchiving(row)}><Archive className="h-3.5 w-3.5" /></Button></> : null}
            </div>
          </li>
        ))}
      </ul>

      {form ? (
        <div className="grid gap-2 rounded-lg bg-[var(--bg-soft)] p-3 sm:grid-cols-2">
          <Field label="Billing name" required className="sm:col-span-2"><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="ABC Interiors Pvt Ltd" autoFocus /></Field>
          <Field label="GSTIN" hint={gstinState ? `State: ${gstinState}` : 'Optional. The state is read from it.'}><Input value={form.gstin} onChange={(event) => setForm({ ...form, gstin: event.target.value.toUpperCase() })} placeholder="24ABCDE1234F1Z5" maxLength={15} /></Field>
          {gstinState ? null : (
            <Field label="State">
              <select value={form.state} onChange={(event) => setForm({ ...form, state: event.target.value })} className="h-9 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--ink)]">
                <option value="">Choose state</option>
                {STATES.map((state) => <option key={state} value={state}>{state}</option>)}
              </select>
            </Field>
          )}
          <Field label="Address" className="sm:col-span-2"><Input value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} placeholder="Billing address" /></Field>
          <Field label="City"><Input value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} placeholder="City" /></Field>
          <label className="flex items-center gap-2 self-end text-sm font-semibold text-[var(--ink-2)]"><input type="checkbox" checked={form.isDefault} onChange={(event) => setForm({ ...form, isDefault: event.target.checked })} />Default billing name</label>
          {form.id ? <p className="text-xs text-[var(--ink-4)] sm:col-span-2">Documents already made out to this name keep the details they were issued with.</p> : null}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" size="sm" variant="outline" onClick={() => { setForm(null); setError(null); }}>Cancel</Button>
            <Button type="button" size="sm" loading={busy.isBusy('save')} disabled={form.name.trim().length < 2} onClick={() => void submit()}>Save</Button>
          </div>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs font-semibold text-rose-700">{error}</p> : null}

      {archived.length ? (
        <div>
          <button type="button" className="text-xs font-semibold text-[var(--brand-700)] hover:underline" onClick={() => setShowArchived((v) => !v)}>{showArchived ? 'Hide' : 'Show'} archived ({archived.length})</button>
          {showArchived ? <ul className="mt-1 stack-1">{archived.map((row) => <li key={row.id} className="text-xs text-[var(--ink-4)]">{row.name}{row.gstin ? ` · GSTIN ${row.gstin}` : ''}</li>)}</ul> : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(archiving)}
        onOpenChange={(open) => { if (!open) setArchiving(null); }}
        title={`Archive ${archiving?.name || 'this billing name'}?`}
        description="It will no longer be offered on new quotes and orders. Documents already made out to it stay as they are."
        confirmLabel="Archive"
        busy={busy.isBusy('archive')}
        onConfirm={() => busy.run('archive', async () => {
          try {
            await archive({ variables: { id: archiving.id } });
            setArchiving(null);
            await refetch();
          } catch (problem) {
            setError(describeApolloError(problem).message);
            setArchiving(null);
          }
        })}
      />
    </div>
  );
}
