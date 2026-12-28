'use client';

// Manual GRN: "+ New one-off item" rows. Stores receive something that is not in
// Product Master and will not come again (a clearance lot, a single tile lot). The item,
// its lot and its stock are created by the same GRN, with an OO- code.
import { useMemo, type ReactNode } from 'react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { inputClass } from './quick-add';
import { DamageReason, ShadeField, shadeAnswered, shadePayload } from '@/components/inventory/shade-field';

const SETUP = gql`query OneOffGrnSetup { masterProductCategories(status: "active") tileSizes(status: "active") }`;

export type OneOffGrnRow = Record<string, any> & { productId: string; newOneOff: true; shade?: string; shadeNotMarked?: boolean };

let seed = 0;
export function newOneOffGrnRow(): OneOffGrnRow {
  seed += 1;
  return {
    productId: `new-one-off:${Date.now().toString(36)}${seed}`, newOneOff: true, sku: 'New one-off', internalCode: '',
    name: '', category: '', unit: 'PC', mrp: '', brand: '', size: '', piecesPerPack: '', sqftPerBox: '', mrpPer: 'SQFT',
    baseUom: 'PC', purchaseUom: 'PC', allowLoose: true,
    quantity: '1', boxes: '', loosePieces: '', enteredUnitCost: '', rateUom: 'PC', damagedQuantity: '', supplierBatch: '', shade: '', shadeNotMarked: false, damageReason: '',
  };
}

const isTile = (row: any) => String(row.category || '').toLowerCase() === 'tiles';

/** A new one-off row has what the item needs: name, category, MRP (and tile size, pieces and sq ft per box). */
export function oneOffGrnRowReady(row: any) {
  if (!row?.newOneOff) return true;
  const base = String(row.name || '').trim().length >= 2 && Boolean(row.category) && Number(row.mrp) > 0;
  return isTile(row) ? base && Boolean(String(row.size || '').trim()) && Number(row.piecesPerPack) > 0 && Number(row.sqftPerBox) > 0 : base;
}

/** The GRN line for a new one-off row: the item fields go in `newOneOff`, the received quantity and rate as for any row. */
export function oneOffGrnPayload(row: any, canEnterRate: boolean) {
  const tile = isTile(row);
  const cost = canEnterRate && row.enteredUnitCost !== '' ? { enteredUnitCost: Number(row.enteredUnitCost), rateUom: row.rateUom || (tile ? 'BOX' : row.unit) } : {};
  return {
    newOneOff: {
      name: String(row.name || '').trim(), category: row.category, unit: tile ? 'BOX' : row.unit, mrp: Number(row.mrp),
      brand: String(row.brand || '').trim() || undefined,
      ...(tile ? { size: String(row.size || '').trim(), tileSizeId: row.tileSizeId || undefined, piecesPerBox: Number(row.piecesPerPack), sqftPerBox: Number(row.sqftPerBox), mrpPer: row.mrpPer || 'SQFT' } : {}),
    },
    ...(tile ? { boxes: Number(row.boxes || 0), loosePieces: Number(row.loosePieces || 0) } : { quantity: Number(row.quantity || 0), receivedQuantity: Number(row.quantity || 0) }),
    ...cost,
    damagedQuantity: Number(row.damagedQuantity || 0),
    supplierBatch: row.supplierBatch || undefined,
    ...(tile ? shadePayload(row) : {}),
    damageReason: row.damageReason || undefined,
  };
}

function Cell({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block text-[13px] font-medium text-[var(--ink-3)]">
      {label}
      <div className="mt-1">{children}</div>
      {hint ? <span className="mt-0.5 block text-[11px] font-normal normal-case tracking-normal">{hint}</span> : null}
    </label>
  );
}

export function AddOneOffGrnRow({ onAdd, className }: { onAdd: () => void; className?: string }) {
  return (
    <button type="button" onClick={onAdd} className={cn('inline-flex h-9 items-center gap-1.5 rounded-lg border border-dashed border-[var(--brand-400)] px-3 text-sm font-semibold text-[var(--brand-700)] hover:bg-[var(--brand-50)]', className)}>
      <Plus className="h-4 w-4" />New one-off item
    </button>
  );
}

/** The editable one-off rows of a manual GRN. `setRows` is the whole GRN line list's setter; only rows with newOneOff are touched. */
export function OneOffGrnRows({ rows, setRows, canViewCost, asked = false }: { rows: OneOffGrnRow[]; setRows: (update: (rows: any[]) => any[]) => void; canViewCost: boolean; asked?: boolean }) {
  const setup = useQuery(SETUP, { skip: !rows.length });
  const categories: string[] = useMemo(() => (setup.data?.masterProductCategories || []).map((row: any) => String(row.name)), [setup.data]);
  const sizes: any[] = useMemo(() => setup.data?.tileSizes || [], [setup.data]);
  if (!rows.length) return null;
  const patch = (id: string, change: Record<string, any>) => setRows((all) => all.map((row) => {
    if (row.productId !== id) return row;
    const next = { ...row, ...change };
    // Keep the stock fields the GRN form reads in step with the category.
    if ('category' in change || 'unit' in change) {
      const tile = isTile(next);
      Object.assign(next, tile
        ? { baseUom: 'PC', purchaseUom: 'BOX', rateUom: next.rateUom === 'PC' ? 'PC' : 'BOX' }
        : { baseUom: next.unit || 'PC', purchaseUom: next.unit || 'PC', rateUom: next.unit || 'PC', piecesPerPack: next.piecesPerPack });
    }
    if ('size' in change) {
      const size = sizes.find((row) => String(row.name).trim().toLowerCase() === String(change.size || '').trim().toLowerCase());
      next.tileSizeId = size?.id || undefined;
      const pieces = Number(size?.pcsPerBox || 0);
      if (pieces > 0) next.piecesPerPack = String(pieces);
      const coverage = Number(size?.areaPerPieceSqFt || 0) > 0 && pieces > 0 ? Number(size.areaPerPieceSqFt) * pieces : Number(size?.areaPerBoxSqFt || 0);
      if (coverage > 0) next.sqftPerBox = String(Math.round(coverage * 100) / 100);
    }
    return next;
  }));
  return (
    <div className="mt-4 stack-3">
      {rows.map((row) => {
        const tile = isTile(row);
        const chemical = String(row.category || '').toLowerCase() === 'chemicals';
        const units = chemical ? ['KG', 'BAG'] : ['PC', 'SET', 'BOX'];
        return (
          <div key={row.productId} className="rounded-md border border-dashed border-[var(--brand-400)] bg-[var(--brand-50)]/40 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <b className="text-sm text-[var(--ink)]">New one-off item</b>
                <p className="text-xs text-[var(--ink-4)]">Gets an OO- code on posting. Will not be restocked: no reorder, no low-stock alerts, not on the website.</p>
              </div>
              <button type="button" aria-label="Remove new one-off item" onClick={() => setRows((all) => all.filter((x) => x.productId !== row.productId))} className="p-2 text-[var(--danger)]"><Trash2 className="h-4 w-4" /></button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="col-span-2"><Cell label="Item name"><input value={row.name} onChange={(e) => patch(row.productId, { name: e.target.value })} className={inputClass} placeholder="e.g. Wall-hung basin, ivory" data-needs-value={!row.name ? true : undefined} /></Cell></div>
              <Cell label="Category">
                <select value={row.category} onChange={(e) => patch(row.productId, { category: e.target.value, unit: String(e.target.value).toLowerCase() === 'chemicals' ? 'KG' : 'PC' })} className={inputClass}>
                  <option value="">Choose</option>
                  {categories.map((value) => <option key={value}>{value}</option>)}
                </select>
              </Cell>
              <Cell label="Brand (optional)"><input value={row.brand} onChange={(e) => patch(row.productId, { brand: e.target.value })} className={inputClass} /></Cell>
              {tile ? (
                <>
                  <Cell label="Size">
                    <input list={`one-off-sizes-${row.productId}`} value={row.size} onChange={(e) => patch(row.productId, { size: e.target.value })} className={inputClass} placeholder="600 x 1200 mm" />
                    <datalist id={`one-off-sizes-${row.productId}`}>{sizes.map((size: any) => <option key={size.id} value={size.name} />)}</datalist>
                  </Cell>
                  <Cell label="Pieces per box"><input type="number" min="1" step="1" value={row.piecesPerPack} onChange={(e) => patch(row.productId, { piecesPerPack: e.target.value })} className={inputClass} /></Cell>
                  <Cell label="Sq ft per box"><input type="number" min="0.01" step="0.01" value={row.sqftPerBox} onChange={(e) => patch(row.productId, { sqftPerBox: e.target.value })} className={inputClass} /></Cell>
                  <Cell label="MRP is per">
                    <select value={row.mrpPer} onChange={(e) => patch(row.productId, { mrpPer: e.target.value })} className={inputClass}><option value="SQFT">Sq ft</option><option value="BOX">Box</option></select>
                  </Cell>
                </>
              ) : (
                <Cell label="Sold per">
                  <select value={row.unit} onChange={(e) => patch(row.productId, { unit: e.target.value })} className={inputClass}>{units.map((unit) => <option key={unit}>{unit}</option>)}</select>
                </Cell>
              )}
              <Cell label={`MRP ₹ per ${tile ? (row.mrpPer === 'BOX' ? 'box' : 'sq ft') : String(row.unit || 'PC').toLowerCase()}`}><input type="number" min="1" step="0.01" value={row.mrp} onChange={(e) => patch(row.productId, { mrp: e.target.value })} className={inputClass} data-needs-value={!row.mrp ? true : undefined} /></Cell>
              {tile ? (
                <>
                  <Cell label="Boxes received"><input type="number" min="0" value={row.boxes} onChange={(e) => patch(row.productId, { boxes: e.target.value })} className={inputClass} placeholder="Enter boxes" /></Cell>
                  <Cell label="Loose pieces"><input type="number" min="0" value={row.loosePieces} onChange={(e) => patch(row.productId, { loosePieces: e.target.value })} className={inputClass} placeholder="Enter pcs" /></Cell>
                </>
              ) : (
                <Cell label="Quantity received"><input type="number" min="1" value={row.quantity} onChange={(e) => patch(row.productId, { quantity: e.target.value })} className={inputClass} /></Cell>
              )}
              {canViewCost ? (
                <>
                  <Cell label="Inward supplier rate ₹"><input type="number" min="0.0001" step="0.01" value={row.enteredUnitCost} onChange={(e) => patch(row.productId, { enteredUnitCost: e.target.value })} className={inputClass} placeholder="Enter rate ₹" /></Cell>
                  <Cell label="Rate per">
                    <select value={row.rateUom} onChange={(e) => patch(row.productId, { rateUom: e.target.value })} className={inputClass}>
                      {(tile ? ['BOX', 'PC'] : [row.unit || 'PC']).map((uom: string) => <option key={uom}>{uom}</option>)}
                    </select>
                  </Cell>
                </>
              ) : null}
              <Cell label={tile ? 'Damaged pc' : 'Damaged'}><input type="number" min="0" value={row.damagedQuantity} onChange={(e) => patch(row.productId, { damagedQuantity: e.target.value, ...(Number(e.target.value) > 0 ? {} : { damageReason: '' }) })} className={inputClass} placeholder="0" /></Cell>
              <Cell label="Batch number"><input value={row.supplierBatch} onChange={(e) => patch(row.productId, { supplierBatch: e.target.value })} className={inputClass} placeholder="Optional" /></Cell>
              {tile ? <div className="col-span-2"><ShadeField value={row} missing={asked && !shadeAnswered(row)} onChange={(answer) => patch(row.productId, answer)} /></div> : null}
            </div>
            <DamageReason damaged={row.damagedQuantity} onChange={(damageReason) => patch(row.productId, { damageReason })} />
          </div>
        );
      })}
    </div>
  );
}
