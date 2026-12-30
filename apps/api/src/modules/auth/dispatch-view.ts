import { DISPATCH_ROLE } from './rbac';

/**
 * What the Dispatch role may see (client requirement, 29 Dec 2026): goods and quantities, never money,
 * purchase orders, commission or the sales audit. Two locks sit here, besides the rights in rbac.ts:
 *  1. only the root fields below run for a dispatch user, whatever screen or tool sends the request;
 *  2. a reply on its way to a dispatch user loses every amount of money and purchase order number left in it.
 * A new query is therefore closed to dispatch until it is added here on purpose.
 */
export const isDispatchUser = (user: { role?: string | null } | null | undefined) => user?.role === DISPATCH_ROLE;

const DISPATCH_FIELDS = new Set([
  '__typename', '__schema', '__type',
  // Their own session, profile and shared small things.
  'login', 'logout', 'me', 'sessionStatus', 'keepSessionAlive', 'changeMyPassword', 'updateMyProfile', 'uploadStoredAsset', 'requestPasswordReset', 'resetPassword',
  'documentSettings', 'reasonChoices', 'listViews', 'saveListView', 'deleteListView', 'searchEverything',
  'notifications', 'notificationInbox', 'unreadNotificationCount', 'updateNotifications', 'updateNotificationPreferences', 'markNotificationRead',
  // Dispatch desk and slips.
  'dispatchDesk', 'dispatchDeskList', 'dispatchBoard', 'dispatchBatchChoices', 'dispatchLoadPreview', 'makeDispatchLoad', 'makeDispatchSlip', 'changeLoadTransport', 'markSlipsLeft',
  'confirmDeliveries', 'confirmPartDelivery', 'confirmDelivery', 'swapHeldBatch', 'dispatchQueue', 'reservedDispatchLines', 'dispatchJobs', 'dispatchJob', 'dispatchChallans', 'dispatchChallan',
  'pickLists', 'createPickList', 'transitionPickList', 'createDispatchJob', 'updateDispatchJob', 'createChallan', 'updateChallanTransport', 'updateChallanStatus', 'cancelChallan', 'reportFailedDelivery',
  // Vehicles and trips, without what they cost.
  'transportChoices', 'transportTrips', 'transportTrip', 'tripSheet', 'transportFleet', 'saveTransporter', 'saveVehicle', 'setItemWeight', 'setTripStops', 'saveSlipPapers', 'markTripBack',
  // Goods coming in, and the daily list of goods held for orders.
  'inwardBoard', 'recordInward', 'stockBookings', 'acknowledgeStockBookings', 'reserveSheet', 'freeAndReserved', 'reservedFor',
  // Goods coming back.
  'returnOrders', 'returnableDispatchLines', 'createReturnOrder', 'stockLocations',
]);

export const dispatchMayRun = (field: string) => DISPATCH_FIELDS.has(field);

/** Words that make a key about money, wherever they stand in it: unitPrice, freightCost, gstAmount, seesCost. */
const MONEY_WORDS = new Set('amount amounts price prices rate rates cost costs costing margin discount discounts mrp nrp gst tax taxes taxable invoice invoices invoiced commission payment payments refund refunds refunded credit credits balance balances advance advances freight subtotal profit money paid unpaid rupees'.split(' '));
const NOT_MONEY = new Set(['gstin', 'gstNumber', 'gstNo', 'balanceQuantity']);
const MONEY_KEYS = new Set([
  'due', 'collect', 'collected', 'nothingToPay', 'grandTotal', 'lineTotal', 'orderTotal', 'grossLineTotal', 'oldOrderTotal', 'newOrderTotal', 'oldLineTotal', 'newLineTotal',
  // Purchase orders and who the goods are bought from.
  'poNumber', 'poNumbers', 'purchaseOrder', 'purchaseOrders', 'purchaseOrderId', 'purchaseOrderLineId', 'purchaseOrderNumber', 'vendor', 'vendorId', 'vendorName', 'supplierName', 'supplier',
]);
/** The counts on the desk and trip list use such words as names of a number of rows. */
const COUNT_PARENTS = new Set(['counts', 'flagCounts']);

const wordsOf = (key: string) => key.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_-]+/);
function isMoneyKey(key: string, holder: Record<string, unknown>) {
  if (NOT_MONEY.has(key)) return false;
  if (MONEY_KEYS.has(key)) return true;
  // A page says how many rows it has in `total`; a line of goods says what it costs.
  if (key === 'total') return 'sku' in holder || 'qty' in holder || 'quantity' in holder;
  const words = wordsOf(key);
  return words.some((word) => MONEY_WORDS.has(word)) || (words.length > 1 && words[words.length - 1] === 'value');
}

const AMOUNT_TEXT = /(?:₹|\bRs\.?|\bINR)\s*-?[\d,]+(?:\.\d+)?(?:\s*(?:lakh|crore|k|L|Cr)\b)?/gi;
const PO_TEXT = /\bPO[/-][A-Z0-9/-]*\d\b/g;

export function textWithoutMoney(text: string) {
  return text.replace(AMOUNT_TEXT, '(amount hidden)').replace(PO_TEXT, 'the supplier order');
}

/** An order opens on the dispatch desk for dispatch: the order page itself is about money. */
const dispatchHref = (href: string) => {
  const order = /^\/dashboard\/orders\/([\w-]+)/.exec(href)?.[1];
  if (order && order !== 'new') return `/dashboard/dispatch?order=${order}`;
  if (/^\/dashboard\/(orders|payments|procurement|quotes|pending-inward|customers|products|documents|reports|approvals)\b/.test(href)) return '/dashboard/dispatch';
  return href;
};

/** The same reply without money. Works on a copy: replies can share objects with caches. */
export function withoutMoney<T>(value: T, parent = ''): T {
  if (typeof value === 'string') return textWithoutMoney(value) as any;
  if (Array.isArray(value)) return value.map((item) => withoutMoney(item, parent)) as any;
  if (!value || typeof value !== 'object' || value instanceof Date || Buffer.isBuffer(value) || typeof (value as any).toJSON === 'function') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!COUNT_PARENTS.has(parent) && isMoneyKey(key, value as Record<string, unknown>)) continue;
    out[key] = key === 'href' && typeof item === 'string' ? dispatchHref(item) : withoutMoney(item, key);
  }
  return out as any;
}
