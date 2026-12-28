'use client';

import { ProductChoice } from '@/components/product-choice';
import { useEffect, useRef, useState } from 'react';
import { isStone } from '@/lib/stone';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ArrowLeft, Camera, CheckCircle2, Plus, PlusCircle, Search, Trash2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ProductImageFrame } from '@/components/product-image-frame';
import { QueryErrorBanner } from '@/components/query-state';
import { PhysicalQrScanner } from '@/components/physical-qr-scanner';
import { ScanProductSelector } from '@/components/scan-product-selector';
import { CustomerPicker } from '@/components/quick-add/quick-add';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { tilePriceBasis, tilePriceUom, tilePricingCoverage, tileStockUnitGeometry } from '@/lib/tile-rate';

const DATA = gql`query LeadIntake($search: String) {
  products(search: $search, take: 50) { id sku internalCode name category brand finish dimensions unit baseUom purchaseUom salesUom piecesPerPack coveragePerPack defaultMrpInclusive defaultNrpInclusive priceRateBasis priceUom media }
}`;
const CREATE_LEAD = gql`mutation CreateLead($input: CreateLeadInput!) { createLead(input: $input) { id title stage } }`;
const PRODUCTS_BY_IDS = gql`query LeadPreloadProducts($ids:[ID!]!){productsByIds(ids:$ids){id sku internalCode name category brand finish dimensions unit baseUom purchaseUom salesUom piecesPerPack coveragePerPack defaultMrpInclusive defaultNrpInclusive priceRateBasis priceUom media}}`;
const SCAN = gql`mutation LeadScanLabel($labelCode:String!,$input:InternalLabelScanInput){scanInternalLabel(labelCode:$labelCode,input:$input)}`;

function image(media: any) {
  return media?.primaryUrl || media?.imageUrl || media?.primary || media?.gallery?.[0]?.url || media?.gallery?.[0] || '/catalogue-art/faucet.svg';
}

export default function NewLeadPage() {
  const router = useRouter();
  const [user, setUser] = useState<any>(null);
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  // Room that new rows go into. The same code may be in several rooms, once per room.
  const [targetRoom, setTargetRoom] = useState('General Selection');
  const [roomNotice, setRoomNotice] = useState('');
  // Rows whose quantity box was empty when the lead was saved.
  const [missing, setMissing] = useState<string[]>([]);
  const sameRoom = (a: unknown, b: unknown) => String(a || 'General Selection').trim().toLowerCase() === String(b || 'General Selection').trim().toLowerCase();
  const roomNames = Array.from(new Map(rows.map((row) => [String(row.area || 'General Selection').trim().toLowerCase(), String(row.area || 'General Selection').trim()])).values());
  const [preloadIds,setPreloadIds]=useState<string[]>([]);
  const [scanOpen,setScanOpen]=useState(false);
  const [scanMessage,setScanMessage]=useState('');
  const [scanResult,setScanResult]=useState<any>(null);
  const [scanPayload,setScanPayload]=useState('');
  const preloaded=useRef(false);
  // Customers are searched (name, mobile, city) instead of listed, and shown with their mobile.
  const [pickedCustomer, setPickedCustomer] = useState<any>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [form, setForm] = useState({ customerId: '', title: '', source: 'Walk-in', expectedValue: '0', notes: '', nextActionAt: '', intentNotes: '' });
  const { data, error: dataError } = useQuery(DATA, { variables: { search: search || undefined }, fetchPolicy: 'cache-and-network' });
  const {data:preloadData,error:preloadError}=useQuery(PRODUCTS_BY_IDS,{variables:{ids:preloadIds},skip:!preloadIds.length});
  const [scan,scanState]=useMutation(SCAN);
  const [saved, setSaved] = useState(false);
  const [createLead, { loading, error }] = useMutation(CREATE_LEAD, { onCompleted: (result) => { setSaved(true); router.push(`/dashboard/leads/${result.createLead.id}`); } });
  // Warn before a half-filled lead and its selection are lost to Back, a link or a closed tab.
  useUnsavedChanges(!saved && !loading && (rows.length > 0 || Boolean(form.title.trim() || form.notes.trim() || form.intentNotes.trim() || form.customerId)), 'This lead has details that are not saved. Leave and lose them?');
  useEffect(() => { try { setUser(JSON.parse(localStorage.getItem('user') || 'null')); } catch { setUser(null); } const params=new URLSearchParams(window.location.search);const ids=(params.get('products')||params.get('product')||'').split(',').map((id)=>id.trim()).filter(Boolean);setPreloadIds(Array.from(new Set(ids)).slice(0,250)); }, []);
  // The effect below runs once per loaded product list; it calls this render's addProduct through a ref.
  const addProductRef = useRef<(product: any) => void>(() => undefined);
  addProductRef.current = addProduct;
  useEffect(()=>{const products=preloadData?.productsByIds||[];if(!products.length||preloaded.current)return;preloaded.current=true;products.forEach((product: any)=>addProductRef.current(product));setScanMessage(`${products.length} selected item${products.length===1?'':'s'} added from the scan.`);},[preloadData?.productsByIds]);

  function addProduct(product: any) {
    const isTile = String(product.category || '').toLowerCase() === 'tiles';
    const pricingUom = isTile ? tilePriceUom(product.priceUom) : product.priceUom || product.salesUom || product.unit || 'PC';
    const rateBasis = isTile ? tilePriceBasis(pricingUom) : String(product.priceRateBasis || (String(product.priceUom || product.salesUom || product.unit || 'PC').toUpperCase() === 'PC' ? 'PIECE' : 'BOX')).toUpperCase();
    const geometry = isTile ? tileStockUnitGeometry(product) : { piecesPerUnit: Number(product.piecesPerPack || 1), coveragePerUnitSqFt: Number(product.coveragePerPack || 0) };
    const coverage = isTile ? tilePricingCoverage(geometry.coveragePerUnitSqFt, pricingUom) : geometry.coveragePerUnitSqFt;
    // Stone is asked for in sq ft with two decimals; it is never rounded up to boxes.
    const areaPriced = rateBasis === 'AREA' && coverage > 0 && !isStone(product);
    const qty = isTile && areaPriced ? 0 : 1;
    const roomName = rows.find((row) => sameRoom(row.area, targetRoom))?.area || targetRoom.trim() || 'General Selection';
    if (rows.some((row) => row.productId === product.id && sameRoom(row.area, roomName))) {
      setRoomNotice(`${product.internalCode || product.sku} is already in ${roomName}. Change its quantity there, or pick another room in "Add to room" first.`);
      setSearch('');
      return;
    }
    setRoomNotice('');
    setRows((current) => current.some((row)=>row.productId===product.id && sameRoom(row.area, roomName)) ? current : [...current, { key: `${product.id}-${Date.now()}`, productId: product.id, sku: product.sku, internalCode: product.internalCode, name: product.name, category: product.category, brand: product.brand, finish: product.finish, dimensions: product.dimensions, qty, ...(isStone(product) ? { baseUom: product.baseUom } : {}), unit: product.purchaseUom || product.unit || 'PC', inventoryUom: product.purchaseUom || product.unit || 'PC', pricingUom, rateBasis, coveragePerPack: geometry.coveragePerUnitSqFt, pricingCoveragePerPack: coverage, piecesPerPack: geometry.piecesPerUnit, requestedArea: 0, requestedPieces: isTile && rateBasis === 'PIECE' ? geometry.piecesPerUnit : 0, wastagePercent: 0, price: Number(product.defaultNrpInclusive || 0), mrpInclusive: product.defaultMrpInclusive == null ? null : Number(product.defaultMrpInclusive), nrpInclusive: product.defaultNrpInclusive == null ? null : Number(product.defaultNrpInclusive), area: roomName, media: product.media, quoteImage: '' }]);
    setSearch('');
  }
  async function scanToIntent(payload:string){setScanMessage('');setScanResult(null);setScanPayload(payload);const response=await scan({variables:{labelCode:payload,input:{action:'lead_intent_lookup',metadata:{surface:'lead_intake'}}}});const result=response.data?.scanInternalLabel;if(result?.result!=='success'||!result?.label?.product){setScanMessage(`Scan blocked: ${result?.message || 'No active production label matched this code.'} The intent was not changed.`);return;}setScanResult(result);}
  async function addScannedProducts(products:any[]){if(!scanPayload||!products.length)return;await scan({variables:{labelCode:scanPayload,input:{action:'lead_intent_similar_select',metadata:{surface:'lead_intake',selectedProductIds:products.map((product)=>product.id)}}}});products.forEach(addProduct);setScanMessage(`${products.length} selected item${products.length===1?'':'s'} added to this intent.`);setScanResult(null);}

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const seen = new Set<string>();
    for (const row of rows) {
      const key = `${row.productId}::${String(row.area || 'General Selection').trim().toLowerCase()}`;
      if (seen.has(key)) { setRoomNotice(`${row.internalCode || row.sku} is listed twice in ${row.area}. Combine the two quantities into one row for that room.`); return; }
      seen.add(key);
    }
    // A row without its sq ft or quantity is asked for; it is never left out of the lead.
    const empty = rows.filter((row) => !(Number(row.qty) > 0));
    if (empty.length) {
      setRoomNotice('');
      setMissing(empty.map((row) => row.key));
      const box = document.getElementById(`lead-qty-${empty[0].key}`);
      box?.scrollIntoView({ block: 'center' });
      box?.focus({ preventScroll: true });
      return;
    }
    await createLead({ variables: { input: {
      customerId: form.customerId, ownerId: user?.id, title: form.title, source: form.source, stage: 'new',
      expectedValue: Number(form.expectedValue || 0), notes: form.notes,
      nextActionAt: form.nextActionAt ? new Date(form.nextActionAt).toISOString() : undefined,
      intentRows: JSON.stringify(rows.map(({ key, internalCode, dimensions, quoteImage, ...row }) => ({ ...row, type: String(row.category).toLowerCase() === 'tiles' ? 'tile' : 'product', quantity: Number(row.qty), indicativeNrpInclusive: Number(row.price), tileCode: internalCode || row.sku, tileSize: dimensions, quoteImage }))),
      intentNotes: form.intentNotes,
    } } });
  }

  return <div className="stack-5 pb-10">
    {[dataError,preloadError,scanState.error,error].filter(Boolean).map((item: any, index) => <QueryErrorBanner key={index} error={item}/>) }
    <header className="mb-5"><Link href="/dashboard/leads" className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ink-3)]"><ArrowLeft className="h-4 w-4"/>Leads</Link><p className="mp-eyebrow mt-4">Showroom intake</p><h1 className="mp-page-title">Create lead with exact buying intent</h1><p className="mp-page-sub">Search the customer’s showroom code or Product Master SKU. Tile designs, sanitaryware, faucets and every other item follow the same quoteable identity; stock may still be zero and will then become purchase demand.</p></header>
    <form onSubmit={submit} className="grid gap-5 xl:grid-cols-[21rem_1fr]">
      <section className="mp-panel self-start p-4 xl:sticky xl:top-20"><h2 className="font-semibold text-[var(--ink)]">Lead details</h2><div className="mt-4 stack-3"><div className="block text-xs font-semibold text-[var(--ink-4)]">Customer<button type="button" aria-label="Choose customer" onClick={() => setCustomerPickerOpen(true)} className="mt-1 flex min-h-11 w-full items-center rounded-md border border-[var(--line)] bg-[var(--bg-soft)] px-3 py-2 text-left text-sm">{pickedCustomer ? <span><b className="text-[var(--ink)]">{pickedCustomer.name}</b> <span className="font-normal text-[var(--ink-4)]">{[pickedCustomer.mobile || pickedCustomer.phone, pickedCustomer.city].filter(Boolean).join(' · ')}</span></span> : <span className="font-normal text-[var(--ink-4)]">Search name or mobile…</span>}</button></div><label className="block text-xs font-semibold text-[var(--ink-4)]">Project / requirement<Input className="mt-1" required value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="Shah bungalow bathroom package"/></label><div className="grid grid-cols-2 gap-3"><label className="block text-xs font-semibold text-[var(--ink-4)]">Source<select value={form.source} onChange={(event) => setForm({ ...form, source: event.target.value })} className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--bg-soft)] px-3 text-sm"><option>Walk-in</option><option>Architect</option><option>WhatsApp</option><option>Referral</option><option>Website</option><option>Phone</option></select></label><label className="block text-xs font-semibold text-[var(--ink-4)]">Expected value<Input className="mt-1" type="number" min={0} value={form.expectedValue} onChange={(event) => setForm({ ...form, expectedValue: event.target.value })}/></label></div><label className="block text-xs font-semibold text-[var(--ink-4)]">Next action<Input className="mt-1" type="datetime-local" value={form.nextActionAt} onChange={(event) => setForm({ ...form, nextActionAt: event.target.value })}/></label><label className="block text-xs font-semibold text-[var(--ink-4)]">Customer notes<textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} className="mt-1 min-h-20 w-full rounded-md border border-[var(--line)] bg-[var(--bg-soft)] p-3 text-sm outline-hidden"/></label><label className="block text-xs font-semibold text-[var(--ink-4)]">Instructions for quote team<textarea value={form.intentNotes} onChange={(event) => setForm({ ...form, intentNotes: event.target.value })} placeholder="Budget, required date, room priorities, image changes..." className="mt-1 min-h-24 w-full rounded-md border border-[var(--line)] bg-[var(--bg-soft)] p-3 text-sm outline-hidden"/></label></div></section>
      <section className="mp-panel overflow-hidden"><div className="border-b border-[var(--line)] p-4"><div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start"><div><h2 className="font-semibold text-[var(--ink)]">Product intent</h2><p className="mt-1 text-xs text-[var(--ink-4)]">Search a showroom code, or scan the label while standing with the customer.</p></div><Button type="button" variant="outline" onClick={()=>{setScanOpen((value)=>!value);setScanResult(null)}}><Camera className="mr-2 h-4 w-4"/>{scanOpen?'Close scanner':'Scan showroom item'}</Button></div>{scanOpen?<div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-3"><PhysicalQrScanner compact continuous paused={Boolean(scanResult)} busy={scanState.loading} onDetected={scanToIntent}/></div>:null}{scanResult?<div className="mt-4"><ScanProductSelector result={scanResult} busy={scanState.loading} existingProductIds={rows.filter((row)=>sameRoom(row.area, targetRoom)).map((row)=>row.productId)} primaryLabel="Add selected to intent" onPrimary={addScannedProducts} onDismiss={()=>setScanResult(null)}/></div>:null}{scanMessage?<div role="status" className={`mt-3 flex items-center gap-2 rounded-xl p-3 text-xs font-semibold ${scanMessage.startsWith('Scan blocked')?'bg-red-50 text-red-800':'bg-emerald-50 text-emerald-800'}`}>{scanMessage.startsWith('Scan blocked')?<XCircle className="h-4 w-4"/>:<CheckCircle2 className="h-4 w-4"/>}{scanMessage}</div>:null}<div className="mt-3 flex flex-wrap items-center gap-2 text-xs"><label htmlFor="lead-target-room" className="font-semibold text-[var(--ink-3)]">Add to room</label><input id="lead-target-room" list="lead-room-list" value={targetRoom} onChange={(event) => setTargetRoom(event.target.value)} className="h-9 w-56 rounded-md border-2 border-[var(--brand-500)] bg-[var(--brand-50)] px-2 text-sm font-semibold text-[var(--brand-800)]"/><datalist id="lead-room-list">{['Master Bedroom Bathroom', 'Guest Bathroom', 'Kids Bathroom', 'Powder Room', 'Kitchen', 'Balcony', ...roomNames].map((room) => <option key={room} value={room}/>)}</datalist>{roomNames.map((room) => <button key={room} type="button" onClick={() => setTargetRoom(room)} className={`rounded-full border px-2.5 py-1 font-semibold ${sameRoom(room, targetRoom) ? 'border-[var(--brand-600)] bg-[var(--brand-600)] text-white' : 'border-[var(--line)] text-[var(--ink-3)]'}`}>{room}</button>)}<span className="text-[var(--ink-4)]">The same code can go in each room with its own quantity.</span></div>{roomNotice ? <div role="status" className="mt-2 rounded-xl bg-amber-50 p-2.5 text-xs font-semibold text-amber-900">{roomNotice}</div> : null}<label className="mt-3 flex h-11 items-center rounded-md border border-[var(--line)] bg-[var(--bg-soft)] px-3"><Search className="mr-2 h-4 w-4 text-[var(--ink-4)]"/><input aria-label="Search showroom code or SKU" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, finish, size or code" className="w-full bg-transparent text-sm outline-hidden"/></label>{search.length >= 2 ? <div className="mt-2 max-h-72 overflow-y-auto rounded-md border border-[var(--line)]">{data?.products?.map((product: any) => <button type="button" key={product.id} onClick={() => addProduct(product)} className="flex w-full items-center gap-3 border-b border-[var(--line)] p-3 text-left last:border-b-0 hover:bg-[var(--bg-soft)]"><ProductImageFrame src={image(product.media)} alt={product.name} className="h-12 w-14 shrink-0 rounded-md"/><ProductChoice product={product} className="flex-1"/><Plus className="h-4 w-4 shrink-0 text-[var(--brand-700)]"/></button>)}</div> : null}</div>
        <div className="divide-y divide-[var(--line)]">{rows.map((row, index) => { const areaPriced = row.rateBasis === 'AREA' && Number(row.coveragePerPack || 0) > 0 && !isStone(row); const lacksQty = missing.includes(row.key) && !(Number(row.qty) > 0); return <article key={row.key} className="grid gap-3 p-4 lg:grid-cols-[5rem_1.5fr_1fr_auto] lg:items-center"><ProductImageFrame src={row.quoteImage || image(row.media)} alt={row.name} className="h-16 w-20 rounded-md"/><div className="min-w-0"><div className="flex flex-wrap gap-2"><span className="rounded bg-[#e8f0ff] px-2 py-1 text-xs font-semibold text-[#2456a6]">{row.internalCode || row.sku}</span><span className="rounded bg-[var(--bg-soft)] px-2 py-1 text-xs font-semibold">{row.category}</span></div><p className="mt-2 font-semibold text-[var(--ink)] [overflow-wrap:anywhere]">{row.name}</p><p className="text-xs text-[var(--ink-4)]">{[row.sku, row.dimensions, row.finish].filter(Boolean).join(' · ')}</p>{rows.filter((item) => item.productId === row.productId).length > 1 ? <p className="mt-1 inline-block rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-800">Also in {rows.filter((item) => item.productId === row.productId && item.key !== row.key).map((item) => item.area).join(', ')} · {rows.filter((item) => item.productId === row.productId).reduce((sum, item) => sum + Number(item.qty || 0), 0)} {row.inventoryUom} in total</p> : null}{areaPriced ? <p className="mt-1 text-xs text-[var(--brand-700)]">{Number(row.pricingCoveragePerPack || 0).toFixed(row.pricingUom === 'SQM' ? 3 : 2)} {row.pricingUom} per {row.inventoryUom}</p> : null}</div><div className="grid grid-cols-2 gap-2"><label className="text-xs font-semibold text-[var(--ink-4)]">Room / use<Input className="mt-1" value={row.area} onChange={(event) => setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, area: event.target.value } : item))}/></label>{areaPriced ? <label className="text-xs font-semibold text-[var(--ink-4)]">Required {row.pricingUom}<Input id={`lead-qty-${row.key}`} aria-invalid={lacksQty || undefined} aria-describedby={lacksQty ? `lead-need-${row.key}` : undefined} className="mt-1" type="number" min={0} step="any" data-needs-value placeholder="Enter area" value={Number(row.requestedArea) > 0 ? row.requestedArea : ''} onChange={(event) => setRows((current) => current.map((item, itemIndex) => { if (itemIndex !== index) return item; const requestedArea = Number(event.target.value || 0); const qty = requestedArea > 0 ? Math.max(1, Math.ceil(requestedArea / Number(item.pricingCoveragePerPack || 1) - 1e-9)) : 0; return { ...item, requestedArea, qty }; }))}/><span className="mt-1 block text-xs">{row.qty} {row.inventoryUom}</span></label> : row.rateBasis === 'PIECE' && String(row.category || '').toLowerCase() === 'tiles' ? <label className="text-xs font-semibold text-[var(--ink-4)]">Required pieces<Input id={`lead-qty-${row.key}`} className="mt-1" type="number" min={1} step={1} value={row.requestedPieces} onChange={(event) => setRows((current) => current.map((item, itemIndex) => { if (itemIndex !== index) return item; const requestedPieces = Number(event.target.value || 0); return { ...item, requestedPieces, qty: Math.max(1, Math.ceil(requestedPieces / Number(item.piecesPerPack || 1))) }; }))}/><span className="mt-1 block text-xs">{row.qty} {row.inventoryUom} · {row.qty * row.piecesPerPack} PC billed</span></label> : <label className="text-xs font-semibold text-[var(--ink-4)]">{isStone(row) ? 'Sq ft' : 'Quantity'}<Input id={`lead-qty-${row.key}`} aria-invalid={lacksQty || undefined} aria-describedby={lacksQty ? `lead-need-${row.key}` : undefined} className="mt-1" type="number" min={isStone(row) ? 0.01 : 1} step={isStone(row) ? 0.01 : 1} value={row.qty} onChange={(event) => setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, qty: Number(event.target.value) } : item))}/></label>}<label className="text-xs font-semibold text-[var(--ink-4)]">Rate / {row.pricingUom || row.unit}<Input className="mt-1" type="number" min={0} value={row.price} onChange={(event) => setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, price: Number(event.target.value) } : item))}/></label><label className="text-xs font-semibold text-[var(--ink-4)]">Quote image<Input className="mt-1" value={row.quoteImage} onChange={(event) => setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, quoteImage: event.target.value } : item))} placeholder="Optional URL"/></label>{lacksQty ? <p id={`lead-need-${row.key}`} role="alert" className="col-span-2 rounded-md bg-red-50 p-2 text-xs font-semibold text-red-800">Enter the {areaPriced ? `${String(row.pricingUom || 'SQFT').toUpperCase() === 'SQM' ? 'sq m' : 'sq ft'} the customer needs` : isStone(row) ? 'sq ft' : 'quantity'}, or remove this item. The lead is not saved yet.</p> : null}</div><button type="button" title="Remove row" aria-label={`Remove ${row.name}`} onClick={() => setRows((current) => current.filter((_, itemIndex) => itemIndex !== index))} className="grid h-11 w-11 place-items-center rounded-md text-red-700 hover:bg-red-50"><Trash2 className="h-4 w-4"/></button></article>; })}</div>
        {!rows.length ? <div className="grid min-h-52 place-items-center text-center"><div><Search className="mx-auto h-7 w-7 text-[var(--ink-5)]"/><p className="mt-3 font-semibold text-[var(--ink)]">Search and add the customer’s selections</p><p className="mt-1 text-sm text-[var(--ink-4)]">Zero-stock designs are valid and become procurement demand after order conversion.</p></div></div> : null}
        <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--line)] p-4"><Button asChild variant="outline"><Link href="/dashboard/leads">Cancel</Link></Button><Button disabled={loading || !form.customerId || !form.title} loading={loading} type="submit"><PlusCircle className="mr-2 h-4 w-4"/>Create lead{rows.length ? ' + intent' : ''}</Button></div>
      </section>
    </form>
    <CustomerPicker open={customerPickerOpen} onClose={() => setCustomerPickerOpen(false)} onPick={(customer) => { setPickedCustomer(customer); setForm((current) => ({ ...current, customerId: customer.id })); setCustomerPickerOpen(false); }} />
  </div>;
}
