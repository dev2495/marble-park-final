'use client';

import { useState } from 'react';
import { gql, useMutation } from '@apollo/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeApolloError } from '@/lib/apollo-errors';

const UPDATE_CUSTOMER = gql`
  mutation UpdateCustomer($id: ID!, $input: UpdateCustomerInput!) {
    updateCustomer(id: $id, input: $input) { id name email phone mobile city gstNo siteAddress }
  }
`;

type Form = { name: string; phone: string; email: string; city: string; address: string; gstNo: string };

/** Correct a customer's name, number and other contact details in place on their card. */
export function EditCustomer({ customer, onSaved, onCancel }: { customer: any; onSaved: (name: string) => void; onCancel: () => void }) {
  const [saved] = useState<Form>({
    name: customer.name || '', phone: customer.phone || customer.mobile || '', email: customer.email || '',
    city: customer.city || '', address: customer.siteAddress || '', gstNo: customer.gstNo || '',
  });
  const [form, setForm] = useState<Form>(saved);
  const [error, setError] = useState<string | null>(null);
  const [update, { loading }] = useMutation(UPDATE_CUSTOMER);
  // Only what was changed is sent: two customers allowed to share a mobile can still have their names corrected.
  const changes = Object.fromEntries((Object.keys(form) as Array<keyof Form>).filter((key) => form[key].trim() !== saved[key].trim()).map((key) => [key, form[key].trim()]));
  const changed = Object.keys(changes).length > 0;
  useUnsavedChanges(changed, 'The customer changes are not saved yet. Leave and lose what you typed?');
  const set = (key: keyof Form) => (event: React.ChangeEvent<HTMLInputElement>) => setForm((current) => ({ ...current, [key]: event.target.value }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading || !changed) return;
    setError(null);
    if (!form.name.trim() || !form.phone.trim()) { setError('Enter the name and mobile number.'); return; }
    try {
      const { errors } = await update({ variables: { id: customer.id, input: changes } });
      if (errors?.length) { setError(errors.map((row) => row.message).join(' • ')); return; }
      onSaved(form.name.trim());
    } catch (problem) {
      setError(describeApolloError(problem).message);
    }
  };

  return (
    <form onSubmit={submit} aria-label={`Edit ${customer.name}`} className="mt-5 space-y-3">
      <Field label="Name" required><Input value={form.name} onChange={set('name')} maxLength={160} required autoFocus /></Field>
      <Field label="Phone" required><Input type="tel" value={form.phone} onChange={set('phone')} maxLength={24} required /></Field>
      <Field label="Email"><Input type="email" value={form.email} onChange={set('email')} /></Field>
      <Field label="Site address"><Input value={form.address} onChange={set('address')} maxLength={500} /></Field>
      <Field label="City"><Input value={form.city} onChange={set('city')} /></Field>
      <Field label="GST number"><Input value={form.gstNo} onChange={set('gstNo')} /></Field>
      {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-800">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={loading} disabled={loading || !changed}>{loading ? 'Saving…' : 'Save changes'}</Button>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
