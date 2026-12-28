'use client';

import { NO_PRICE_RIGHT, useCanPrice } from '@/hooks/use-can-price';
import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ImagePlus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { ProductImageFrame } from '@/components/product-image-frame';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { UPLOAD_IMAGE_ASSET, uploadCompressedImage } from '@/lib/image-upload';
import { serverMessage } from '@/lib/server-errors';
import { ask } from '@/components/ui/ask';

const SAVE = gql`mutation SaveStoneItem($input: StoneItemInput!) { saveStoneItem(input: $input) }`;
const VENDORS = gql`query StoneVendors { vendors(status: "active", take: 500) }`;

export const STONE_KINDS = [['granite', 'Granite'], ['marble', 'Marble'], ['quartz', 'Quartz'], ['kota', 'Kota'], ['other', 'Other stone']] as const;
const FINISHES = ['Polished', 'Honed', 'Leather', 'Flamed', 'Lapato', 'Natural'];
const CATEGORY: Record<string, string> = { granite: 'Granite', marble: 'Marble', quartz: 'Quartz', kota: 'Kota', other: 'Stone' };

type Form = {
  id?: string; name: string; sku: string; stoneType: string; category: string; colour: string; finish: string; thicknessMm: string; vendorId: string; imageUrl: string;
  mrp: string; rate: string; lowestRate: string; hsnCode: string; weightKg: string; status: string; updatedAt?: string;
};
const text = (value: unknown) => (value == null ? '' : String(value));
const blank: Form = { name: '', sku: '', stoneType: 'granite', category: 'Granite', colour: '', finish: 'Polished', thicknessMm: '', vendorId: '', imageUrl: '', mrp: '', rate: '', lowestRate: '', hsnCode: '', weightKg: '', status: 'active' };
const photoUrls = (media: any): string[] => (Array.isArray(media?.gallery) ? media.gallery : []).map((entry: any) => (typeof entry === 'string' ? entry : entry?.url)).filter(Boolean);
export const stonePhoto = (media: any): string => media?.primaryUrl || photoUrls(media)[0] || media?.thumbnailUrl || '';
const fromItem = (item: any): Form => ({
  id: item.id, name: item.name, sku: item.sku, stoneType: item.stoneType || 'other', category: item.category, colour: item.colour, finish: item.finish || '', thicknessMm: text(item.thicknessMm), vendorId: item.vendorId || '', imageUrl: stonePhoto(item.media),
  mrp: text(item.mrp), rate: text(item.rate), lowestRate: text(item.lowestRate), hsnCode: item.hsnCode, weightKg: text(item.weightKg), status: item.status, updatedAt: item.updatedAt,
});

/** Add or edit one stone item. Rates are per sq ft; there is no box, piece or unit to fill in. */
export function StoneForm({ item, onClose, onSaved }: { item: any | null; onClose: () => void; onSaved: (saved: any, isNew: boolean) => void }) {
  const start = item ? fromItem(item) : blank;
  const [form, setForm] = useState<Form>(start);
  const [reason, setReason] = useState('');
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState('');
  const { data } = useQuery(VENDORS, { fetchPolicy: 'cache-first' });
  const [save] = useMutation(SAVE);
  const [upload] = useMutation(UPLOAD_IMAGE_ASSET);
  const busy = useBusyAction();
  const canPrice = useCanPrice();
  const dirty = JSON.stringify(form) !== JSON.stringify(start);
  useUnsavedChanges(dirty, 'This stone is not saved yet. Leave without saving?');
  const set = (patch: Partial<Form>) => { setForm((current) => ({ ...current, ...patch })); setError(''); };
  const vendors: any[] = data?.vendors || [];
  const otherPhotos = photoUrls(item?.media).filter((url) => url !== start.imageUrl).length;
  const priceChanged = Boolean(item) && Number(form.mrp) !== Number(item.mrp);
  const wrong = {
    name: form.name.trim().length < 2 ? 'Write the name.' : '',
    mrp: canPrice && !(Number(form.mrp) > 0) ? 'Write the MRP per sq ft.' : '',
    rate: form.rate && !(Number(form.rate) > 0) ? 'Write a rate above zero, or leave it empty.' : '',
    lowest: form.lowestRate && Number(form.lowestRate) > Number(form.rate || form.mrp) ? 'The lowest rate cannot be above the usual rate.' : '',
    reason: priceChanged && !reason ? 'Choose why the MRP changed.' : '',
  };
  const first = Object.values(wrong).find(Boolean);
  const number = (value: string) => (value.trim() === '' ? null : Number(value));

  const pickPhoto = (file?: File) => file && busy.run('photo', async () => {
    try { set({ imageUrl: (await uploadCompressedImage(upload as any, file, form.name || 'stone', 'product-image')).url }); }
    catch (caught: any) { setError(caught?.message || 'The photo could not be saved. Try again.'); }
  });
  const submit = () => busy.run('save', async () => {
    setAsked(true);
    if (first) { setError(first); return; }
    try {
      const result = await save({ variables: { input: {
        id: form.id, name: form.name.trim(), sku: form.sku.trim() || undefined, stoneType: form.stoneType, category: form.category.trim(), colour: form.colour.trim(), finish: form.finish.trim(), thicknessMm: number(form.thicknessMm), vendorId: form.vendorId || null, imageUrl: form.imageUrl === start.imageUrl ? undefined : form.imageUrl || null,
        ...(canPrice ? { mrp: Number(form.mrp), rate: number(form.rate), lowestRate: number(form.lowestRate) } : {}), hsnCode: form.hsnCode.trim(), weightKg: number(form.weightKg), status: form.status, reason: reason || undefined, expectedUpdatedAt: form.updatedAt,
      } } });
      onSaved(result.data?.saveStoneItem, !form.id);
    } catch (caught: any) { setError(serverMessage(caught, 'Could not save. Try again.')); }
  });
  const close = async () => { if (!busy.busyKey && (!dirty || await ask({ title: 'Close without saving this stone?', confirmLabel: 'Close without saving', cancelLabel: 'Keep editing', tone: 'danger' }))) onClose(); };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-2xl">
        <form noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }} className="stack-5">
          <DialogHeader>
            <DialogTitle>{item ? `Edit ${item.name}` : 'Add stone'}</DialogTitle>
            <DialogDescription>Sold and counted in sq ft with two decimals. Slab sizes are entered when the stone arrives.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" required error={asked ? wrong.name || undefined : undefined} className="sm:col-span-2"><Input data-autofocus className="h-11" maxLength={120} value={form.name} placeholder="Black galaxy" onChange={(event) => set({ name: event.target.value })} /></Field>
            <Field label="Kind" required>
              <select className="h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]" value={form.stoneType} onChange={(event) => set({ stoneType: event.target.value, ...(form.category === CATEGORY[form.stoneType] ? { category: CATEGORY[event.target.value] } : {}) })}>
                {STONE_KINDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            <Field label="Category" hint="Used in lists and reports."><Input className="h-11" maxLength={60} list="stone-categories" value={form.category} onChange={(event) => set({ category: event.target.value })} /></Field>
            <datalist id="stone-categories">{Object.values(CATEGORY).map((value) => <option key={value} value={value} />)}</datalist>
            <Field label="Colour"><Input className="h-11" maxLength={40} value={form.colour} placeholder="Black" onChange={(event) => set({ colour: event.target.value })} /></Field>
            <Field label="Finish"><Input className="h-11" maxLength={40} list="stone-finishes" value={form.finish} onChange={(event) => set({ finish: event.target.value })} /></Field>
            <datalist id="stone-finishes">{FINISHES.map((value) => <option key={value} value={value} />)}</datalist>
            <Field label="Thickness (mm)"><Input className="h-11" type="number" min="0" step="any" inputMode="decimal" value={form.thicknessMm} placeholder="18" onChange={(event) => set({ thicknessMm: event.target.value })} /></Field>
            <div className="stack-1.5"><p className="mp-field-label">Supplier</p>
              <SearchableSelect value={form.vendorId} onValueChange={(vendorId) => set({ vendorId })} options={[{ value: '', label: 'Not chosen' }, ...vendors.map((row) => ({ value: row.id, label: row.name }))]} placeholder="Not chosen" searchPlaceholder="Search supplier" />
            </div>
          </div>
          <fieldset disabled={!canPrice} className="stack-3 border-t border-[var(--line)] pt-4">
            <legend className="float-left mb-3 w-full text-sm font-semibold text-[var(--ink)]">Rates per sq ft</legend>
            {canPrice ? null : <p className="clear-both text-sm text-[var(--ink-3)]">{NO_PRICE_RIGHT}</p>}
            <div className="clear-both grid gap-4 sm:grid-cols-3">
              <Field label="MRP ₹" required error={asked ? wrong.mrp || undefined : undefined}><Input className="h-11" type="number" min="0" step="0.01" inputMode="decimal" value={form.mrp} onChange={(event) => set({ mrp: event.target.value })} /></Field>
              <Field label="Usual rate ₹" hint="Empty means the MRP." error={wrong.rate || undefined}><Input className="h-11" type="number" min="0" step="0.01" inputMode="decimal" value={form.rate} onChange={(event) => set({ rate: event.target.value })} /></Field>
              <Field label="Lowest rate ₹" hint="Below this the owner approves." error={wrong.lowest || undefined}><Input className="h-11" type="number" min="0" step="0.01" inputMode="decimal" value={form.lowestRate} onChange={(event) => set({ lowestRate: event.target.value })} /></Field>
            </div>
            {priceChanged ? <ReasonPicker use="price_change" label="Why did the MRP change?" error={asked ? wrong.reason || undefined : undefined} onChange={setReason} /> : null}
          </fieldset>
          <div className="grid gap-4 border-t border-[var(--line)] pt-4 sm:grid-cols-3">
            <Field label="HSN code"><Input className="h-11" maxLength={12} value={form.hsnCode} placeholder="6802" onChange={(event) => set({ hsnCode: event.target.value })} /></Field>
            <Field label="Weight per sq ft (kg)" hint="Left empty, it is estimated from the thickness."><Input className="h-11" type="number" min="0" step="any" inputMode="decimal" value={form.weightKg} onChange={(event) => set({ weightKg: event.target.value })} /></Field>
            <Field label="Item code" hint={item ? 'Cannot be changed.' : 'Left empty, one is made from the name.'}><Input className="h-11 uppercase" maxLength={32} disabled={Boolean(item)} value={form.sku} onChange={(event) => set({ sku: event.target.value })} /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-[var(--line)] pt-4">
            <ProductImageFrame src={form.imageUrl} alt={form.name || 'Stone photo'} className="h-20 w-20 rounded-lg" />
            <label className="relative inline-flex min-h-11 cursor-pointer items-center rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-4 text-sm font-medium text-[var(--ink)] focus-within:ring-2 focus-within:ring-[var(--focus)]">
              <ImagePlus className="mr-2 h-4 w-4" aria-hidden="true" />{busy.isBusy('photo') ? 'Saving photo…' : form.imageUrl ? 'Change photo' : 'Add photo'}
              <input type="file" accept="image/*" className="absolute inset-0 cursor-pointer opacity-0" aria-label="Choose a photo of the stone" disabled={Boolean(busy.busyKey)} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void pickPhoto(file); }} />
            </label>
            {form.imageUrl ? <Button type="button" variant="ghost" className="h-11" onClick={() => set({ imageUrl: '' })}><Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />Remove photo</Button> : null}
            {otherPhotos ? <p className="text-[13px] text-[var(--ink-4)]">{otherPhotos === 1 ? '1 more photo is kept.' : `${otherPhotos} more photos are kept.`}{!form.imageUrl && start.imageUrl ? ' The next one becomes the main photo.' : ''}</p> : null}
            {item ? <label className="ml-auto flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-[var(--ink-2)]"><input type="checkbox" className="h-5 w-5 accent-[var(--brand-600)]" checked={form.status === 'active'} onChange={(event) => set({ status: event.target.checked ? 'active' : 'inactive' })} />In use</label> : null}
          </div>
          {error ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-4 py-3 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" disabled={Boolean(busy.busyKey)} onClick={close}>Cancel</Button>
            <Button type="submit" className="h-11" loading={busy.isBusy('save')} disabled={busy.isBusy('photo')}>{item ? 'Save changes' : 'Add stone'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
