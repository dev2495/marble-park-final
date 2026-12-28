'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isStone, looksLikeStone } from '@/lib/stone';
import { NO_PRICE_RIGHT, useCanPrice } from '@/hooks/use-can-price';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import Link from 'next/link';
import { Archive, ArrowLeft, ArrowRight, Boxes, ChevronLeft, ChevronRight, History, ImagePlus, PackagePlus, Plus, Save, ScanLine, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { QuickSkuButton } from '@/components/quick-add/quick-add';
import { MakeRegularButton } from '@/components/quick-add/one-off';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { serverErrorsOf } from '@/lib/server-errors';
import { ask } from '@/components/ui/ask';

const MASTER_DATA = gql`
  query ProductMasterData {
    productMasters
  }
`;
const GET_PRODUCTS = gql`
  query ProductRegister($search: String, $take: Int, $skip: Int, $includeInactive: Boolean) {
    products(search: $search, take: $take, skip: $skip, includeInactive: $includeInactive) {
      id sku internalCode name category brand finish dimensions unit defaultMrpInclusive defaultNrpInclusive floorPriceInclusive priceRateBasis priceUom mrpVerifiedAt mrpVerifiedById mrpSource pricingEffectiveFrom pricingVersion taxClass status description media updatedAt
      categoryId brandId finishId materialId tileSizeId baseUom purchaseUom salesUom piecesPerPack coveragePerPack hsnCode allowLoose lifecycle
    }
  }
`;
const CREATE_PRODUCT = gql`mutation CreateProduct($input: CreateProductInput!) { createProduct(input: $input) {
  id sku internalCode name category brand finish dimensions unit defaultMrpInclusive defaultNrpInclusive floorPriceInclusive priceRateBasis priceUom mrpVerifiedAt mrpVerifiedById mrpSource pricingEffectiveFrom pricingVersion taxClass status description media updatedAt
  categoryId brandId finishId materialId tileSizeId baseUom purchaseUom salesUom piecesPerPack coveragePerPack hsnCode allowLoose
} }`;
const UPDATE_PRODUCT = gql`mutation UpdateProduct($id: ID!, $input: UpdateProductInput!) { updateProduct(id: $id, input: $input) { id sku updatedAt status } }`;
const ARCHIVE_PRODUCT = gql`mutation ArchiveProduct($id: ID!) { deleteProduct(id: $id) { id sku status updatedAt } }`;
const MRP_HISTORY = gql`query ProductMrpHistory($productId:String){ productMrpHistoryPage(productId:$productId,take:12) }`;
const UPLOAD_ASSET = gql`
  mutation UploadProductImage($filename: String!, $contentBase64: String!, $scope: String) {
    uploadStoredAsset(filename: $filename, contentBase64: $contentBase64, scope: $scope) { result }
  }
`;

const emptyProduct = {
  sku: '', internalCode: '', name: '', category: '', brand: '', finish: '', dimensions: '', unit: 'PC',
  materialId: '', tileSizeId: '', baseUom: 'PC', purchaseUom: 'PC', salesUom: 'PC', piecesPerPack: '1', coveragePerPack: '', hsnCode: '', allowLoose: false,
  defaultMrpInclusive: '', defaultNrpInclusive: '', floorPriceInclusive: '', priceRateBasis: 'PIECE', priceUom: 'PC', mrpSource: 'MANUAL', mrpVerifiedAt: '', pricingEffectiveFrom: '', taxClass: 'GST_18', description: '', status: 'active',
  updatedAt: '', images: [] as string[],
};

function names(rows: any[] | undefined) {
  return Array.from(new Set((rows || []).map((row: any) => typeof row === 'string' ? row : row?.name).filter(Boolean)));
}

function mediaUrls(media: any): string[] {
  if (!media) return [];
  let source = media;
  if (typeof source === 'string') {
    try { source = JSON.parse(source); } catch { return source ? [source] : []; }
  }
  const gallery = Array.isArray(source.gallery) ? source.gallery : Array.isArray(source.images) ? source.images : [];
  const urls = gallery.map((entry: any) => typeof entry === 'string' ? entry : entry?.url).filter(Boolean);
  const primary = source.primaryUrl || source.primaryImage || source.primary;
  return Array.from(new Set(primary ? [primary, ...urls] : urls));
}

function mediaPayload(images: string[]) {
  return { primaryUrl: images[0] || null, gallery: images.map((url) => ({ url })) };
}

function mutationErrorMessage(error: any, fallback: string) {
  const errors = serverErrorsOf(error);
  const details = Array.from(new Set(errors.map((item: any) => item?.message).filter(Boolean)));
  return details.length ? details.join(' | ') : error?.message || fallback;
}

async function fileBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

export default function ProductMasterPage() {
  const router = useRouter();
  const pageSize = 50;
  const [search, setSearch] = useState('');
  // Follow-ups and global search link here with ?search=<SKU>.
  useEffect(() => { const value = new URLSearchParams(window.location.search).get('search'); if (value) setSearch(value); }, []);
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [form, setForm] = useState<any>(emptyProduct);
  useUnsavedChanges(!form.id && JSON.stringify(form) !== JSON.stringify(emptyProduct), 'This form has details that are not saved yet. Leave without saving?');
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [messageTone, setMessageTone] = useState<'info' | 'success' | 'error'>('info');
  const [originalMrp, setOriginalMrp] = useState('');
  const [originalPriceUom, setOriginalPriceUom] = useState('');
  const [mrpChangeReason, setMrpChangeReason] = useState('');
  const canPrice = useCanPrice();
  const { data: masterData } = useQuery(MASTER_DATA);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const { data, loading: loadingProducts, refetch } = useQuery(GET_PRODUCTS, { variables: { search: debouncedSearch || undefined, take: pageSize + 1, skip: page * pageSize, includeInactive: true } });
  const { data: historyData, refetch: refetchHistory } = useQuery(MRP_HISTORY, { variables: { productId: selectedId || undefined }, skip: !selectedId, fetchPolicy: 'network-only' });
  const [createProduct, { loading: creating }] = useMutation(CREATE_PRODUCT);
  const [updateProduct, { loading: updating }] = useMutation(UPDATE_PRODUCT);
  const [archiveProduct, { loading: archiving }] = useMutation(ARCHIVE_PRODUCT);
  const [uploadAsset] = useMutation(UPLOAD_ASSET);

  const masters = masterData?.productMasters || {};
  const categories = masters.categories || [];
  const brands = masters.brands || [];
  const finishes = masters.finishes || [];
  const materials = masters.materials || [];
  const tileSizes = masters.tileSizes || [];
  const uoms = masters.uoms || [];
  const taxCodes = masters.taxCodes || [];
  const productPage = data?.products || [];
  const products = productPage.slice(0, pageSize);
  const hasNextPage = productPage.length > pageSize;
  const isEditing = Boolean(selectedId);
  const saving = creating || updating;
  const isTile = String(form.category || '').trim().toLowerCase() === 'tiles';
  const isChemical = String(form.category || '').trim().toLowerCase() === 'chemicals';
  // Chemicals are sold loose per KG or in sealed bags per BAG.
  const chemUnit = form.unit === 'BAG' ? 'BAG' : 'KG';
  const areaPriced = isTile && form.priceUom !== 'PC';
  const mrpChanged = isEditing && ((originalMrp !== '' && Math.abs(Number(form.defaultMrpInclusive) - Number(originalMrp)) > 0.0001) || (isTile && originalPriceUom !== form.priceUom));
  // Each entry names a field the save needs and the element to jump to, so a grey button always says why.
  const missingFields = [
    !isEditing && !form.sku.trim() ? { label: 'SKU code', target: 'sku-code' } : null,
    !form.internalCode.trim() ? { label: 'Internal / display code', target: 'sku-internal-code' } : null,
    !form.name.trim() ? { label: 'Name', target: 'sku-name' } : null,
    !form.category.trim() ? { label: 'Category', target: 'sku-category' } : null,
    canPrice && !(Number(form.defaultMrpInclusive) > 0) ? { label: 'MRP', target: 'sku-mrp' } : null,
    mrpChanged && !mrpChangeReason ? { label: 'Reason for the MRP change', target: 'sku-mrp-reason' } : null,
  ].filter(Boolean) as Array<{ label: string; target: string }>;
  const canSave = missingFields.length === 0;
  const jumpTo = (target: string) => {
    const element = document.getElementById(target);
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    (element?.matches('input,textarea,select,button') ? element : element?.querySelector<HTMLElement>('input,button'))?.focus({ preventScroll: true });
  };
  const mrpHistory = historyData?.productMrpHistoryPage?.items || [];

  function chooseProduct(product: any) {
    // Stone has its own screen: its unit is fixed and it has no boxes or pieces.
    if (isStone(product)) { router.push(`/dashboard/master-data/stone?id=${product.id}`); return; }
    setSelectedId(product.id);
    setOriginalMrp(product.defaultMrpInclusive == null ? '' : String(product.defaultMrpInclusive));
    setOriginalPriceUom(product.priceUom || 'SQFT');
    setMrpChangeReason('');
    setForm({
      sku: product.sku || '', internalCode: product.internalCode || product.sku || '', name: product.name || '', category: product.category || '', brand: product.brand || '', finish: product.finish || '',
      dimensions: product.dimensions || '', unit: product.unit || 'PC', defaultMrpInclusive: product.defaultMrpInclusive == null ? '' : String(product.defaultMrpInclusive), defaultNrpInclusive: product.defaultNrpInclusive == null ? '' : String(product.defaultNrpInclusive), floorPriceInclusive: product.floorPriceInclusive == null ? '' : String(product.floorPriceInclusive),
      priceRateBasis: product.priceRateBasis || 'PIECE', priceUom: product.priceUom || product.salesUom || 'PC', mrpSource: product.mrpSource || 'MANUAL', mrpVerifiedAt: product.mrpVerifiedAt || '', pricingEffectiveFrom: product.pricingEffectiveFrom ? String(product.pricingEffectiveFrom).slice(0, 10) : '',
      taxClass: product.taxClass || 'GST_18', description: product.description || '', status: product.status || 'active', updatedAt: product.updatedAt || '',
      materialId: product.materialId || '', tileSizeId: product.tileSizeId || '', baseUom: product.baseUom || 'PC', purchaseUom: product.purchaseUom || 'PC',
      salesUom: product.salesUom || 'PC', piecesPerPack: String(product.piecesPerPack || 1), coveragePerPack: String(product.coveragePerPack || ''),
      hsnCode: product.hsnCode || '', allowLoose: Boolean(product.allowLoose),
      images: mediaUrls(product.media), lifecycle: product.lifecycle || 'regular',
    });
    setMessageTone('info');
    setMessage(`Editing ${product.sku}. The SKU code is locked to preserve quote, order, and stock history.`);
  }

  function startNew() {
    setSelectedId('');
    setForm(emptyProduct);
    setOriginalMrp('');
    setOriginalPriceUom('');
    setMrpChangeReason('');
    setMessage('');
    setMessageTone('info');
  }

  function changeCategory(category: string) {
    const nextIsTile = category.trim().toLowerCase() === 'tiles';
    const nextIsChemical = category.trim().toLowerCase() === 'chemicals';
    setForm((current: any) => {
      const wasTile = String(current.category || '').trim().toLowerCase() === 'tiles';
      const wasChemical = String(current.category || '').trim().toLowerCase() === 'chemicals';
      if (nextIsTile) return {
        ...current,
        category,
        unit: wasTile ? current.unit : 'BOX',
        baseUom: wasTile ? current.baseUom : 'PC',
        purchaseUom: wasTile ? current.purchaseUom : 'BOX',
        salesUom: wasTile ? current.salesUom : 'BOX',
        priceRateBasis: wasTile ? current.priceRateBasis : 'AREA',
        priceUom: wasTile ? current.priceUom : 'SQFT',
      };
      if (nextIsChemical) {
        const chemUnit = wasChemical && current.unit === 'BAG' ? 'BAG' : 'KG';
        return {
          ...current,
          category,
          tileSizeId: '',
          unit: chemUnit,
          baseUom: chemUnit,
          purchaseUom: chemUnit,
          salesUom: chemUnit,
          piecesPerPack: '1',
          coveragePerPack: '',
          allowLoose: chemUnit === 'KG',
          priceRateBasis: 'BOX',
          priceUom: chemUnit,
        };
      }
      const unit = wasTile || wasChemical ? 'PC' : current.unit || 'PC';
      return {
        ...current,
        category,
        tileSizeId: '',
        unit,
        baseUom: unit,
        purchaseUom: unit,
        salesUom: unit,
        piecesPerPack: '1',
        coveragePerPack: '',
        allowLoose: false,
        priceRateBasis: 'PIECE',
        priceUom: unit,
      };
    });
  }

  const PRICE_FIELDS = ['defaultMrpInclusive', 'defaultNrpInclusive', 'floorPriceInclusive', 'priceRateBasis', 'priceUom', 'mrpSource', 'mrpChangeReason', 'pricingEffectiveFrom'];
  async function saveProduct() {
    setMessage('');
    const shared: any = {
      name: form.name, internalCode: form.internalCode, category: form.category, brand: form.brand || undefined, finish: form.finish || undefined,
      dimensions: form.dimensions || undefined, unit: form.unit || undefined, taxClass: form.taxClass || undefined,
      description: form.description || undefined, status: form.status,
      materialId: form.materialId || undefined,
      hsnCode: form.hsnCode || (isEditing ? '' : undefined),
    };
    if (isEditing || form.images.length) shared.media = mediaPayload(form.images);
    shared.defaultMrpInclusive = Number(form.defaultMrpInclusive);
    shared.priceRateBasis = isTile ? (form.priceUom === 'PC' ? 'PIECE' : 'AREA') : isChemical ? 'BOX' : form.priceRateBasis;
    shared.priceUom = isChemical ? chemUnit : form.priceUom;
    shared.mrpSource = form.mrpSource;
    if (mrpChanged) shared.mrpChangeReason = mrpChangeReason;
    shared.pricingEffectiveFrom = form.pricingEffectiveFrom || undefined;
    if (form.defaultNrpInclusive !== '') {
      shared.defaultNrpInclusive = Number(form.defaultNrpInclusive);
      shared.priceRateBasis = isTile ? (form.priceUom === 'PC' ? 'PIECE' : 'AREA') : isChemical ? 'BOX' : form.priceRateBasis;
      shared.priceUom = isChemical ? chemUnit : form.priceUom;
      shared.pricingEffectiveFrom = form.pricingEffectiveFrom || undefined;
    } else if (isEditing) {
      shared.defaultNrpInclusive = null;
    }
    shared.floorPriceInclusive = form.floorPriceInclusive === '' ? null : Number(form.floorPriceInclusive);
    if (!canPrice) for (const key of PRICE_FIELDS) delete shared[key];
    if (isTile) {
      Object.assign(shared, {
        tileSizeId: form.tileSizeId || (isEditing ? null : undefined),
        unit: form.purchaseUom || 'BOX',
        baseUom: form.baseUom || 'PC',
        purchaseUom: form.purchaseUom || 'BOX',
        salesUom: form.salesUom || 'BOX',
        piecesPerPack: Number(form.piecesPerPack || 1),
        coveragePerPack: Number(form.coveragePerPack || 0),
        allowLoose: Boolean(form.allowLoose),
      });
    } else if (isChemical) {
      Object.assign(shared, {
        unit: chemUnit,
        baseUom: chemUnit,
        purchaseUom: chemUnit,
        salesUom: chemUnit,
        piecesPerPack: 1,
        coveragePerPack: 0,
        allowLoose: chemUnit === 'KG',
        ...(isEditing ? { tileSizeId: null } : {}),
      });
    } else {
      const unit = form.unit || 'PC';
      Object.assign(shared, {
        unit,
        baseUom: unit,
        purchaseUom: unit,
        salesUom: unit,
        piecesPerPack: 1,
        coveragePerPack: 0,
        allowLoose: false,
        ...(isEditing ? { tileSizeId: null } : {}),
      });
    }
    try {
      if (isEditing) {
        const result = await updateProduct({ variables: { id: selectedId, input: { ...shared, expectedUpdatedAt: form.updatedAt } } });
        if ((result as any).errors?.length) throw new Error((result as any).errors.map((item: any) => item.message).join(' | '));
        setForm((current: any) => ({ ...current, updatedAt: result.data?.updateProduct?.updatedAt || current.updatedAt }));
        setOriginalMrp(String(form.defaultMrpInclusive));
        setOriginalPriceUom(form.priceUom);
        setMessageTone('success');
        setMessage('Product changes saved with an audit entry.');
      } else {
        const result = await createProduct({ variables: { input: { ...shared, sku: form.sku } } });
        if ((result as any).errors?.length) throw new Error((result as any).errors.map((item: any) => item.message).join(' | '));
        const created = result.data?.createProduct;
        if (created) chooseProduct(created);
        else startNew();
        setMessageTone('success');
        setMessage('SKU created and ready for catalogue, quoting, inventory, and sales orders.');
      }
      await refetch();
      if (selectedId) await refetchHistory();
    } catch (error: any) {
      setMessageTone('error');
      setMessage(mutationErrorMessage(error, 'Unable to save product'));
    }
  }

  async function uploadImages(files: FileList | null) {
    if (!files?.length) return;
    const pending = Array.from(files);
    if (form.images.length + pending.length > 8) {
      setMessageTone('error');
      setMessage('A product can have at most 8 images.');
      return;
    }
    setUploading(true);
    try {
      const urls: string[] = [];
      for (const file of pending) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size <= 0 || file.size > 5 * 1024 * 1024) {
          throw new Error(`${file.name}: use a JPG, PNG, or WebP image smaller than 5 MB.`);
        }
        const result = await uploadAsset({ variables: { filename: file.name, contentBase64: await fileBase64(file), scope: 'product-image' } });
        const publicUrl = result.data?.uploadStoredAsset?.result?.publicUrl;
        if (!publicUrl) throw new Error(`${file.name}: upload did not return an image URL.`);
        urls.push(publicUrl);
      }
      setForm((current: any) => ({ ...current, images: [...current.images, ...urls] }));
      setMessageTone('success');
      setMessage(`${urls.length} image${urls.length === 1 ? '' : 's'} attached. Save to publish the gallery.`);
    } catch (error: any) {
      setMessageTone('error');
      setMessage(mutationErrorMessage(error, 'Image upload failed'));
    } finally {
      setUploading(false);
    }
  }

  function moveImage(index: number, direction: -1 | 1) {
    setForm((current: any) => {
      const target = index + direction;
      if (target < 0 || target >= current.images.length) return current;
      const images = [...current.images];
      [images[index], images[target]] = [images[target], images[index]];
      return { ...current, images };
    });
  }

  async function archiveCurrent() {
    if (!selectedId || !(await ask({ title: `Archive ${form.sku}?`, description: 'It stays in history but cannot be put on new quotes.', confirmLabel: 'Archive', tone: 'danger' }))) return;
    try {
      await archiveProduct({ variables: { id: selectedId } });
      await refetch();
      setForm((current: any) => ({ ...current, status: 'archived' }));
      setMessageTone('success');
      setMessage(`${form.sku} archived. Its SKU and history remain unchanged.`);
    } catch (error: any) {
      setMessageTone('error');
      setMessage(mutationErrorMessage(error, 'Unable to archive product'));
    }
  }

  return <div className="stack-6 pb-10">
    <section className="border-b border-[var(--line)] bg-[var(--surface)] px-1 py-5 text-[var(--ink-1)]">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div><p className="mp-eyebrow">Product master</p><h1 className="mp-page-title">Display code to saleable SKU</h1><div className="mt-3 flex flex-wrap items-center gap-2"><QuickSkuButton onDone={() => { void refetch(); }} /><span className="text-xs text-[var(--ink-4)]">Name only now; complete it later from the Follow-up queue.</span></div><p className="mt-2 max-w-3xl text-sm text-[var(--ink-3)]">Register each quoteable design once. Display samples stay non-saleable; opening stock and GRNs create physical lots.</p></div>
        <Button variant="outline" onClick={startNew}><Plus className="mr-2 h-4 w-4" /> New SKU</Button>
      </div>
      <div className="mt-4 grid max-w-3xl grid-cols-3 overflow-hidden rounded-lg border border-[var(--line)] text-xs font-semibold"><span className="flex items-center gap-2 bg-[#eef5ff] px-3 py-2 text-[#174ea6]"><ScanLine className="h-4 w-4" />1. Display code</span><span className="flex items-center gap-2 border-l border-[var(--line)] px-3 py-2"><Boxes className="h-4 w-4" />2. Product SKU</span><span className="flex items-center gap-2 border-l border-[var(--line)] px-3 py-2"><PackagePlus className="h-4 w-4" />3. Opening / GRN stock</span></div>
    </section>

    <section className="grid min-w-0 gap-6 xl:grid-cols-[1.1fr_0.9fr]">
      <div className="mp-card min-w-0 rounded-r5 p-5">
        <div className="flex items-center justify-between"><div className="flex items-center gap-3"><PackagePlus className="h-6 w-6 text-[#2563eb]" /><h2 className="text-xl font-semibold text-[#18181b]">{isEditing ? 'Edit SKU' : 'Add SKU'}</h2></div>{isEditing ? <span className="rounded-full bg-[#eff6ff] px-3 py-1 text-xs font-bold text-[#1d4ed8]">{form.status}</span> : null}</div>
        {isEditing ? <div role="note" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950"><span>Editing <b className="font-mono">{form.sku}</b>. Saving changes this product. To add a different product, start a new SKU.</span><Button type="button" size="sm" variant="outline" onClick={startNew}><Plus className="mr-1.5 h-4 w-4" />New SKU</Button></div> : null}
        <div className="mt-5 grid gap-3 md:grid-cols-2">
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">SKU code *</span><Input id="sku-code" data-needs-value={!isEditing || undefined} value={form.sku} disabled={isEditing} onChange={(event) => setForm({ ...form, sku: event.target.value })} placeholder="Example: GRO-12345" /></label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Internal / display code *</span><Input id="sku-internal-code" data-needs-value value={form.internalCode} onChange={(event) => setForm({ ...form, internalCode: event.target.value })} placeholder="Existing showroom code" /></label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Name *</span><Input id="sku-name" data-needs-value value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Product name as on the price list" /></label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Category *</span><span id="sku-category" className="block"><SearchableSelect value={form.category} onValueChange={changeCategory} options={categories.map((item: any) => ({ value: item.name, label: item.name, description: item.code ? `Code ${item.code}` : undefined }))} placeholder="Select category" searchPlaceholder="Search categories…" /></span>{!isEditing && looksLikeStone(form.category) ? <span className="block text-[13px] font-medium text-[var(--ink-3)]">Granite, marble and other stone sold by the sq ft is added on the <Link href="/dashboard/master-data/stone?new=1" className="font-semibold text-[var(--brand-700)] underline underline-offset-2">Stone page</Link>.</span> : null}</label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Brand <span className="normal-case tracking-normal text-[var(--ink-4)]">(optional)</span></span><SearchableSelect value={form.brand} onValueChange={(brand) => setForm({ ...form, brand })} options={[{ value: '', label: 'No brand' }, ...brands.map((item: any) => ({ value: item.name, label: item.name, description: item.code ? `Brand code ${item.code}` : undefined, keywords: item.code }))]} placeholder="No brand" searchPlaceholder="Search brand name or code…" /></label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Finish <span className="normal-case tracking-normal text-[var(--ink-4)]">(optional)</span></span><SearchableSelect value={form.finish} onValueChange={(finish) => setForm({ ...form, finish })} options={[{ value: '', label: 'No finish' }, ...finishes.map((item: any) => ({ value: item.name, label: item.name, description: item.code ? `Finish code ${item.code}` : undefined, keywords: item.code }))]} placeholder="No finish" searchPlaceholder="Search finishes…" /></label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Material <span className="normal-case tracking-normal text-[var(--ink-4)]">(optional)</span></span><SearchableSelect value={form.materialId} onValueChange={(materialId) => setForm({ ...form, materialId })} options={[{ value: '', label: 'No material' }, ...materials.map((item: any) => ({ value: item.id, label: item.name, description: item.code ? `Code ${item.code}` : undefined, keywords: item.code }))]} placeholder="No material" searchPlaceholder="Search materials…" /></label>
          {!isTile && !isChemical ? <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Unit <span className="normal-case tracking-normal text-[var(--ink-4)]">(optional)</span></span><SearchableSelect value={form.unit} onValueChange={(unit) => setForm({ ...form, unit })} options={uoms.map((item: any) => ({ value: item.code, label: `${item.code} · ${item.name}`, keywords: item.name }))} searchPlaceholder="Search units…" /></label> : null}
          {isChemical ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4"><p className="text-xs font-black uppercase tracking-[0.16em] text-emerald-800">Chemical quote item</p><label className="mt-2 flex items-center gap-2 text-sm font-semibold text-emerald-950">Sold per<select aria-label="Chemical sold per" value={chemUnit} onChange={(event) => { const next = event.target.value; setForm({ ...form, unit: next, baseUom: next, purchaseUom: next, salesUom: next, priceUom: next, allowLoose: next === 'KG' }); }} className="h-9 rounded-md border border-emerald-300 bg-white px-2 text-sm"><option value="KG">KG · loose by weight</option><option value="BAG">BAG · sealed bag</option></select></label><p className="mt-1 text-xs text-emerald-900">Stock, purchase, sale and MRP all use {chemUnit}. A chemical that already has stock keeps its unit; add a new SKU for the other pack.</p></div> : null}
          {isTile ? <div className="stack-4 border-y border-[#dbeafe] bg-[#f7faff] px-1 py-4 md:col-span-2"><div><h3 className="text-sm font-semibold text-[#18181b]">Tile and box details</h3><p className="mt-1 text-xs text-[#52525b]">Coverage is stored in sq ft per box for stock geometry. The selling rate can be per sq ft, sq metre, or piece.</p></div><div className="grid gap-3 md:grid-cols-2">
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Tile size</span><SearchableSelect value={form.tileSizeId} onValueChange={(tileSizeId) => setForm({ ...form, tileSizeId })} options={[{ value: '', label: 'Not specified' }, ...tileSizes.map((item: any) => ({ value: item.id, label: item.name, description: item.code }))]} placeholder="Not specified" searchPlaceholder="Search size or code…" /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Stock / purchase UOM</span><SearchableSelect value={form.purchaseUom} onValueChange={(purchaseUom) => setForm({ ...form, purchaseUom, unit: purchaseUom })} options={uoms.map((item: any) => ({ value: item.code, label: `${item.code} · ${item.name}` }))} searchPlaceholder="Search units…" /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Sales fulfilment UOM</span><SearchableSelect value={form.salesUom} onValueChange={(salesUom) => setForm({ ...form, salesUom })} options={uoms.map((item: any) => ({ value: item.code, label: `${item.code} · ${item.name}` }))} searchPlaceholder="Search units…" /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Base UOM</span><SearchableSelect value={form.baseUom} onValueChange={(baseUom) => setForm({ ...form, baseUom })} options={uoms.map((item: any) => ({ value: item.code, label: `${item.code} · ${item.name}` }))} searchPlaceholder="Search units…" /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Pieces / box</span><Input type="number" min={1} value={form.piecesPerPack} onChange={(event) => setForm({ ...form, piecesPerPack: event.target.value })} /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Coverage (SQFT) / full box</span><Input type="number" min={0} step="0.01" value={form.coveragePerPack} onChange={(event) => setForm({ ...form, coveragePerPack: event.target.value })} />{areaPriced && Number(form.coveragePerPack || 0) <= 0 ? <span className="text-xs font-semibold text-amber-700">Positive SQFT coverage is required for an area-priced tile.</span> : null}</label>
            <label className="flex items-start gap-3 rounded-lg border border-[#dbeafe] bg-white p-3 md:col-span-2"><input type="checkbox" checked={form.allowLoose} onChange={(event) => setForm({ ...form, allowLoose: event.target.checked })} className="mt-0.5 h-4 w-4 accent-[#2563eb]" /><span><b className="block text-sm text-[#18181b]">Allow loose-piece sale</b><span className="mt-1 block text-xs text-[#52525b]">Enable only when pieces may be sold outside a complete box.</span></span></label>
          </div></div> : null}
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Dimensions <span className="normal-case tracking-normal text-[var(--ink-4)]">(optional)</span></span><Input value={form.dimensions} onChange={(event) => setForm({ ...form, dimensions: event.target.value })} /></label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Tax class</span><SearchableSelect value={form.taxClass} onValueChange={(taxClass) => setForm({ ...form, taxClass, hsnCode: taxCodes.find((item: any) => item.code === taxClass)?.hsnCode || form.hsnCode })} options={taxCodes.map((item: any) => ({ value: item.code, label: `${item.name} · ${item.rate}%`, description: item.hsnCode ? `HSN ${item.hsnCode}` : item.code, keywords: `${item.code} ${item.hsnCode || ''}` }))} searchPlaceholder="Search GST, HSN or code…" /></label>
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">HSN code <span className="normal-case tracking-normal text-[var(--ink-4)]">(optional)</span></span><Input value={form.hsnCode} onChange={(event) => setForm({ ...form, hsnCode: event.target.value })} /></label>
          <fieldset disabled={!canPrice} className="grid min-w-0 gap-3 rounded-xl bg-[#f8f4ef] p-4 md:col-span-2 md:grid-cols-2 xl:grid-cols-3">
            {canPrice ? null : <p className="text-sm font-medium text-[var(--ink-2)] md:col-span-2 xl:col-span-3">{NO_PRICE_RIGHT}</p>}
            <div className="md:col-span-2 xl:col-span-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-black uppercase tracking-[0.18em] text-[#9f342d]">Selling price rules</p><Link href="/dashboard/master-data/pricing-readiness?tab=missing" className="text-xs font-black text-[#9f342d] underline underline-offset-4">Complete missing MRP</Link></div><p className="mt-1 text-xs leading-5 text-[#52525b]">{canPrice ? 'MRP is required. ' : ''}NRP and floor use the selected rate unit. Tile stock remains in boxes/pieces. Chemical rates remain per KG. Actual cost comes only from received inventory lots.</p></div>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">MRP ₹ before GST / {isTile ? form.priceUom : isChemical ? chemUnit : form.priceUom}{canPrice ? ' *' : ''}</span><Input id="sku-mrp" data-needs-value required type="number" min={0.01} step="0.01" value={form.defaultMrpInclusive} onChange={(event) => setForm({ ...form, defaultMrpInclusive: event.target.value })} placeholder={isTile ? `Required per ${form.priceUom}` : isChemical ? `Required per ${chemUnit}` : 'Required'} /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Default NRP ₹ before GST</span><Input type="number" min={0.01} step="0.01" value={form.defaultNrpInclusive} onChange={(event) => setForm({ ...form, defaultNrpInclusive: event.target.value })} placeholder="Optional" /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Floor price ₹ before GST</span><Input type="number" min={0.01} step="0.01" value={form.floorPriceInclusive} onChange={(event) => setForm({ ...form, floorPriceInclusive: event.target.value })} placeholder="Optional · below this needs owner approval" /></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Price basis</span><select value={isTile ? (form.priceUom === 'PC' ? 'PIECE' : 'AREA') : isChemical ? 'BOX' : form.priceRateBasis} onChange={(event) => setForm({ ...form, priceRateBasis: event.target.value })} disabled={isTile || isChemical} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm disabled:opacity-70"><option value="BOX">Box / set unit</option><option value="PIECE">Piece</option><option value="AREA">Area</option></select></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Price UOM</span><select value={isChemical ? chemUnit : form.priceUom} onChange={(event) => setForm({ ...form, priceUom: event.target.value, priceRateBasis: isTile ? (event.target.value === 'PC' ? 'PIECE' : 'AREA') : form.priceRateBasis })} disabled={isChemical} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm disabled:opacity-70">{isTile ? <><option value="SQFT">SQFT · per sq ft</option><option value="SQM">SQM · per sq metre</option><option value="PC">PC · per piece</option></> : uoms.map((item: any) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}</select></label>
            {isTile ? <p className="text-[11px] leading-5 text-[#9f342d] md:col-span-2 xl:col-span-3">Changing the tile rate unit does not convert the numbers above. Review the MRP, NRP and floor price in the selected unit before saving.</p> : null}
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">MRP source</span><select value={form.mrpSource} onChange={(event) => setForm({ ...form, mrpSource: event.target.value })} disabled={!form.defaultMrpInclusive} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm disabled:opacity-50"><option value="MANUAL">Verified manually</option><option value="PACKAGE">Printed package</option><option value="BRAND_LIST">Brand price list</option></select></label>
            <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Effective from</span><Input type="date" value={form.pricingEffectiveFrom} onChange={(event) => setForm({ ...form, pricingEffectiveFrom: event.target.value })} disabled={!form.defaultMrpInclusive && !form.defaultNrpInclusive} /></label>
            <p className="text-[11px] leading-5 text-[var(--ink-4)] md:col-span-2 xl:col-span-3">A quote must still confirm its immutable MRP and NRP snapshot. Changing these defaults never changes an existing quote, order, invoice or credit note.{form.mrpVerifiedAt ? ` Last MRP verification ${new Date(form.mrpVerifiedAt).toLocaleString('en-IN')}.` : ''}</p>
            {mrpChanged ? <div id="sku-mrp-reason" tabIndex={-1} className="stack-1.5 md:col-span-2 xl:col-span-3"><ReasonPicker use="price_change" label="Why is this MRP changing?" onChange={setMrpChangeReason} /><p className="text-[13px] leading-5 text-[var(--ink-4)]">Kept with the old and new MRP in this item's price history.</p></div> : null}
          </fieldset>
          {isEditing ? <section className="rounded-xl border border-[#ead8cf] bg-white p-4 md:col-span-2"><div className="flex items-center justify-between gap-3"><div><p className="flex items-center gap-2 text-xs font-black uppercase tracking-[0.16em] text-[#9f342d]"><History className="h-4 w-4" />MRP history</p><p className="mt-1 text-xs text-[var(--ink-4)]">Append-only changes for this permanent SKU.</p></div><Link href={`/dashboard/audit?entityType=Product&entityId=${selectedId}&tab=mrp`} className="text-xs font-black text-[#9f342d] underline underline-offset-4">Open full audit</Link></div><div className="mt-3 divide-y divide-[#f0e4de]">{mrpHistory.map((entry:any)=><div key={entry.id} className="grid gap-1 py-2 text-xs sm:grid-cols-[1fr_auto] sm:items-center"><div><p className="font-bold text-[#18181b]">{entry.previousMrpInclusive==null?'Initial MRP':`₹${Number(entry.previousMrpInclusive).toLocaleString('en-IN')} →`} ₹{Number(entry.newMrpInclusive).toLocaleString('en-IN')} / {entry.priceUom}</p><p className="mt-1 text-[var(--ink-4)]">{entry.reason} · {entry.actor?.name||entry.changedById}</p></div><time className="font-semibold text-[var(--ink-4)]">{new Date(entry.createdAt).toLocaleString('en-IN')}</time></div>)}{!mrpHistory.length?<p className="py-3 text-xs font-semibold text-[var(--ink-4)]">No MRP history is available yet. It starts with the next MRP change.</p>:null}</div></section> : null}
          <label className="stack-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Status</span><select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option></select></label>
          <label className="stack-2 md:col-span-2"><span className="text-xs font-medium uppercase tracking-widest text-[#52525b]">Description</span><textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className="min-h-20 w-full rounded-lg border border-input bg-background p-3 text-sm" /></label>
        </div>
        <div className="mt-5 rounded-lg border border-dashed border-[#2563eb]/40 bg-[#f7faff] p-4"><div className="flex flex-wrap items-center justify-between gap-3"><span className="flex items-center gap-2 text-xs font-medium uppercase tracking-widest text-[#52525b]"><ImagePlus className="h-4 w-4" /> Product gallery <span className="normal-case tracking-normal text-[var(--ink-4)]">(optional)</span></span><label className="cursor-pointer rounded-lg bg-[#18181b] px-3 py-2 text-xs font-bold text-white"><input type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" disabled={uploading} onChange={(event) => uploadImages(event.target.files)} />{uploading ? 'Uploading...' : 'Add images'}</label></div><div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">{form.images.map((url: string, index: number) => <div key={url} className="relative overflow-hidden rounded-lg border bg-white"><img src={url} alt={`Product image ${index + 1}`} className="h-28 w-full object-contain p-1" /><div className="flex justify-between border-t p-1"><button type="button" title="Move image earlier" onClick={() => moveImage(index, -1)} disabled={index === 0} className="rounded p-1 disabled:opacity-30"><ArrowLeft className="h-3.5 w-3.5" /></button><button type="button" title="Remove image" onClick={() => setForm((current: any) => ({ ...current, images: current.images.filter((_: string, i: number) => i !== index) }))} className="rounded p-1 text-red-700"><Trash2 className="h-3.5 w-3.5" /></button><button type="button" title="Move image later" onClick={() => moveImage(index, 1)} disabled={index === form.images.length - 1} className="rounded p-1 disabled:opacity-30"><ArrowRight className="h-3.5 w-3.5" /></button></div>{index === 0 ? <span className="absolute left-1 top-1 rounded bg-[#2563eb] px-1.5 py-0.5 text-xs font-bold text-white">Primary</span> : null}</div>)}</div></div>
        {message ? <p role={messageTone === 'error' ? 'alert' : 'status'} className={`mt-4 rounded-lg border p-3 text-sm font-semibold ${messageTone === 'error' ? 'border-red-200 bg-red-50 text-red-800' : messageTone === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-blue-200 bg-[#eff6ff] text-[#1d4ed8]'}`}>{message}</p> : null}
        <p className="mt-4 text-xs font-medium text-[var(--ink-4)]">* Required: SKU code, internal code, name, category and a positive MRP. Tile MRP is per sq ft; Chemical MRP is per KG.</p>
        <div className="mt-3 flex flex-wrap gap-3"><Button disabled={saving || uploading || !canSave} onClick={saveProduct}><Save className="mr-2 h-4 w-4" /> {saving ? 'Saving...' : isEditing ? 'Save changes' : 'Create SKU'}</Button>{isEditing && form.status !== 'archived' ? <Button variant="outline" disabled={archiving} onClick={archiveCurrent}><Archive className="mr-2 h-4 w-4" /> Archive SKU</Button> : null}{isEditing && form.lifecycle === 'one_off' ? <MakeRegularButton productId={selectedId} sku={form.sku} onDone={(product) => { void refetch(); setForm((current: any) => ({ ...current, lifecycle: 'regular', status: product?.status || current.status })); setMessageTone('success'); setMessage(`${form.sku} is now a regular item. It can be reordered and its history is unchanged.`); }} /> : null}</div>{isEditing && form.lifecycle === 'one_off' ? <p className="mt-2 text-xs text-[var(--ink-4)]">One-off item: came in once and will not be restocked. No reorder, no low-stock alerts, not on the website; archived when sold out. Use Make regular if it does come again.</p> : null}
        {!canSave && !saving ? <p className="mt-2 text-sm text-[#92400e]" role="status">To {isEditing ? 'save' : 'create this SKU'}, add: {missingFields.map((field, index) => <span key={field.target}>{index ? ', ' : ''}<button type="button" onClick={() => jumpTo(field.target)} className="font-semibold underline underline-offset-2">{field.label}</button></span>)}.</p> : null}
      </div>

      <div className="mp-card min-w-0 rounded-r5 p-5"><div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><h2 className="text-xl font-semibold text-[#18181b]">SKU register</h2><Input type="search" aria-label="Search SKU/name" placeholder="Search SKU/name" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} className="w-full sm:max-w-xs" /></div><div className="mt-5 max-h-[54rem] min-w-0 stack-2 overflow-y-auto custom-scrollbar">{loadingProducts && !products.length ? <p className="p-5 text-sm font-semibold text-[#52525b]">Loading products...</p> : null}{products.map((product: any) => { const image = mediaUrls(product.media)[0]; return <button type="button" onClick={() => chooseProduct(product)} key={product.id} className={`flex min-w-0 w-full gap-4 rounded-lg p-3 text-left transition ${selectedId === product.id ? 'bg-[#dbeafe]' : 'bg-white hover:bg-[#f7faff]'}`}>{image ? <img src={image} alt="" loading="lazy" decoding="async" className="h-14 w-14 shrink-0 rounded-lg bg-[#f7faff] object-contain p-1" /> : <div className="h-14 w-14 shrink-0 rounded-lg bg-[#f4f4f5]" />}<div className="min-w-0"><p className="truncate font-semibold text-[#18181b]">{product.sku} · {product.name}</p><p className="mt-1 truncate text-xs font-bold text-[#52525b]">{[product.category, product.brand, product.finish].filter(Boolean).join(' · ')} · {product.defaultNrpInclusive == null ? 'NRP not set' : `NRP ₹${Number(product.defaultNrpInclusive).toLocaleString('en-IN')}`} {product.priceUom ? `/ ${product.priceUom}` : ''}</p><span className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-xs font-bold ${product.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{product.status}</span>{product.lifecycle === 'one_off' ? <span className="ml-1.5 mt-2 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800">One-off</span> : null}</div></button>; })}{!loadingProducts && !products.length ? <p className="p-5 text-sm font-semibold text-[#52525b]">No products found.</p> : null}</div>{page > 0 || hasNextPage ? <nav aria-label="Product register pages" className="mt-4 flex items-center justify-between border-t border-[#e4e4e7] pt-4"><Button variant="outline" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}><ChevronLeft className="mr-2 h-4 w-4" />Previous</Button><span className="text-xs font-semibold text-[var(--ink-4)]">Page {page + 1}</span><Button variant="outline" disabled={!hasNextPage} onClick={() => setPage((current) => current + 1)}>Next<ChevronRight className="ml-2 h-4 w-4" /></Button></nav> : null}</div>
    </section>
  </div>;
}
