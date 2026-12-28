const INVENTORY_COST_KEYS = new Set([
  'unitCost', 'netUnitCost', 'enteredUnitCost', 'rateUomFactor', 'effectiveUnitCost', 'skuCost', 'onHandValue', 'availableValue',
  'valueAtCost', 'costSnapshot', 'costSnapshotSource', 'costSnapshotAt',
  'capturedCost', 'margin', 'marginPercent', 'grossMargin',
  'stockValue', 'totalValue', 'varianceValue', 'inventoryValue', 'activePurchaseOrderValue',
  'openCommitment', 'commitment',
  'freightUnitCost', 'freightAmount', 'freightCost', 'freightShare',
  'enteredRate', 'poUnitCost', 'poNetUnitCost', 'poEnteredRate', 'normalizedBaseUnitCost', 'netBaseUnitCost', 'preDiscountBaseUnitCost',
]);

const PROCUREMENT_VALUE_KEYS = new Set([
  ...INVENTORY_COST_KEYS,
  'subtotal', 'discountAmount', 'taxableValue', 'taxAmount', 'grandTotal',
  'lineGross', 'lineDiscount', 'lineTotal', // a line total divided by its quantity is the rate
]);

function redact(value: any, blocked: Set<string>): any {
  if (Array.isArray(value)) return value.map((item) => redact(item, blocked));
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  if (typeof value.toJSON === 'function') return value; // a database decimal: keep it whole
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !blocked.has(key))
      .map(([key, item]) => [key, redact(item, blocked)]),
  );
}

export function canViewCommercialCost(user: { role?: string } | null | undefined) {
  return user?.role === 'admin' || user?.role === 'owner';
}

export function canManageProcurementRates(user: { role?: string; effectivePermissions?: string[] } | null | undefined) {
  return canViewCommercialCost(user)
    || Boolean(user?.effectivePermissions?.some((permission) => ['procurement.manage', 'goods_receipts.manage'].includes(permission)));
}

export function inventoryCostView<T>(value: T, user: { role?: string }): T {
  return canViewCommercialCost(user) ? value : redact(value, INVENTORY_COST_KEYS);
}

export function procurementCostView<T>(value: T, user: { role?: string; effectivePermissions?: string[] }): T {
  return canManageProcurementRates(user) ? value : redact(value, PROCUREMENT_VALUE_KEYS);
}

/** Sales staff see what is short and when it comes, not which supplier it comes from. */
const SUPPLIER_KEYS = new Set(['vendor', 'vendorId', 'vendorName', 'preferredVendorId', 'preferredVendorName', 'supplierName', 'vendors', 'vendorOptions']);

export function purchaseDemandView<T>(value: T, user: { role?: string; effectivePermissions?: string[] }): T {
  if (canManageProcurementRates(user)) return value;
  return redact(value, user?.role === 'sales' ? new Set([...PROCUREMENT_VALUE_KEYS, ...SUPPLIER_KEYS]) : PROCUREMENT_VALUE_KEYS);
}

export function assertNoCostInput(value: unknown, user: { role?: string; effectivePermissions?: string[] }, errorFactory: (message: string) => Error) {
  if (canManageProcurementRates(user)) return;
  const rows = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return []; } })() : value;
  const containsCost = Array.isArray(rows) && rows.some((row: any) => [row?.unitCost, row?.enteredUnitCost].some((cost) => cost !== undefined && cost !== null && String(cost).trim() !== ''));
  if (containsCost) throw errorFactory('Your role does not allow supplier-rate entry. Ask an administrator to grant Purchase orders or Goods receipts access.');
}
