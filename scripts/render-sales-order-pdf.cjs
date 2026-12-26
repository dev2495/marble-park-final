/* eslint-disable */
const React = require('react');
const { Document, Page, Text, View, StyleSheet, Image } = require('@react-pdf/renderer');
const { renderToBuffer } = require('./lib/render-pdf.cjs');
const { assetMime, pdfReadyImage } = require('./lib/pdf-image.cjs');
const { formatSellingQuantity, isAreaStock, areaText } = require('../packages/pricing-contract/box-quantity');
const { documentParty } = require('../packages/pricing-contract/document-party');
const { cutLines } = require('../packages/pricing-contract/stone-cuts');

// Long codes have no spaces; a hair-space break point after each separator
// (and inside very long runs) lets them wrap inside their column.
const CODE_GAP = '\u200A';
function breakable(value) {
  return String(value || '')
    .replace(/([-\/_.,])(?=\S)/g, `$1${CODE_GAP}`)
    .replace(/([^\s\u200A]{10})(?=[^\s\u200A])/g, `$1${CODE_GAP}`);
}
// Pass as hyphenationCallback: the hair spaces become plain break points, so a
// code wraps without the extra hyphen the PDF would otherwise add.
function codeBreaks(word) {
  return word.split(/(\u200A)/).filter(Boolean);
}

const colors = {
  ink: '#171412',
  paper: '#fffaf2',
  card: '#ffffff',
  line: '#eadbc8',
  muted: '#746454',
  tan: '#b88352',
  green: '#1f6b55',
  blue: '#2858d9',
  red: '#b94040',
};

const styles = StyleSheet.create({
  page: { padding: 28, paddingBottom: 48, backgroundColor: colors.paper, color: colors.ink, fontFamily: 'Helvetica' },
  rule: { height: 4, borderRadius: 99, backgroundColor: colors.ink, marginBottom: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16 },
  brandRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  logo: { width: 52, height: 52, objectFit: 'contain' },
  logoFallback: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.ink, color: colors.paper, alignItems: 'center', justifyContent: 'center' },
  logoText: { fontSize: 15, fontWeight: 900 },
  brand: { fontSize: 23, fontWeight: 900, letterSpacing: 1.2 },
  subBrand: { marginTop: 3, fontSize: 7, letterSpacing: 3.2, color: colors.tan, textTransform: 'uppercase' },
  title: { fontSize: 24, fontWeight: 900, letterSpacing: 1, textAlign: 'right' },
  small: { fontSize: 8, color: colors.muted, lineHeight: 1.35 },
  panelGrid: { flexDirection: 'row', gap: 12, marginBottom: 14 },
  panel: { flex: 1, minHeight: 78, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
  label: { fontSize: 7, fontWeight: 900, letterSpacing: 1.4, color: colors.tan, textTransform: 'uppercase' },
  value: { marginTop: 4, fontSize: 11.5, fontWeight: 900, color: colors.ink },
  badgeRow: { flexDirection: 'row', gap: 6, marginTop: 8, flexWrap: 'wrap' },
  badge: { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 999, backgroundColor: '#f7eadb', color: colors.tan, fontSize: 7, fontWeight: 900, textTransform: 'uppercase' },
  sectionTitle: { marginTop: 10, marginBottom: 7, fontSize: 10, fontWeight: 900, letterSpacing: 1.4, color: colors.ink, textTransform: 'uppercase' },
  table: { borderWidth: 1, borderColor: colors.line, borderRadius: 14, overflow: 'hidden', backgroundColor: colors.card },
  tableHeader: { flexDirection: 'row', backgroundColor: '#eadbc8', paddingVertical: 7, paddingHorizontal: 7 },
  row: { flexDirection: 'row', minHeight: 68, paddingVertical: 7, paddingHorizontal: 7, borderBottomWidth: 1, borderBottomColor: '#f1e4d5' },
  th: { fontSize: 6.6, fontWeight: 900, letterSpacing: 0.8, color: colors.muted, textTransform: 'uppercase' },
  td: { fontSize: 8.2, color: colors.ink, lineHeight: 1.25 },
  imageCol: { width: '12%' },
  descCol: { width: '31%', paddingRight: 5 },
  qtyCol: { width: '8%', textAlign: 'center' },
  moneyCol: { width: '12%', textAlign: 'right' },
  statusCol: { width: '13%', textAlign: 'center' },
  image: { width: 48, height: 48, objectFit: 'contain', borderRadius: 8, backgroundColor: '#f7eadb' },
  sku: { marginTop: 3, fontSize: 6.8, color: colors.tan, letterSpacing: 0.7 },
  meta: { marginTop: 2, fontSize: 7, color: colors.muted },
  statusReady: { color: colors.green, fontWeight: 900 },
  statusBackorder: { color: colors.red, fontWeight: 900 },
  totalsWrap: { marginTop: 14, flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  notes: { flex: 1, minHeight: 90, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
  totals: { width: 210, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 7 },
  totalLabel: { fontSize: 8.2, color: colors.muted, fontWeight: 700 },
  totalValue: { fontSize: 8.4, color: colors.ink, fontWeight: 900 },
  grand: { borderTopWidth: 2, borderTopColor: colors.ink, paddingTop: 8, marginTop: 3 },
  grandText: { fontSize: 14, fontWeight: 900 },
  footer: { position: 'absolute', bottom: 18, left: 28, right: 28, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 7, flexDirection: 'row', justifyContent: 'space-between', color: colors.tan, fontSize: 7.2 },
});

function money(value, exact = false) {
  const number = Number(value || 0);
  return `INR ${exact
    ? number.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : Math.round(number).toLocaleString('en-IN')}`;
}

function quantityText(value) {
  return String(Number(Number(value || 0).toFixed(3)));
}

function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

function safeJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

function buildAbsoluteUrl(raw, requestUrl) {
  if (!raw) return null;
  const str = String(raw);
  if (str.startsWith('http://') || str.startsWith('https://') || str.startsWith('data:')) return str;
  try { return new URL(str, requestUrl).href; } catch { return null; }
}

function mediaUrl(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(mediaUrl).find(Boolean) || null;
  if (typeof value === 'object') {
    return value.url || value.src || value.primaryUrl || value.primaryImage || value.primary || mediaUrl(value.gallery);
  }
  return null;
}

function imageSrc(line, product, requestUrl) {
  const lineMedia = safeJson(line.media, {});
  const productMedia = safeJson(product?.media, {});
  const snapshot = safeJson(line.metadata, {})?.snapshot || {};
  const raw =
    line._pdfImage ||
    line.quoteImage ||
    line.customImageUrl ||
    snapshot.quoteImage ||
    snapshot.customImageUrl ||
    mediaUrl(lineMedia) ||
    mediaUrl(snapshot.media) ||
    mediaUrl(productMedia);
  return buildAbsoluteUrl(raw, requestUrl);
}

async function embeddedImage(raw, requestUrl, apiUrl) {
  const url = buildAbsoluteUrl(raw, requestUrl);
  if (!url || url.startsWith('data:')) return url;
  const parsed = new URL(url);
  const candidates = [];
  if (parsed.pathname.startsWith('/catalogue-images/')) candidates.push(`${new URL(apiUrl).origin}${parsed.pathname}${parsed.search}`);
  else if (/^\/(?:brand|catalogue-art)\//.test(parsed.pathname)) candidates.push(`http://127.0.0.1:${process.env.PORT || 3000}${parsed.pathname}${parsed.search}`);
  candidates.push(url);
  for (const candidate of candidates) {
    try {
      const response = await fetch(candidate);
      if (!response.ok) continue;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length) continue;
      const picture = await pdfReadyImage(bytes, assetMime(candidate, response.headers.get('content-type')));
      if (picture) return `data:${picture.mime};base64,${picture.content.toString('base64')}`;
    } catch {}
  }
  return null;
}

/** The line's picture; when that file cannot be read, the next one it has, so a row is empty only when nothing works. */
async function linePicture(line, requestUrl, apiUrl) {
  const media = safeJson(line.media, {});
  const snapshot = safeJson(line.metadata, {})?.snapshot || {};
  const sources = [line.quoteImage, line.customImageUrl, mediaUrl(media), ...(Array.isArray(media.gallery) ? media.gallery.map(mediaUrl) : []), snapshot.quoteImage, snapshot.customImageUrl, mediaUrl(snapshot.media)];
  for (const source of new Set(sources.filter(Boolean))) {
    const picture = await embeddedImage(source, requestUrl, apiUrl);
    if (picture) return { _pdfImage: picture };
  }
  // Nothing could be read: say "No image" instead of leaving an empty box.
  return { _pdfImage: null, quoteImage: '', customImageUrl: '', media: null, metadata: { ...safeJson(line.metadata, {}), snapshot: { ...snapshot, quoteImage: '', customImageUrl: '', media: null } } };
}

function normalizeLines(lines) {
  const parsed = safeJson(lines, []);
  return Array.isArray(parsed) ? parsed : [];
}

function qtyOf(line) {
  return Number(line.qty || line.quantity || 0);
}

function rateOf(line) {
  const price = Number(line.price || line.sellPrice || 0);
  const discount = Number(line.discountPercent || line.discount || 0);
  const special = Number(line.specialRate || line.specialPrice || 0);
  return special > 0 ? special : price * (1 - discount / 100);
}

// Current orders store the priced quote line: its payable total is already
// computed for the billed quantity (PC, SQFT or SQM for tiles). Only legacy
// lines without that total fall back to stock quantity x rate.
function linePricing(line) {
  const stockQty = qtyOf(line);
  const gross = Number(line.grossLineTotal ?? line.lineTotal);
  if (line.grossLineTotal != null && Number.isFinite(gross) && gross >= 0) {
    const basis = String(line.priceRateBasis || line.rateBasis || 'BOX').toUpperCase();
    const unit = String(line.pricingUom || line.priceUom || (basis === 'PIECE' ? 'PC' : basis === 'AREA' ? 'SQFT' : line.unit || 'BOX')).toUpperCase().replace('M2', 'SQM');
    const saved = Number(line.pricingQuantity);
    const coverage = Number(line.pricingCoveragePerPack) || Number(line.coveragePerPack || 0) * (unit === 'SQM' ? 0.09290304 : 1);
    const billed = Number.isFinite(saved) && saved > 0 ? saved
      : basis === 'PIECE' ? stockQty * Number(line.piecesPerPack || line.pcsPerBox || 1)
        : basis === 'AREA' ? stockQty * coverage : stockQty;
    return { modern: true, billed, unit, mrp: line.mrpInclusive ?? line.mrp, rate: billed > 0 ? gross / billed : 0, amount: gross };
  }
  const rate = rateOf(line);
  return { modern: false, billed: stockQty, unit: String(line.unit || 'PC').toUpperCase(), mrp: line.mrp, rate, amount: stockQty * rate };
}

function groupByArea(lines) {
  const groups = new Map();
  for (const line of lines) {
    const area = String(line.area || line.room || line.section || 'General Selection').trim() || 'General Selection';
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push({ ...line, area });
  }
  return Array.from(groups.entries()).map(([area, rows]) => ({ area, rows }));
}

function aggregateChallanQty(challans) {
  const byProduct = new Map();
  for (const challan of challans || []) {
    for (const line of normalizeLines(challan.lines)) {
      const key = line.productId || line.sku || line.name;
      if (!key) continue;
      byProduct.set(key, (byProduct.get(key) || 0) + qtyOf(line));
    }
  }
  return byProduct;
}

async function graphqlRequest(apiUrl, query, variables, token) {
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ query, variables }),
  });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) {
    throw new Error(payload.errors?.[0]?.message || `GraphQL request failed (${response.status})`);
  }
  return payload.data;
}

function requiredSessionToken() {
  const token = String(process.env.PDF_SESSION_TOKEN || '').trim();
  if (!token) throw new Error('Login required');
  return token;
}

async function fetchOrder(id, apiUrl) {
  const token = requiredSessionToken();
  const data = await graphqlRequest(
    apiUrl,
    `query SalesOrderPdfData($id: ID!) {
      salesOrder(id: $id)
      documentSettings { data }
    }`,
    { id },
    token,
  );
  const order = data?.salesOrder;
  if (!order) throw new Error('Sales order not found');

  let quote = null;
  try {
    if (!order.quoteId) throw new Error('Direct sales order');
    const quoteData = await graphqlRequest(
      apiUrl,
      `query QuoteForSalesOrderPdf($id: ID!) {
        quote(id: $id) {
          id
          quoteNumber
          notes
          lines
          quoteMeta
          displayMode
        }
      }`,
      { id: order.quoteId },
      token,
    );
    quote = quoteData?.quote || null;
  } catch {
    quote = null;
  }

  // Real quantities sent per order line (selling units), for the "Sent" and "Bal" columns.
  let dispatched = [];
  try {
    const sentData = await graphqlRequest(apiUrl, `query SalesOrderPdfDispatched($id: ID!) { salesOrderDispatchedQuantities(salesOrderId: $id) }`, { id }, token);
    dispatched = Array.isArray(sentData?.salesOrderDispatchedQuantities) ? sentData.salesOrderDispatchedQuantities : [];
  } catch {
    dispatched = [];
  }

  return {
    order,
    quote,
    customer: order.customer || null,
    owner: order.owner || null,
    settings: data.documentSettings?.data || null,
    products: [],
    // Stock held for this order per product: quantity reserved against quantity still on backorder.
    reservations: Array.isArray(order.reservations) ? order.reservations : null,
    challans: [],
    dispatched,
  };
}

function buildDocument(payload, requestUrl) {
  const e = React.createElement;
  const { order, quote, customer, owner, settings, products, reservations, challans, dispatched: sentRows, logoData } = payload;
  // Sent per order line (by line key), and per product as a fallback for older lines without a key.
  const sentByLineKey = new Map();
  const sentByProduct = new Map();
  for (const sent of sentRows || []) {
    const quantity = Number(sent.sentQuantity || 0);
    if (sent.lineKey) sentByLineKey.set(String(sent.lineKey), (sentByLineKey.get(String(sent.lineKey)) || 0) + quantity);
    const productKey = sent.productId || sent.sku;
    if (productKey) sentByProduct.set(productKey, (sentByProduct.get(productKey) || 0) + quantity);
  }
  // Pieces per box per order line, as the API counts stock (boxed tiles only; else 1).
  const factorByLineKey = new Map();
  const factorByProduct = new Map();
  // Tiles sold by the piece (factor 1) still read in boxes of piecesPerBox.
  const readingByLineKey = new Map();
  const readingByProduct = new Map();
  for (const sent of sentRows || []) {
    // Stone (baseUom SQFT100) reads in sq ft.
    if (sent.soldBy || sent.baseUom) {
      const reading = { piecesPerBox: sent.piecesPerBox, soldBy: sent.soldBy, baseUom: sent.baseUom };
      if (sent.lineKey) readingByLineKey.set(String(sent.lineKey), reading);
      if (sent.productId) readingByProduct.set(sent.productId, reading);
    }
    const factor = Number(sent.piecesPerUnit || 0);
    if (!(factor > 1)) continue;
    if (sent.lineKey) factorByLineKey.set(String(sent.lineKey), factor);
    if (sent.productId) factorByProduct.set(sent.productId, factor);
  }
  for (const reservation of reservations || []) {
    if (Number(reservation.factor || 0) > 1 && reservation.productId) factorByProduct.set(reservation.productId, Number(reservation.factor));
  }
  const productMap = new Map((products || []).map((product) => [product.id, product]));
  const reservationMap = new Map();
  for (const reservation of reservations || []) {
    const entry = reservationMap.get(reservation.productId) || { reserved: 0, waiting: 0 };
    const quantity = Number(reservation.sellingQuantity ?? reservation.quantity ?? 0);
    if (reservation.status === 'reserved') entry.reserved += quantity;
    else entry.waiting += quantity;
    reservationMap.set(reservation.productId, entry);
  }
  const dispatchedMap = aggregateChallanQty(challans);
  const lines = normalizeLines(order.lines);
  const groups = groupByArea(lines);
  const priced = lines.map(linePricing);
  const exact = priced.some((line) => line.modern);
  const subtotal = priced.reduce((sum, line) => sum + line.amount, 0);
  // GST split, when the lines carry it: GST on top (quotes since GST-on-top) or included.
  const taxable = lines.reduce((sum, line) => sum + Number(line.taxableValue || 0), 0);
  const gst = lines.reduce((sum, line) => sum + Number(line.taxAmount || 0), 0);
  const gstOnTop = lines.some((line) => String(line.taxTreatment || '').toUpperCase() === 'EXCLUSIVE');
  const showGst = exact && taxable > 0 && gst > 0;
  // A bill without GST: chosen on the order, or every priced line at 0%.
  const withoutGst = order.documents?.taxMode === 'non_gst'
    || (exact && lines.length > 0 && lines.every((line) => line.taxRate != null && Number(line.taxRate) === 0));
  const onCredit = order.moneyTracked === false;
  const advance = Number(order.advanceAmount || 0);
  const balance = Math.max(0, Number(order.totalAmount || subtotal) - advance);
  // Freight, loading and unloading, typed with GST in them. Already inside the order total.
  const charges = (Array.isArray(order.charges) ? order.charges : []).filter((row) => Number(row?.amount) > 0);
  const companyName = settings?.companyName || 'Marble Park';
  const support = [settings?.supportPhone, settings?.supportEmail].filter(Boolean).join(' | ');
  // Made out to the order's bill-to (a company of the customer's) when it has one; the
  // person stays the contact and the goods still go to the site. No bill-to: as before.
  const party = documentParty(order, customer || {});
  const billed = party.billTo.source === 'document' ? party.billTo : null;
  const site = [customer?.siteAddress || customer?.address, customer?.city].filter(Boolean).join(', ');
  const orderToPanel = billed
    ? e(View, { style: styles.panel },
      e(Text, { style: styles.label }, 'Order to'),
      e(Text, { style: styles.value }, billed.name),
      billed.gstin ? e(Text, { style: styles.small }, `GSTIN ${billed.gstin}`) : null,
      billed.address ? e(Text, { style: styles.small }, billed.address) : null,
      [billed.city, billed.state].filter(Boolean).length ? e(Text, { style: styles.small }, [billed.city, billed.state].filter(Boolean).join(', ')) : null,
      e(Text, { style: [styles.small, { marginTop: 5 }] }, `Contact: ${[party.contact.name, party.contact.mobile].filter(Boolean).join(' · ')}`),
      site ? e(Text, { style: styles.small }, `Deliver to: ${site}`) : null,
    )
    : e(View, { style: styles.panel },
      e(Text, { style: styles.label }, 'Order to'),
      e(Text, { style: styles.value }, party.billTo.name || 'Customer'),
      e(Text, { style: styles.small }, customer?.siteAddress || customer?.address || ''),
      e(Text, { style: styles.small }, [customer?.city, customer?.state].filter(Boolean).join(', ')),
    );

  const row = (line) => {
    const product = productMap.get(line.productId);
    const key = line.productId || line.sku || line.name;
    const qty = qtyOf(line);
    const pricing = linePricing(line);
    const lineKey = line.lineKey || line.key;
    const dispatched = (lineKey && sentByLineKey.has(String(lineKey)) ? sentByLineKey.get(String(lineKey))
      : sentByProduct.get(line.productId || line.sku) ?? dispatchedMap.get(key)) || 0;
    const remaining = Math.max(0, qty - dispatched);
    // Boxed tiles: whole boxes, a broken box as "+ N pc"; everything else as before.
    const unitInfo = { piecesPerUnit: (lineKey && factorByLineKey.get(String(lineKey))) || factorByProduct.get(line.productId) || 1, orderUnit: line.unit, unit: line.unit || 'PC', ...((lineKey && readingByLineKey.get(String(lineKey))) || readingByProduct.get(line.productId) || {}), ...(isAreaStock(line) ? { baseUom: line.baseUom } : {}) };
    const boxedQty = (value) => {
      const formatted = formatSellingQuantity(value, unitInfo);
      if (formatted.isArea) return areaText(value);
      return formatted.isBoxed ? `${formatted.boxes}${formatted.loosePieces ? ` + ${formatted.loosePieces} pc` : ''}` : String(Number(Number(value || 0).toFixed(2)));
    };
    const boxInfo = formatSellingQuantity(qty, unitInfo);
    const stock = line.productId ? reservationMap.get(line.productId) : null;
    // Without reservation data (older API) nothing is claimed as reserved.
    const stockLabel = !line.productId ? 'Ready'
      : remaining <= 0 && dispatched > 0 ? 'Dispatched'
      : !stock ? 'Pending'
      : stock.waiting <= 0 && stock.reserved > 0 ? 'Reserved'
      : stock.reserved > 0 ? `Part: ${boxedQty(stock.reserved)} held`
      : 'Awaiting stock';
    const ready = stockLabel === 'Reserved' || stockLabel === 'Ready' || stockLabel === 'Dispatched';
    const src = imageSrc(line, product, requestUrl);
    // A row never splits across pages; the area around it may (long orders run over several pages).
    return e(View, { key: `${key}-${line.name}-${Math.random()}`, style: styles.row, wrap: false },
      e(View, { style: styles.imageCol }, src ? e(Image, { src, style: styles.image }) : e(Text, { style: styles.small }, 'No image')),
      e(View, { style: styles.descCol },
        e(Text, { style: { ...styles.td, fontWeight: 900 } }, line.name || product?.name || 'Item'),
        e(Text, { style: styles.sku, hyphenationCallback: codeBreaks }, breakable(line.sku || product?.sku || '')),
        e(Text, { style: styles.meta }, [line.finish || product?.finish, line.dimensions || product?.dimensions, boxInfo.isBoxed ? `${boxInfo.unitLabel} (${boxInfo.piecesPerBox} pc/box, ${boxInfo.piecesLabel})` : line.unit || product?.unit].filter(Boolean).join(' | ')),
        ...cutLines(line.cuts || line.metadata?.snapshot?.cuts).map((text) => e(Text, { key: text, style: styles.meta }, text)),
        pricing.modern && pricing.unit !== String(line.unit || '').toUpperCase() ? e(Text, { style: styles.meta }, `Billed: ${quantityText(pricing.billed)} ${pricing.unit}`) : null,
      ),
      e(Text, { style: [styles.td, styles.qtyCol] }, boxInfo.isBoxed || boxInfo.isArea ? boxedQty(qty) : String(qty)),
      e(Text, { style: [styles.td, styles.moneyCol] }, pricing.modern
        ? `${pricing.mrp == null ? '-' : money(pricing.mrp, true)}\n${money(pricing.rate, true)}\n/${pricing.unit}`
        : `${pricing.mrp == null ? '-' : money(pricing.mrp)}\n${money(pricing.rate)}`),
      e(Text, { style: [styles.td, styles.moneyCol] }, money(pricing.amount, pricing.modern)),
      e(Text, { style: [styles.td, styles.statusCol, ready ? styles.statusReady : styles.statusBackorder] }, stockLabel),
      e(Text, { style: [styles.td, styles.qtyCol] }, boxInfo.isBoxed || boxInfo.isArea ? boxedQty(dispatched) : String(dispatched)),
      e(Text, { style: [styles.td, styles.qtyCol] }, boxInfo.isBoxed || boxInfo.isArea ? boxedQty(remaining) : String(remaining)),
    );
  };

  return e(Document, null,
    e(Page, { size: 'A4', style: styles.page },
      e(View, { style: styles.rule }),
      e(View, { style: styles.header },
        e(View, { style: styles.brandRow },
          logoData
            ? e(Image, { src: logoData, style: styles.logo })
            : e(View, { style: styles.logoFallback }, e(Text, { style: styles.logoText }, 'MP')),
          e(View, null, e(Text, { style: styles.brand }, companyName), e(Text, { style: styles.subBrand }, 'Retail operations')),
        ),
        e(View, null,
          e(Text, { style: styles.title }, 'SALES ORDER'),
          e(Text, { style: styles.small }, `Date: ${fmtDate(order.createdAt)}`),
        ),
      ),
      e(View, { style: styles.panelGrid },
        orderToPanel,
        e(View, { style: styles.panel },
          e(Text, { style: styles.label }, 'Reference'),
          e(Text, { style: styles.value }, order.orderNumber),
          e(Text, { style: styles.small }, order.quoteId ? `Quote: ${quote?.quoteNumber || order.quoteId}` : 'Source: Direct sales order'),
          e(Text, { style: styles.small }, `Sales: ${owner?.name || 'Sales user'}`),
          e(View, { style: styles.badgeRow },
            e(Text, { style: styles.badge }, String(order.paymentMode || '').toUpperCase()),
            onCredit || !order.paymentStatus || order.paymentStatus === order.paymentMode ? null : e(Text, { style: styles.badge }, String(order.paymentStatus).replaceAll('_', ' ').toUpperCase()),
            withoutGst ? e(Text, { style: styles.badge }, 'WITHOUT GST') : null,
          ),
        ),
      ),
      // An area may run over several pages: only its title and column header are kept together,
      // with room for a first row. Never set wrap: false on the whole area (it cut long orders off).
      ...groups.map((group) => e(View, { key: group.area },
        e(View, { wrap: false, minPresenceAhead: 80 },
          e(Text, { style: styles.sectionTitle }, group.area),
          e(View, { style: [styles.tableHeader, { borderTopLeftRadius: 14, borderTopRightRadius: 14, borderWidth: 1, borderBottomWidth: 0, borderColor: colors.line }] },
            e(Text, { style: [styles.th, styles.imageCol] }, 'Image'),
            e(Text, { style: [styles.th, styles.descCol] }, 'Description'),
            e(Text, { style: [styles.th, styles.qtyCol] }, 'Qty'),
            e(Text, { style: [styles.th, styles.moneyCol] }, 'MRP / Rate'),
            e(Text, { style: [styles.th, styles.moneyCol] }, 'Amount'),
            e(Text, { style: [styles.th, styles.statusCol] }, 'Inventory'),
            e(Text, { style: [styles.th, styles.qtyCol] }, 'Sent'),
            e(Text, { style: [styles.th, styles.qtyCol] }, 'Bal'),
          ),
        ),
        e(View, { style: [styles.table, { borderTopLeftRadius: 0, borderTopRightRadius: 0 }] },
          ...group.rows.map(row),
        ),
      )),
      e(View, { style: styles.totalsWrap, wrap: false },
        e(View, { style: styles.notes },
          e(Text, { style: styles.label }, 'Dispatch instructions'),
          e(Text, { style: styles.small }, 'Dispatch may be split line by line. Rows marked Awaiting stock or Part cannot be fully dispatched until inward stock is received and reserved. Use this document to mark sent and balance quantities.'),
          e(Text, { style: [styles.label, { marginTop: 10 }] }, 'Notes'),
          e(Text, { style: styles.small }, order.notes || quote?.notes || 'No special notes.'),
        ),
        e(View, { style: styles.totals },
          showGst ? e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, 'Taxable value'), e(Text, { style: styles.totalValue }, money(taxable, exact))) : null,
          showGst ? e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, gstOnTop ? 'Add: GST' : 'GST (included)'), e(Text, { style: styles.totalValue }, money(gst, exact))) : null,
          showGst ? null : e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, 'Subtotal'), e(Text, { style: styles.totalValue }, money(subtotal, exact))),
          ...charges.map((row, index) => e(View, { key: `charge-${index}`, style: styles.totalRow }, e(Text, { style: styles.totalLabel }, row.label), e(Text, { style: styles.totalValue }, money(row.amount, exact)))),
          // On credit: the paper says what was ordered, and nothing about money received or due.
          onCredit ? null : e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, 'Order total'), e(Text, { style: styles.totalValue }, money(order.totalAmount || subtotal, exact))),
          onCredit ? null : e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, 'Advance'), e(Text, { style: styles.totalValue }, money(advance, exact))),
          e(View, { style: styles.grand }, e(View, { style: styles.totalRow }, e(Text, { style: styles.grandText }, onCredit ? 'Total' : 'Balance'), e(Text, { style: styles.grandText }, money(onCredit ? order.totalAmount || subtotal : balance, exact)))),
        ),
      ),
      e(View, { style: styles.footer, fixed: true },
        e(Text, null, support || 'Thank you for choosing Marble Park.'),
        e(Text, { render: ({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}` }),
        e(Text, null, order.quoteId ? `${order.orderNumber} | Quote PDF: /api/pdf/quote/${order.quoteId}` : `${order.orderNumber} | Direct sales order`),
      ),
    ),
  );
}

async function main() {
  const [, , id, requestUrl, apiUrlArg] = process.argv;
  if (!id || !requestUrl) throw new Error('Usage: render-sales-order-pdf.cjs <orderId> <requestUrl> <apiUrl>');
  const apiUrl = apiUrlArg || process.env.QUOTE_PDF_API_URL || process.env.NEXT_PUBLIC_API_URL || process.env.API_URL || 'http://localhost:4000/graphql';
  const payload = await fetchOrder(id, apiUrl);
  payload.logoData = await embeddedImage(payload.settings?.logoUrl || '/brand/marble-park-logo.png', requestUrl, apiUrl);
  const hydratedLines = await Promise.all(normalizeLines(payload.order.lines).map(async (line) => ({
    ...line,
    ...(await linePicture(line, requestUrl, apiUrl)),
  })));
  payload.order = { ...payload.order, lines: hydratedLines };
  const buffer = await renderToBuffer(buildDocument(payload, requestUrl));
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(payload.order?.orderNumber || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer);
}

main().catch((error) => {
  console.error(error?.stack || error?.message || error);
  process.exit(1);
});
