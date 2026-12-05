"use client";

import { useEffect, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { oneOffGrnPayload } from "@/components/quick-add/one-off-grn";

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
                  {p.sku} · {p.category} · {p.piecesPerPack || 1} pc/
                  {p.purchaseUom || p.unit}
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
export function LineEditor({ rows, setRows, mode, canViewCost }: any) {
  return rows.length ? (
    <div className="mt-4 space-y-3">
      {rows.map((row: any) => (
        <div
          key={row.productId}
          className="rounded-md border border-[var(--line)] p-3"
        >
          <div className="flex items-start justify-between">
            <div>
              <b className="text-sm">
                {row.internalCode || row.sku} · {row.name}
              </b>
              <p className="text-xs text-[var(--ink-4)]">
                {row.category} · {row.piecesPerPack} pc/{row.purchaseUom}
              </p>
            </div>
            <button
              type="button"
              aria-label={`Remove ${row.sku}`}
              onClick={() =>
                setRows((all: any[]) =>
                  all.filter((x) => x.productId !== row.productId),
                )
              }
              className="p-2 text-red-700"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {String(row.category).toLowerCase() === "tiles" ? (
              <>
                <Field label="Boxes">
                  <Input
                    type="number"
                    min="0"
                    value={row.boxes}
                    onChange={(e) =>
                      updateRows(setRows, row.productId, {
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
                      updateRows(setRows, row.productId, {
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
                    updateRows(setRows, row.productId, {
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
                <Field label={mode === "manual" ? "Inward supplier rate ₹" : "PO supplier rate ₹ (optional)"}>
                  <Input
                    type="number"
                    min="0.0001"
                    step="0.01"
                    value={row.enteredUnitCost}
                    onChange={(e) =>
                      updateRows(setRows, row.productId, {
                        enteredUnitCost: e.target.value,
                      })
                    }
                    placeholder={mode === "manual" ? "Enter rate ₹" : "Can be added at inward"}
                    data-needs-value={mode === "manual" ? true : undefined}
                  />
                </Field>
                <Field label="Rate UOM">
                  <SearchableSelect
                    value={row.rateUom || row.purchaseUom || row.baseUom || "PC"}
                    onValueChange={(value) => updateRows(setRows, row.productId, { rateUom: value })}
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
                </Field>
              </>
            ) : null}
            {mode === "manual" ? (
              <>
                <Field label="Damaged pc">
                  <Input
                    type="number"
                    min="0"
                    value={row.damagedQuantity}
                    onChange={(e) =>
                      updateRows(setRows, row.productId, {
                        damagedQuantity: e.target.value,
                      })
                    }
                    placeholder="0"
                  />
                </Field>
                <Field label="Batch / shade">
                  <Input
                    value={row.supplierBatch}
                    onChange={(e) =>
                      updateRows(setRows, row.productId, {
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
            <div className="mt-2 grid grid-cols-3 gap-2">
              <Field label="Shade">
                <Input
                  value={row.shade}
                  onChange={(e) =>
                    updateRows(setRows, row.productId, {
                      shade: e.target.value,
                    })
                  }
                />
              </Field>
              <Field label="Caliber">
                <Input
                  value={row.caliber}
                  onChange={(e) =>
                    updateRows(setRows, row.productId, {
                      caliber: e.target.value,
                    })
                  }
                />
              </Field>
              <Field label="Grade">
                <Input
                  value={row.grade}
                  onChange={(e) =>
                    updateRows(setRows, row.productId, {
                      grade: e.target.value,
                    })
                  }
                />
              </Field>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  ) : null;
}
export function updateRows(setRows: any, id: string, patch: any) {
  setRows((rows: any[]) =>
    rows.map((row) => (row.productId === id ? { ...row, ...patch } : row)),
  );
}
export function enteredBaseQuantity(line: any) {
  return String(line.category || "").toLowerCase() === "tiles"
    ? Number(line.boxes || 0) * Math.max(1, Number(line.piecesPerPack || 1)) +
        Number(line.loosePieces || 0)
    : Number(line.quantity || 0);
}
export function Field({ label, children }: any) {
  return (
    <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">
      {label}
      <div className="mt-1">{children}</div>
    </label>
  );
}

/** A new editable line for a product picked from search. */
export function productLine(product: any) {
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
    enteredUnitCost: "",
    rateUom: product.purchaseUom || product.unit || "PC",
    damagedQuantity: "",
    supplierBatch: "",
    shade: "",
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
  return tile
    ? {
        productId: line.productId,
        boxes: Number(line.boxes || 0),
        loosePieces: Number(line.loosePieces || 0),
        piecesPerPack: line.piecesPerPack,
        ...cost,
        damagedQuantity: Number(line.damagedQuantity || 0),
        supplierBatch: line.supplierBatch || undefined,
        shade: line.shade || undefined,
        caliber: line.caliber || undefined,
        grade: line.grade || undefined,
      }
    : {
        productId: line.productId,
        quantity: Number(line.quantity || 0),
        receivedQuantity: Number(line.quantity || 0),
        ...cost,
        damagedQuantity: Number(line.damagedQuantity || 0),
        supplierBatch: line.supplierBatch || undefined,
      };
}
