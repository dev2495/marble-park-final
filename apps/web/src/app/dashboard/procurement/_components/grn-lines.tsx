"use client";

import { useEffect, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { oneOffGrnPayload } from "@/components/quick-add/one-off-grn";
import { StoneEntryField } from "@/components/inventory/stone-entry";
import { entryPayload, entryProblem, entrySqft, isStone, newStoneEntry, sqftText } from "@/lib/stone";
import { DamageReason, ShadeField, shadeAnswered, shadePayload } from "@/components/inventory/shade-field";

/** Product search and line rows shared by the PO composer and the manual GRN panel. */
export function ProductPicker({ value, setValue, products, onAdd, inputRef }: any) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [value, products.length]);
  return (
    <div className="relative mt-4">
      <Search className="absolute left-3 top-3 h-4 w-4 text-[var(--ink-4)]" />
      <Input
        ref={inputRef}
        className="pl-9"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(products.length - 1, index + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
          } else if (event.key === "Enter" && products[active]) {
            event.preventDefault();
            onAdd(products[active]);
          } else if (event.key === "Escape") {
            setValue("");
          }
        }}
        aria-label="Search products to add"
        aria-expanded={value.trim().length >= 2}
        aria-controls="procurement-product-results"
        placeholder="Search SKU, design, alias or product"
      />
      {value.trim().length >= 2 && products.length ? (
        <div id="procurement-product-results" role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-[#ead8d2] bg-white p-1.5 shadow-[0_24px_70px_-22px_rgba(64,31,27,.42)]">
          {products.map((p: any, index: number) => (
            <button
              type="button"
              role="option"
              aria-selected={index === active}
              key={p.id}
              onMouseEnter={() => setActive(index)}
              onClick={() => onAdd(p)}
              className={`flex w-full items-center justify-between rounded-lg p-3 text-left transition ${index === active ? "bg-[#fff0eb] text-[#6f211e]" : "hover:bg-[#fff7f4]"}`}
            >
              <span>
                <b>{p.internalCode || p.sku}</b> · {p.name}
                <small className="block text-[var(--ink-4)]">
                  {p.sku} · {p.category} · {isStone(p) ? "sq ft" : `${p.piecesPerPack || 1} pc/${p.purchaseUom || p.unit}`}
                </small>
              </span>
              <Plus className="h-4 w-4" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
/** One item can have a row for each shade, so a row is known by its own id when it has one. */
const rowId = (row: any) => row.rowId || row.productId;

export function LineEditor({ rows, setRows, mode, canViewCost, asked = false }: any) {
  return rows.length ? (
    <div className="mt-4 space-y-3">
      {rows.map((row: any) => (
        <div
          key={rowId(row)}
          className="rounded-md border border-[var(--line)] p-3"
        >
          <div className="flex items-start justify-between">
            <div>
              <b className="text-sm">
                {row.internalCode || row.sku} · {row.name}
              </b>
              <p className="text-xs text-[var(--ink-4)]">
                {row.category} · {isStone(row) ? `${sqftText(entrySqft(row.stone))} entered` : `${row.piecesPerPack} pc/${row.purchaseUom}`}
              </p>
            </div>
            <button
              type="button"
              aria-label={`Remove ${row.sku}`}
              onClick={() =>
                setRows((all: any[]) =>
                  all.filter((x) => rowId(x) !== rowId(row)),
                )
              }
              className="p-2 text-red-700"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          {isStone(row) ? (
            <div className="mt-3">
              <StoneEntryField
                name={row.name}
                value={row.stone}
                missing={asked && Boolean(entryProblem(row.stone))}
                onChange={(stone) => updateRows(setRows, rowId(row), { stone })}
              />
            </div>
          ) : null}
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {isStone(row) ? null : String(row.category).toLowerCase() === "tiles" ? (
              <>
                <Field label="Boxes">
                  <Input
                    type="number"
                    min="0"
                    value={row.boxes}
                    onChange={(e) =>
                      updateRows(setRows, rowId(row), {
                        boxes: e.target.value,
                      })
                    }
                    placeholder="Enter boxes"
                    data-needs-value={!row.boxes && !row.loosePieces ? true : undefined}
                  />
                </Field>
                <Field label="Loose pieces">
                  <Input
                    type="number"
                    min="0"
                    disabled={!row.allowLoose}
                    value={row.loosePieces}
                    onChange={(e) =>
                      updateRows(setRows, rowId(row), {
                        loosePieces: e.target.value,
                      })
                    }
                    placeholder="Enter pcs"
                    data-needs-value={!row.boxes && !row.loosePieces ? true : undefined}
                  />
                </Field>
              </>
            ) : (
              <Field label="Quantity">
                <Input
                  type="number"
                  min="1"
                  value={row.quantity}
                  onChange={(e) =>
                    updateRows(setRows, rowId(row), {
                      quantity: e.target.value,
                    })
                  }
                  placeholder="Enter qty"
                  data-needs-value
                />
              </Field>
            )}
            {canViewCost ? (
              <>
                <Field label={isStone(row) ? `Supplier rate ₹ per sq ft${mode === "manual" ? "" : " (optional)"}` : mode === "manual" ? "Inward supplier rate ₹" : "PO supplier rate ₹ (optional)"}>
                  <Input
                    type="number"
                    min="0.0001"
                    step="0.01"
                    value={row.enteredUnitCost}
                    onChange={(e) =>
                      updateRows(setRows, rowId(row), {
                        enteredUnitCost: e.target.value,
                      })
                    }
                    placeholder={mode === "manual" ? "Enter rate ₹" : "Can be added at inward"}
                    data-needs-value={mode === "manual" ? true : undefined}
                  />
                </Field>
                {isStone(row) ? null : <Field label="Rate UOM">
                  <SearchableSelect
                    value={row.rateUom || row.purchaseUom || row.baseUom || "PC"}
                    onValueChange={(value) => updateRows(setRows, rowId(row), { rateUom: value })}
                    options={Array.from(new Set([row.purchaseUom, row.baseUom].filter(Boolean))).map((uom: any) => ({
                      value: String(uom),
                      label: String(uom),
                      description: String(uom) === String(row.purchaseUom) && Number(row.piecesPerPack || 1) > 1
                        ? `${row.piecesPerPack} ${row.baseUom || "PC"} per ${row.purchaseUom}`
                        : "Base stock unit",
                    }))}
                    placeholder="Select rate UOM"
                    searchPlaceholder="Search UOM"
                  />
                </Field>}
              </>
            ) : null}
            {mode === "manual" ? (
              <>
                <Field label={isStone(row) ? "Damaged sq ft" : "Damaged pieces"}>
                  <Input
                    type="number"
                    min="0"
                    step={isStone(row) ? "0.01" : undefined}
                    value={row.damagedQuantity}
                    onChange={(e) =>
                      updateRows(setRows, rowId(row), {
                        damagedQuantity: e.target.value,
                        ...(Number(e.target.value) > 0 ? {} : { damageReason: "" }),
                      })
                    }
                    placeholder="0"
                  />
                </Field>
                <Field label={isStone(row) ? "Block or lot number" : "Batch number"}>
                  <Input
                    placeholder="Optional"
                    value={row.supplierBatch}
                    onChange={(e) =>
                      updateRows(setRows, rowId(row), {
                        supplierBatch: e.target.value,
                      })
                    }
                  />
                </Field>
              </>
            ) : null}
          </div>
          {mode === "manual" &&
          String(row.category).toLowerCase() === "tiles" ? (
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div className="col-span-2 sm:col-span-1">
                <ShadeField
                  value={row}
                  missing={asked && !shadeAnswered(row)}
                  onChange={(answer) => updateRows(setRows, rowId(row), answer)}
                />
              </div>
              <Field label="Caliber">
                <Input
                  value={row.caliber}
                  onChange={(e) =>
                    updateRows(setRows, rowId(row), {
                      caliber: e.target.value,
                    })
                  }
                />
              </Field>
              <Field label="Grade">
                <Input
                  value={row.grade}
                  onChange={(e) =>
                    updateRows(setRows, rowId(row), {
                      grade: e.target.value,
                    })
                  }
                />
              </Field>
            </div>
          ) : null}
          {mode === "manual" ? (
            <DamageReason
              damaged={row.damagedQuantity}
              onChange={(damageReason) => updateRows(setRows, rowId(row), { damageReason })}
            />
          ) : null}
          {mode === "manual" && (isStone(row) || String(row.category).toLowerCase() === "tiles") ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-2 min-h-11"
              onClick={() => setRows((all: any[]) => all.flatMap((x) => (rowId(x) === rowId(row) ? [x, anotherShade(x)] : [x])))}
            >
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {isStone(row) ? "Another block or lot came" : "Came in another shade"}
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  ) : null;
}
/** The same item again, for the part that came in another shade or from another block. It becomes its own batch. */
function anotherShade(row: any) {
  return { ...row, rowId: `${row.productId}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, boxes: "", loosePieces: "", damagedQuantity: "", damageReason: "", supplierBatch: "", shade: "", shadeNotMarked: false, ...(isStone(row) ? { stone: newStoneEntry() } : {}) };
}
/** What a manual receipt row still needs, in words, or nothing. The server asks the same. */
export function receiptRowProblem(row: any): string {
  const name = row.name || row.sku;
  if (isStone(row) && entryProblem(row.stone)) return `${name}: ${entryProblem(row.stone)}`;
  if (enteredBaseQuantity(row) <= 0) return `${name}: enter the quantity that came.`;
  if (String(row.category || "").toLowerCase() === "tiles" && !shadeAnswered(row)) return `${name}: write the shade from the box, or tick "No shade on the box".`;
  if (Number(row.damagedQuantity || 0) > enteredBaseQuantity(row)) return `${name}: damaged cannot be more than received.`;
  if (Number(row.damagedQuantity || 0) > 0 && !row.damageReason) return `${name}: choose why ${row.damagedQuantity} came damaged.`;
  return "";
}
export function updateRows(setRows: any, id: string, patch: any) {
  setRows((rows: any[]) =>
    rows.map((row) => (rowId(row) === id ? { ...row, ...patch } : row)),
  );
}
/** What was entered, in stock units; sq ft for stone. */
export function enteredBaseQuantity(line: any) {
  if (isStone(line)) return entrySqft(line.stone);
  return String(line.category || "").toLowerCase() === "tiles"
    ? Number(line.boxes || 0) * Math.max(1, Number(line.piecesPerPack || 1)) +
        Number(line.loosePieces || 0)
    : Number(line.quantity || 0);
}
export function Field({ label, children }: any) {
  return (
    <label className="block text-[13px] font-medium text-[var(--ink-3)]">
      {label}
      <div className="mt-1">{children}</div>
    </label>
  );
}

/** A new editable line for a product picked from search. */
/** `total`: a purchase order is written in total sq ft; slab sizes are known when the stone arrives. */
export function productLine(product: any, entry: 'slabs' | 'total' = 'slabs') {
  return {
    productId: product.id,
    sku: product.sku,
    internalCode: product.internalCode,
    name: product.name,
    category: product.category,
    baseUom: product.baseUom || "PC",
    piecesPerPack: Number(product.piecesPerPack || 1),
    purchaseUom: product.purchaseUom || product.unit || "PC",
    allowLoose: product.allowLoose !== false,
    boxes: "",
    loosePieces: "",
    quantity: "1",
    ...(isStone(product) ? { stone: { ...newStoneEntry(), mode: entry } } : {}),
    enteredUnitCost: "",
    rateUom: product.purchaseUom || product.unit || "PC",
    damagedQuantity: "",
    supplierBatch: "",
    shade: "",
    shadeNotMarked: false,
    damageReason: "",
    caliber: "",
    grade: "",
  };
}

/** What the API takes for one line of a PO or manual GRN. */
export function linePayload(line: any, canEnterRate: boolean) {
  // "+ New one-off item" row of a manual GRN: the item is created by the same GRN.
  if (line.newOneOff) return oneOffGrnPayload(line, canEnterRate);
  const tile = String(line.category || "").toLowerCase() === "tiles";
  const cost = canEnterRate && line.enteredUnitCost !== "" ? {
    enteredUnitCost: Number(line.enteredUnitCost),
    rateUom: line.rateUom || line.purchaseUom || line.baseUom || "PC",
  } : {};
  if (isStone(line)) return {
    productId: line.productId,
    ...entryPayload(line.stone),
    ...cost,
    damagedQuantity: Number(line.damagedQuantity || 0),
    damageReason: line.damageReason || undefined,
    supplierBatch: line.supplierBatch || undefined,
  };
  return tile
    ? {
        productId: line.productId,
        boxes: Number(line.boxes || 0),
        loosePieces: Number(line.loosePieces || 0),
        piecesPerPack: line.piecesPerPack,
        ...cost,
        damagedQuantity: Number(line.damagedQuantity || 0),
        supplierBatch: line.supplierBatch || undefined,
        ...shadePayload(line),
        damageReason: line.damageReason || undefined,
        caliber: line.caliber || undefined,
        grade: line.grade || undefined,
      }
    : {
        productId: line.productId,
        quantity: Number(line.quantity || 0),
        receivedQuantity: Number(line.quantity || 0),
        ...cost,
        damagedQuantity: Number(line.damagedQuantity || 0),
        damageReason: line.damageReason || undefined,
        supplierBatch: line.supplierBatch || undefined,
      };
}
