'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { Building2, Check, Lock, Plus, UserRound } from 'lucide-react';
import { documentParty, gstinStateCode, normalizeBillTo, STATE_CODES, type BillToParty } from '@marble-park/pricing-contract/document-party';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { describeApolloError } from '@/lib/apollo-errors';

export const CUSTOMER_BILLING_PROFILES = gql`
  query CustomerBillingProfiles($customerId: ID!, $includeArchived: Boolean) {
    customerBillingProfiles(customerId: $customerId, includeArchived: $includeArchived)
  }
`;

export const SAVE_CUSTOMER_BILLING_PROFILE = gql`
  mutation SaveCustomerBillingProfile($input: CustomerBillingProfileInput!) {
    saveCustomerBillingProfile(input: $input)
  }
`;

/** The bill-to a document stores: null = the customer's own name. */
export type BillToValue = BillToParty | null;

export type BillToCustomer = { id: string; name?: string | null; mobile?: string | null; phone?: string | null; gstNo?: string | null; siteAddress?: string | null; city?: string | null; state?: string | null };

/** What the API takes in a `billTo: String` field. */
export function billToInput(value: BillToValue | undefined): string | null {
  return value && value.name ? JSON.stringify(value) : null;
}

/** A saved billing name as the copy a document keeps. */
export function profileToBillTo(profile: any): BillToParty {
  return {
    profileId: profile.id,
    name: profile.name,
    gstin: profile.gstin || null,
    address: profile.address || '',
    city: profile.city || '',
    state: profile.state || null,
    stateCode: profile.stateCode || gstinStateCode(profile.gstin) || null,
  };
}

/** The bill-to stored on a quote or order (JSON or object) as a picker value. */
export function billToFromDocument(raw: unknown): BillToValue {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && (parsed as any).name ? (parsed as BillToParty) : null;
  } catch {
    return null;
  }
}

const STATES = Array.from(new Set(Object.values(STATE_CODES))).sort();
const EMPTY_FORM = { name: '', gstin: '', address: '', city: '', state: '' };

export interface BillToPickerProps {
  customer: BillToCustomer | null | undefined;
  value: BillToValue;
  onChange: (next: BillToValue) => void;
  disabled?: boolean;
  /** Shown instead of the controls when the bill-to can no longer be changed here. */
  lockedReason?: string | null;
  /**
   * A NEW document only: when the customer has a default billing name and nothing is chosen yet,
   * choose it, with a note and a one-click way back to the customer's own name. Never set this
   * for an existing document: its bill-to must not change without the user doing it.
   */
  preselectDefault?: boolean;
}

/**
 * Who a quote or order is made out to. By default the customer's own name; "Bill in another
 * name" picks a saved billing name of this customer (usually their company) or adds one, which
 * is saved on the customer for next time. The customer stays the contact person.
 */
export function BillToPicker({ customer, value, onChange, disabled = false, lockedReason, preselectDefault = false }: BillToPickerProps) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const customerId = customer?.id || '';
  const { data, loading, refetch } = useQuery(CUSTOMER_BILLING_PROFILES, { variables: { customerId }, skip: !customerId, fetchPolicy: 'cache-and-network' });
  const [saveProfile, { loading: saving }] = useMutation(SAVE_CUSTOMER_BILLING_PROFILE);
  const profiles: any[] = useMemo(() => data?.customerBillingProfiles || [], [data]);
  const party = documentParty({ billTo: value }, customer || {});
  const otherName = Boolean(value && value.name && party.isOtherName);
  const locked = Boolean(lockedReason) || disabled;
  const gstinState = gstinStateCode(form.gstin) ? STATE_CODES[gstinStateCode(form.gstin) as string] : null;
  // The default billing name is chosen once per customer on a new document; going back to the customer sticks.
  const preselectedFor = useRef<string | null>(null);
  const defaultProfile = profiles.find((profile) => profile.isDefault && !profile.archivedAt) || null;
  useEffect(() => {
    if (!preselectDefault || !customerId || locked || preselectedFor.current === customerId) return;
    if (value && value.name) { preselectedFor.current = customerId; return; }
    if (!data) return;
    preselectedFor.current = customerId;
    if (defaultProfile) onChange(profileToBillTo(defaultProfile));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectDefault, customerId, data, defaultProfile?.id, locked]);
  const showingDefault = Boolean(preselectDefault && defaultProfile && value?.profileId === defaultProfile.id);

  const pick = (next: BillToValue) => { onChange(next); setOpen(false); setAdding(false); };

  const addProfile = async () => {
    setFormError(null);
    try {
      normalizeBillTo({ name: form.name, gstin: form.gstin, address: form.address, city: form.city, state: form.state });
    } catch (error: any) {
      setFormError(error?.message || 'Check the billing name.');
      return;
    }
    if (!form.name.trim()) { setFormError('Enter the billing name (at least 2 letters).'); return; }
    try {
      const result = await saveProfile({ variables: { input: { customerId, name: form.name, gstin: form.gstin || null, address: form.address || null, city: form.city || null, state: gstinState ? null : form.state || null } } });
      const saved = result.data?.saveCustomerBillingProfile;
      await refetch();
      setForm(EMPTY_FORM);
      if (saved) pick(profileToBillTo(saved));
    } catch (error) {
      setFormError(describeApolloError(error).message);
    }
  };

  if (!customer) return null;

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3" data-testid="bill-to-picker">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--ink-4)]">Bill to</p>
          <p className="mt-0.5 break-words text-sm font-bold text-[var(--ink)]">
            {party.billTo.name}{otherName ? null : <span className="font-semibold text-[var(--ink-4)]"> (customer)</span>}
          </p>
          {otherName ? (
            <>
              {party.billTo.gstin ? <p className="text-xs text-[var(--ink-3)]">GSTIN {party.billTo.gstin}{party.billTo.state ? ` · ${party.billTo.state}` : ''}</p> : party.billTo.state ? <p className="text-xs text-[var(--ink-3)]">{party.billTo.state}</p> : null}
              <p className="text-xs text-[var(--ink-3)]">Kind attn: {[party.contact.name, party.contact.mobile].filter(Boolean).join(' · ')}</p>
            </>
          ) : null}
        </div>
        {!locked ? (
          <Button type="button" size="sm" variant="outline" onClick={() => { setOpen((v) => !v); setAdding(false); setFormError(null); }} aria-expanded={open}>
            <Building2 className="mr-1.5 h-3.5 w-3.5" />{otherName ? 'Change' : 'Bill in another name'}
          </Button>
        ) : null}
      </div>
      {lockedReason ? <p className="mt-2 flex items-start gap-1.5 text-xs font-semibold text-[var(--ink-3)]"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />{lockedReason}</p> : null}
      {showingDefault && !locked ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-[var(--ink-3)]" data-testid="bill-to-default-note">
          <span className="rounded-full bg-[var(--bg-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--ink-3)]">Default billing name</span>
          <span>Chosen because it is this customer&apos;s default.</span>
          <button type="button" onClick={() => pick(null)} className="font-bold text-[var(--brand-700)] underline-offset-2 hover:underline">Bill to {customer?.name || 'the customer'} instead</button>
        </p>
      ) : null}

      {open && !locked ? (
        <div className="mt-3 stack-2 border-t border-[var(--line)] pt-3">
          <ul className="stack-1" role="listbox" aria-label="Billing names">
            <li>
              <button type="button" role="option" aria-selected={!otherName} onClick={() => pick(null)} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-[var(--bg-soft)]">
                <UserRound className="h-4 w-4 shrink-0 text-[var(--ink-4)]" />
                <span className="min-w-0 flex-1 truncate font-semibold text-[var(--ink)]">{customer.name || 'Customer'} <span className="font-normal text-[var(--ink-4)]">(customer&apos;s own name)</span></span>
                {!otherName ? <Check className="h-4 w-4 text-[var(--brand-700)]" /> : null}
              </button>
            </li>
            {profiles.map((profile) => {
              const selected = Boolean(value?.profileId && value.profileId === profile.id);
              return (
                <li key={profile.id}>
                  <button type="button" role="option" aria-selected={selected} onClick={() => pick(profileToBillTo(profile))} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-[var(--bg-soft)]">
                    <Building2 className="h-4 w-4 shrink-0 text-[var(--ink-4)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-[var(--ink)]">{profile.name}{profile.isDefault ? <span className="ml-2 rounded-full bg-[var(--bg-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--ink-3)]">Default</span> : null}</span>
                      <span className="block truncate text-xs text-[var(--ink-4)]">{[profile.gstin ? `GSTIN ${profile.gstin}` : '', profile.city, profile.state].filter(Boolean).join(' · ') || 'No GSTIN'}</span>
                    </span>
                    {selected ? <Check className="h-4 w-4 text-[var(--brand-700)]" /> : null}
                  </button>
                </li>
              );
            })}
            {loading && !profiles.length ? <li className="px-2 py-1 text-xs text-[var(--ink-4)]">Loading saved names…</li> : null}
          </ul>
          {!adding ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(true)}><Plus className="mr-1.5 h-3.5 w-3.5" />Add a billing name</Button>
          ) : (
            <div className="grid gap-2 rounded-lg bg-[var(--bg-soft)] p-3">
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
              {formError ? <p role="alert" className="text-xs font-semibold text-rose-700 sm:col-span-2">{formError}</p> : null}
              <div className="flex justify-end gap-2 sm:col-span-2">
                <Button type="button" size="sm" variant="outline" onClick={() => { setAdding(false); setFormError(null); }}>Cancel</Button>
                <Button type="button" size="sm" loading={saving} disabled={saving || form.name.trim().length < 2} onClick={addProfile}>Save and use</Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
