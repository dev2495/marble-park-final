import { indiaCalendarDay } from '../common/india-day';
import type { PrismaService } from '../prisma/prisma.service';
import { REASON_GROUPS, REASON_USES, reasonUse } from '../reasons/reason-uses';

/** Most reasons one report reads; past this the report says so instead of quietly leaving some out. */
const CAP = 20000;
const OTHER = 'other';
const n = (value: unknown) => Number(value || 0) || 0;
const day = (value: Date) => indiaCalendarDay(value);
const useLabel = (key: string) => reasonUse(key)?.label || key;

/** How a record behind a reason is named, and where it opens. The key is the entityType saved with the reason. */
type Source = { model: string; select: Record<string, any>; name: (row: any) => string; href: (row: any) => string };
const RECORDS: Record<string, Source> = {
  SalesOrder: { model: 'salesOrder', select: { orderNumber: true }, name: (row) => row.orderNumber, href: (row) => `/dashboard/orders/${row.id}` },
  Quote: { model: 'quote', select: { quoteNumber: true }, name: (row) => row.quoteNumber, href: (row) => `/dashboard/quotes/${row.id}` },
  LeadIntent: { model: 'leadIntent', select: { intentType: true }, name: () => 'Quote request', href: (row) => `/dashboard/intents/${row.id}` },
  DispatchChallan: { model: 'dispatchChallan', select: { challanNumber: true, salesOrderId: true }, name: (row) => row.challanNumber, href: (row) => (row.salesOrderId ? `/dashboard/orders/${row.salesOrderId}` : '/dashboard/dispatch') },
  DispatchLoad: { model: 'dispatchLoad', select: { loadNumber: true }, name: (row) => row.loadNumber, href: (row) => `/dashboard/transport/trip/${row.id}` },
  FreightPayment: { model: 'freightPayment', select: { paymentNumber: true }, name: (row) => row.paymentNumber, href: (row) => `/dashboard/transport?tab=pay&search=${encodeURIComponent(row.paymentNumber)}` },
  ReturnOrder: { model: 'returnOrder', select: { returnNumber: true, salesOrderId: true }, name: (row) => row.returnNumber, href: (row) => (row.salesOrderId ? `/dashboard/orders/${row.salesOrderId}` : '/dashboard/returns') },
  StockCountSession: { model: 'stockCountSession', select: { countNumber: true }, name: (row) => row.countNumber, href: (row) => `/dashboard/inventory/stock-count?recordId=${row.id}` },
  StockAdjustmentApproval: { model: 'stockAdjustmentApproval', select: { product: { select: { sku: true } } }, name: (row) => row.product?.sku || 'Stock correction', href: (row) => `/dashboard/inventory/control?recordId=${row.id}` },
  InventoryLot: { model: 'inventoryLot', select: { lotNumber: true, product: { select: { sku: true } } }, name: (row) => row.lotNumber, href: (row) => `/dashboard/inventory?search=${encodeURIComponent(row.product?.sku || '')}` },
  OpeningStockSession: { model: 'openingStockSession', select: { sessionNumber: true }, name: (row) => row.sessionNumber, href: (row) => `/dashboard/inventory/opening-stock?recordId=${row.id}` },
  StockTransfer: { model: 'stockTransfer', select: { transferNumber: true }, name: (row) => row.transferNumber, href: () => '/dashboard/inventory/transfers' },
  InventoryPeriodClose: { model: 'inventoryPeriodClose', select: { periodKey: true }, name: (row) => row.periodKey, href: () => '/dashboard/inventory/reconciliation' },
  DisplaySample: { model: 'displaySample', select: { sampleNumber: true }, name: (row) => row.sampleNumber, href: (row) => `/dashboard/inventory/display-assets?recordId=${row.id}` },
  InternalLabelPrintRun: { model: 'internalLabelPrintRun', select: { runNumber: true }, name: (row) => row.runNumber, href: () => '/dashboard/inventory/labels' },
  InternalLabelInstance: { model: 'internalLabelInstance', select: { labelCode: true }, name: (row) => row.labelCode, href: () => '/dashboard/inventory/labels' },
  SupplierReturn: { model: 'supplierReturn', select: { returnNumber: true }, name: (row) => row.returnNumber, href: (row) => `/dashboard/supplier-returns?id=${row.id}` },
  PurchaseOrder: { model: 'purchaseOrder', select: { poNumber: true }, name: (row) => row.poNumber, href: (row) => `/dashboard/procurement/po/${row.id}` },
  GoodsReceiptNote: { model: 'goodsReceiptNote', select: { grnNumber: true, purchaseOrderId: true }, name: (row) => row.grnNumber, href: (row) => (row.purchaseOrderId ? `/dashboard/procurement/po/${row.purchaseOrderId}` : '/dashboard/procurement?view=history') },
  CustomerPayment: { model: 'customerPayment', select: { receiptNumber: true, customerId: true }, name: (row) => row.receiptNumber, href: (row) => `/dashboard/payments?customerId=${row.customerId}` },
  PaymentRequest: { model: 'paymentRequest', select: { customerId: true }, name: () => 'Payment entered', href: (row) => `/dashboard/payments?customerId=${row.customerId}` },
  SalesInvoice: { model: 'salesInvoice', select: { invoiceNumber: true, salesOrderId: true }, name: (row) => row.invoiceNumber, href: (row) => `/dashboard/orders/${row.salesOrderId}` },
  Customer: { model: 'customer', select: { name: true }, name: (row) => row.name, href: (row) => `/dashboard/customers?search=${encodeURIComponent(row.name)}` },
  Product: { model: 'product', select: { sku: true }, name: (row) => row.sku, href: (row) => `/dashboard/inventory?search=${encodeURIComponent(row.sku)}` },
  ReportingTarget: { model: 'reportingTarget', select: { metricKey: true }, name: () => 'Sales target', href: () => '/dashboard/reports/setup' },
};
const FALLBACK: Record<string, { name: string; href: string }> = { ProductMrpBulkUpdate: { name: 'MRP file', href: '/dashboard/master-data/pricing-readiness' } };

/** The amount saved with these is what goods or freight cost us, so it needs more than a sales or finance right. */
const AT_COST = ['SupplierReturn']; const FREIGHT = ['DispatchLoad', 'FreightPayment', 'GoodsReceiptNote'];
export type SeesAmounts = { money: boolean; cost: boolean; freight: boolean };
const mayRead = (row: any, sees: SeesAmounts) => sees.money && (!AT_COST.includes(row.entityType) || sees.cost) && (!FREIGHT.includes(row.entityType) || sees.cost || sees.freight);

/** Stone was counted in hundredths of a sq ft when the reason was saved; the report reads sq ft. */
const inSqft = (row: any) => String(row.unit || '').toUpperCase() === 'SQFT100';
const quantityOf = (row: any) => (inSqft(row) ? n(row.quantity) / 100 : n(row.quantity));
const unitOf = (row: any) => (inSqft(row) || String(row.unit || '').toUpperCase() === 'SQFT' ? 'sq ft' : String(row.unit || '').toLowerCase());

/** "12 pc, 3 box": quantities add up only within one unit. */
function quantityText(rows: any[]) {
  const byUnit = new Map<string, number>();
  for (const row of rows) if (row.quantity != null) byUnit.set(unitOf(row), (byUnit.get(unitOf(row)) || 0) + quantityOf(row));
  return Array.from(byUnit.entries()).map(([unit, total]) => `${total.toLocaleString('en-IN', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}`).join(', ');
}

async function recordNames(prisma: PrismaService, rows: any[]) {
  const names = new Map<string, { name: string; href: string }>();
  const idsByType = new Map<string, Set<string>>();
  for (const row of rows) idsByType.set(row.entityType, (idsByType.get(row.entityType) || new Set()).add(row.entityId));
  await Promise.all(Array.from(idsByType.entries()).map(async ([type, ids]) => {
    const source = RECORDS[type];
    if (!source) return;
    const found: any[] = await (prisma as any)[source.model].findMany({ where: { id: { in: Array.from(ids) } }, select: { id: true, ...source.select } });
    for (const row of found) names.set(`${type}:${row.id}`, { name: source.name(row) || 'Record', href: source.href(row) });
  }));
  return (row: any) => names.get(`${row.entityType}:${row.entityId}`) || FALLBACK[row.entityType] || { name: 'Record no longer here', href: '' };
}

/**
 * Why things were cancelled, changed or sent back: how often each reason was given, the quantity and money
 * behind it, and the records. Tabs: by reason, every record, and the notes staff typed under "Other",
 * so a common one can be added to the list.
 */
export async function reasonsReport(prisma: PrismaService, range: { from: Date; to: Date; label: string }, filters: { use?: string; reason?: string; tab?: string }, sees: SeesAmounts) {
  const showMoney = sees.money;
  // Without a sales or finance right: no rupee amounts, and none of the lists that are about money.
  const uses = REASON_USES.filter((row) => showMoney || row.group !== 'Money');
  const use = filters.use && uses.some((row) => row.key === filters.use) ? filters.use : undefined;
  const period = { createdAt: { gte: range.from, lt: range.to } };
  const [found, master] = await Promise.all([
    prisma.reasonUse.findMany({ where: { ...period, use: use || { in: uses.map((row) => row.key) } }, orderBy: { createdAt: 'desc' }, take: CAP + 1 }),
    prisma.reasonCode.findMany({ select: { id: true, use: true, label: true, code: true } }),
  ]);
  const cut = found.length > CAP;
  const inList = found.slice(0, CAP).map((row) => (mayRead(row, sees) ? row : { ...row, amount: null }));
  const masterById = new Map(master.map((row) => [row.id, row]));
  // A renamed reason is one reason: it is shown with the wording on the list today.
  const labelOf = (row: any) => (row.reasonCodeId ? masterById.get(row.reasonCodeId)?.label || row.label : 'Other (typed)');
  const keyOf = (row: any) => `${row.use}:${row.reasonCodeId || OTHER}`;
  const rows = filters.reason ? inList.filter((row) => (row.reasonCodeId || OTHER) === filters.reason) : inList;

  const groups = new Map<string, any[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) || []), row]);
  const byReason = Array.from(groups.entries()).map(([key, uses]) => {
    const amounts = uses.filter((row) => row.amount != null);
    return {
      id: key, reason: labelOf(uses[0]), list: useLabel(uses[0].use), code: masterById.get(uses[0].reasonCodeId || '')?.code || '', times: uses.length,
      quantity: quantityText(uses), amount: amounts.length ? Math.round(amounts.reduce((sum, row) => sum + n(row.amount), 0) * 100) / 100 : null, last: day(uses[0].createdAt),
      href: `/dashboard/reports/reasons?tab=records&use=${uses[0].use}&reason=${uses[0].reasonCodeId || OTHER}`,
    };
  }).sort((a, b) => b.times - a.times || a.reason.localeCompare(b.reason));

  const typed = rows.filter((row) => !row.reasonCodeId);
  const notes = new Map<string, any[]>();
  for (const row of typed) { const key = `${row.use}:${row.note.toLowerCase()}`; notes.set(key, [...(notes.get(key) || []), row]); }
  const tabs = [
    { id: 'reasons', label: 'By reason', count: byReason.length },
    { id: 'records', label: 'Every record', count: rows.length },
    { id: 'typed', label: 'Typed by staff', count: notes.size },
  ];
  const tab = tabs.some((row) => row.id === filters.tab) ? filters.tab! : 'reasons';

  let table: any;
  if (tab === 'records') {
    const [recordOf, people] = await Promise.all([
      recordNames(prisma, rows),
      prisma.user.findMany({ where: { id: { in: Array.from(new Set(rows.map((row) => row.actorUserId))) } }, select: { id: true, name: true } }),
    ]);
    const nameOf = new Map(people.map((row) => [row.id, row.name]));
    table = {
      title: 'Every record', exportName: 'reasons-records', empty: 'No record has this reason in this period.',
      columns: [{ key: 'date', label: 'Date', kind: 'date' }, { key: 'record', label: 'Record', mono: true }, { key: 'reason', label: 'Reason' }, { key: 'note', label: 'Note' }, { key: 'list', label: 'Used for' }, { key: 'quantity', label: 'Quantity', kind: 'num' }, { key: 'unit', label: 'Unit' }, { key: 'amount', label: 'Amount ₹', kind: 'inr' }, { key: 'by', label: 'Given by' }],
      rows: rows.map((row) => {
        const record = recordOf(row);
        return { id: row.id, date: day(row.createdAt), record: record.name, reason: labelOf(row), note: row.note, list: useLabel(row.use), quantity: row.quantity == null ? null : quantityOf(row), unit: unitOf(row), amount: row.amount == null ? null : n(row.amount), by: nameOf.get(row.actorUserId) || 'System', href: record.href };
      }),
    };
  } else if (tab === 'typed') {
    table = {
      title: 'Reasons typed by staff', exportName: 'reasons-typed', empty: 'Nobody typed a reason in this period. Everything was picked from the list.',
      columns: [{ key: 'note', label: 'What was typed' }, { key: 'list', label: 'Used for' }, { key: 'times', label: 'Times', kind: 'num' }, { key: 'last', label: 'Last used', kind: 'date' }],
      rows: Array.from(notes.entries()).map(([key, uses]) => ({ id: key, note: uses[0].note || '(blank)', list: useLabel(uses[0].use), times: uses.length, last: day(uses[0].createdAt), href: `/dashboard/reports/reasons?tab=records&use=${uses[0].use}&reason=${OTHER}` }))
        .sort((a, b) => b.times - a.times || b.last.localeCompare(a.last)),
    };
  } else {
    table = {
      title: 'Reasons given', exportName: 'reasons', empty: 'No reason was given in this period.',
      columns: [{ key: 'reason', label: 'Reason' }, { key: 'list', label: 'Used for' }, { key: 'code', label: 'Code', mono: true }, { key: 'times', label: 'Times used', kind: 'num' }, { key: 'quantity', label: 'Quantity' }, { key: 'amount', label: 'Amount ₹', kind: 'inr' }, { key: 'last', label: 'Last used', kind: 'date' }],
      rows: byReason,
    };
  }
  if (!showMoney) table.columns = table.columns.filter((column: any) => column.key !== 'amount');
  const most = byReason[0];
  return {
    notices: cut ? [{ level: 'partial', text: `Only the newest ${CAP.toLocaleString('en-IN')} reasons are counted. Choose a shorter period or one list.` }] : [],
    choices: {
      uses: REASON_GROUPS.map((group) => ({ group, uses: uses.filter((row) => row.group === group).map((row) => ({ key: row.key, label: row.label })) })).filter((row) => row.uses.length),
      reasons: use ? [...master.filter((row) => row.use === use).map((row) => ({ id: row.id, label: row.label })).sort((a, b) => a.label.localeCompare(b.label)), { id: OTHER, label: 'Other (typed)' }] : [],
    },
    empty: inList.length ? null : { title: 'No reasons in this period', body: 'Each time someone cancels, returns, corrects or changes something and gives a reason, it is counted here.' },
    kpis: [
      { key: 'times', label: 'Reasons given', value: rows.length, format: 'num', sub: range.label },
      { key: 'most', label: 'Given most', value: most?.reason || 'None yet', format: 'text', sub: most ? `${most.times} times, ${most.list.toLowerCase()}` : '' },
      { key: 'typed', label: 'Typed, not picked', value: rows.length ? typed.length / rows.length : null, format: 'pct', sub: `${typed.length} of ${rows.length}` },
    ],
    charts: tab === 'reasons' && byReason.length > 1 ? [{ key: 'top', type: 'hbar', span: 'full', title: 'Reasons given most', sub: 'Times used', kind: 'num', rowH: 34, rows: byReason.slice(0, 10).map((row) => ({ label: use ? row.reason : `${row.reason} (${row.list})`, v: row.times })) }] : [],
    tabs, tab, tabNote: tab === 'typed' && notes.size ? { severity: 'Info', text: 'If the same words come up often, add them to the list in Master Data, Reasons.' } : undefined,
    table,
  };
}
