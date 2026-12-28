'use client';

import { useEffect, useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useQuery } from '@/hooks/use-query';
import { useLazyQuery } from '@/hooks/use-lazy-query';
import { AlertTriangle, Building2, Mail, MapPin, Pencil, Phone, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { QueryErrorBanner } from '@/components/query-state';
import Link from 'next/link';
import { maskedMobile } from '@/lib/customer-display';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { CustomerLink } from '@/components/customers/customer-link';
import { EditCustomer } from '@/components/customers/edit-customer';
import { BillingNames } from '@/components/bill-to/billing-names';
import { ReasonPicker } from '@/components/reasons/reason-picker';

const GET_CUSTOMERS = gql`
  query Customers($search: String, $skip: Float, $take: Float) {
    customers(search: $search, skip: $skip, take: $take) { id name email phone mobile city state gstNo architect siteAddress canEdit }
  }
`;

const CREATE_CUSTOMER = gql`
  mutation CreateCustomer($input: CreateCustomerInput!) {
    createCustomer(input: $input) { id name }
  }
`;

const DUPLICATE_CANDIDATES = gql`
  query CustomerDuplicateCandidates($name: String, $email: String, $phone: String, $gstNo: String, $city: String) {
    customerDuplicateCandidates(name: $name, email: $email, phone: $phone, gstNo: $gstNo, city: $city)
  }
`;

export default function CustomersPage() {
  const [search, setSearch] = useState('');
  // Global search links here with ?search=… so the page opens on that record.
  useEffect(() => { const value = new URLSearchParams(window.location.search).get('search'); if (value) setSearch(value); }, []);
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({ name: '', email: '', phone: '', city: '', gstNo: '' });
  const [forceCreate, setForceCreate] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [role, setRole] = useState<string>('');
  const [page, setPage] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState('');
  const [billingFor, setBillingFor] = useState<string | null>(null);
  const pageSize = 24;
  const serverSearch = useDebouncedValue(search.trim(), 300);
  const { data, loading, error, refetch } = useQuery(GET_CUSTOMERS, { variables: { search: serverSearch || undefined, skip: page * pageSize, take: pageSize + 1 }, fetchPolicy: 'cache-and-network' });
  const [createCustomer, { loading: creating, error: createError }] = useMutation(CREATE_CUSTOMER);
  const [submitError, setSubmitError] = useState<Error | null>(null);
  const [probeDuplicates, { data: dupData }] = useLazyQuery(DUPLICATE_CANDIDATES, { fetchPolicy: 'network-only' });
  const customerPage = data?.customers || [];
  const customers = customerPage.slice(0, pageSize);
  const hasNext = customerPage.length > pageSize;

  useEffect(() => {
    try {
      const u = JSON.parse(localStorage.getItem('user') || 'null');
      setRole(u?.role || '');
    } catch {
      setRole('');
    }
  }, []);

  // Live duplicate probe — debounced when user fills in identity-strong fields.
  useEffect(() => {
    if (!showForm) return;
    const handle = setTimeout(() => {
      const hasSignal = formData.name.trim() || formData.phone.trim() || formData.email.trim() || formData.gstNo.trim();
      if (!hasSignal) return;
      probeDuplicates({
        variables: {
          name: formData.name || undefined,
          email: formData.email || undefined,
          phone: formData.phone || undefined,
          gstNo: formData.gstNo || undefined,
          city: formData.city || undefined,
        },
      });
    }, 350);
    return () => clearTimeout(handle);
  }, [formData, showForm, probeDuplicates]);

  const duplicates: any[] = useMemo(() => dupData?.customerDuplicateCandidates || [], [dupData]);
  // Phone, GST or email already used = the same customer. A same name only warns.
  const blocking = duplicates.filter((dup) => dup.blocking);
  const sameNames = duplicates.filter((dup) => !dup.blocking);
  const overrideReady = forceCreate && Boolean(overrideReason);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitError(null);
    if (blocking.length > 0 && !overrideReady) {
      setSubmitError(new Error(`This ${blocking[0].matchedOn?.includes('mobile') ? 'mobile' : blocking[0].matchedOn?.includes('gstNo') ? 'GST number' : 'email'} already belongs to ${blocking[0].name}. Use that customer${canForceCreate ? ', or tick "separate customer" and give a reason' : ''}.`));
      return;
    }
    try {
      const { data: result } = await createCustomer({ variables: { input: { ...formData, forceCreate: blocking.length && forceCreate ? true : undefined, overrideReason: blocking.length && forceCreate ? overrideReason : undefined } } });
      if (!result?.createCustomer) return;
      setShowForm(false);
      setFormData({ name: '', email: '', phone: '', city: '', gstNo: '' });
      setForceCreate(false);
      setOverrideReason('');
      await refetch();
    } catch (err) {
      setSubmitError(err as Error);
    }
  };

  // The same roles the server lets change a customer; dispatch only reads this page.
  const canEdit = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff'].includes(role);
  const canForceCreate = role === 'admin' || role === 'owner';
  // A half-filled new customer form is not lost to a link, Back or a closed tab without asking.
  useUnsavedChanges(showForm && Object.values(formData).some((value) => value.trim() !== ''), 'The new customer is not saved yet. Leave and lose what you typed?');

  return (
    <div className="stack-7 pb-10">
      <section className="mp-page-header">
        <div className="contents">
          <div className="min-w-0">
            <p className="mp-eyebrow">Customer master</p>
            <h1 className="mp-page-title">Architects, walk-ins and project buyers.</h1>
            <p className="mp-page-sub">Keep site address, contact, city and design-owner context ready for quote and dispatch.</p>
          </div>
          <Button onClick={() => setShowForm((value) => !value)}><Plus className="mr-2 h-4 w-4" /> {showForm ? 'Close' : 'Add customer'}</Button>
        </div>
      </section>

      <section className="mp-card rounded-r5 p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <Input type="search" aria-label="Search customers" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} placeholder="Search by customer, city, mobile..." className="h-[3.25rem] max-w-xl" />
          <p className="text-sm font-bold text-[#52525b]">Page {page + 1} · {customers.length} visible customers</p>
        </div>

        {showForm && (
          <form onSubmit={handleSubmit} className="mt-5 grid gap-3 rounded-r4 bg-white/65 p-4 md:grid-cols-4">
            <Field label="Name" required><Input placeholder="Customer name" value={formData.name} onChange={(event) => setFormData({ ...formData, name: event.target.value })} required /></Field>
            <Field label="Email"><Input placeholder="name@example.com" type="email" value={formData.email} onChange={(event) => setFormData({ ...formData, email: event.target.value })} /></Field>
            <Field label="Phone" required><Input placeholder="Mobile number" value={formData.phone} onChange={(event) => setFormData({ ...formData, phone: event.target.value })} required /></Field>
            <Field label="City"><Input placeholder="City" value={formData.city} onChange={(event) => setFormData({ ...formData, city: event.target.value })} /></Field>
            <Field label="GST number (optional)" className="md:col-span-3"><Input placeholder="15-character GSTIN" value={formData.gstNo} onChange={(event) => setFormData({ ...formData, gstNo: event.target.value })} /></Field>
            <Button type="submit" className="self-end" loading={creating} disabled={creating || (blocking.length > 0 && !overrideReady)}>{creating ? 'Saving…' : 'Save'}</Button>

            {blocking.length > 0 ? (
              <div role="alert" aria-live="polite" className="md:col-span-4 flex flex-col gap-2 rounded-2xl border border-amber-300 bg-amber-50/80 p-4 text-amber-900">
                <div className="flex items-start gap-2">
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4" />
                  <div className="flex-1">
                    <p className="text-sm font-bold">Already a customer</p>
                    <ul className="mt-2 stack-1.5 text-xs font-bold">
                      {blocking.map((dup) => (
                        <li key={dup.id} className="flex flex-wrap items-center gap-2">
                          <span className="text-[#18181b]">{dup.name}</span>
                          <span className="text-amber-800/80">· {dup.city || 'no city'} · {dup.maskedMobile || maskedMobile(dup.mobile) || 'no mobile'}</span>
                          <span className="rounded-full bg-white/70 px-2 py-0.5 text-xs uppercase tracking-wider">same {dup.matchedOn?.filter((m: string) => m !== 'name' && m !== 'name+city').map((m: string) => (m === 'gstNo' ? 'GST' : m)).join(', ')}</span>
                          <Link href={`/dashboard/quotes/new?customer=${encodeURIComponent(dup.id)}`} className="rounded-md bg-amber-900 px-2 py-0.5 text-white">Start a quote for them</Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
                {canForceCreate ? (
                  <div className="ml-6 flex flex-col gap-2 text-xs font-bold">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={forceCreate} onChange={(event) => { setForceCreate(event.target.checked); setOverrideReason(''); }} aria-label="Add as a separate customer" />
                      <span>This is a separate customer with the same details (owner/admin)</span>
                    </label>
                    {forceCreate ? <ReasonPicker className="font-normal" use="duplicate_customer" label="Why a separate customer?" onChange={setOverrideReason} /> : null}
                  </div>
                ) : (
                  <p className="ml-6 text-xs font-bold text-amber-800/80">Use the existing customer. Only owners/admins can add a separate customer with the same details.</p>
                )}
              </div>
            ) : null}

            {sameNames.length > 0 ? (
              <p className="md:col-span-4 rounded-2xl bg-[#f4f4f5] px-4 py-2.5 text-xs font-semibold text-[#52525b]">
                {sameNames.length === 1 ? 'Another customer' : `${sameNames.length} other customers`} with this name: {sameNames.map((dup) => [dup.name, dup.city, dup.maskedMobile].filter(Boolean).join(' · ')).join('; ')}. A different mobile means a different customer, so you can save.
              </p>
            ) : null}

            {(submitError || createError) ? (
              <div className="md:col-span-4">
                <QueryErrorBanner error={(submitError as any) || createError!} />
              </div>
            ) : null}
          </form>
        )}
      </section>

      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      {/* Above the list: a renamed customer can drop out of the current search. */}
      {savedNotice ? <p role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-800">{savedNotice}</p> : null}

      <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {loading && !data ? <div role="status" aria-label="Loading customers" className="col-span-full grid gap-5 md:grid-cols-2 xl:grid-cols-3"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div> : null}
        {!loading && !error && !customers.length ? <EmptyState icon={Building2} className="col-span-full" title={search ? 'No customers match this search' : 'No customers yet'} description={search ? 'Check the spelling, or search by mobile number or city.' : 'Add the first customer with the button above.'} /> : null}
        {!(loading && !data) && customers.map((customer: any) => (
          <article key={customer.id} className="mp-card rounded-r5 p-5 transition hover:-translate-y-1 hover:shadow-2xl">
            <div className="flex items-start gap-4">
              <div className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-[#18181b] text-lg font-black text-[#ffffff]"><Building2 className="h-6 w-6" /></div>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-xl font-semibold text-[#18181b]"><CustomerLink id={customer.id} name={customer.name} /></h2>
                <p className="mt-1 truncate text-sm font-bold text-[#52525b]">{customer.architect || 'Retail customer'}</p>
              </div>
              {canEdit && customer.canEdit && editingId !== customer.id ? <Button type="button" size="sm" variant="outline" aria-label={`Edit ${customer.name}`} disabled={editingId !== null} onClick={() => { setEditingId(customer.id); setSavedNotice(''); }}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit</Button> : null}
            </div>
            {editingId === customer.id ? <EditCustomer customer={customer} onCancel={() => setEditingId(null)} onSaved={async (name) => { setEditingId(null); setSavedNotice(`${name}: details saved.`); await refetch(); }} /> : <div className="mt-5 stack-3 text-sm font-semibold text-[#27272a]">
              {(customer.phone || customer.mobile) && <p className="flex items-center gap-3"><Phone className="h-4 w-4 text-[#2563eb]" />{customer.phone || customer.mobile}</p>}
              {customer.email && <p className="flex items-center gap-3"><Mail className="h-4 w-4 text-[#2563eb]" />{customer.email}</p>}
              {(customer.city || customer.siteAddress) && <p className="flex items-start gap-3"><MapPin className="mt-0.5 h-4 w-4 text-[#2563eb]" />{[customer.siteAddress, customer.city].filter(Boolean).join(', ')}</p>}
            </div>}
            <div className="mt-4 border-t border-[var(--line)] pt-3">
              {billingFor === customer.id
                ? <BillingNames customer={customer} />
                : null}
              <button type="button" onClick={() => setBillingFor((current) => current === customer.id ? null : customer.id)} aria-expanded={billingFor === customer.id} className="mt-2 text-xs font-semibold text-[var(--brand-700)] hover:underline">
                {billingFor === customer.id ? 'Close billing names' : 'Billing names (company, GSTIN)'}
              </button>
            </div>
          </article>
        ))}
      </section>
      <div className="flex items-center justify-between">
        <Button type="button" variant="outline" disabled={page === 0 || loading} onClick={() => setPage((value) => Math.max(0, value - 1))}>Previous</Button>
        <span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">Customer page {page + 1}</span>
        <Button type="button" variant="outline" disabled={!hasNext || loading} onClick={() => setPage((value) => value + 1)}>Next</Button>
      </div>
    </div>
  );
}
