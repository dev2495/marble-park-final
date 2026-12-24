/* eslint-disable */
const React = require('react');
const { Document, Page, Text, View, StyleSheet, Image } = require('@react-pdf/renderer');
const { renderToBuffer } = require('./lib/render-pdf.cjs');
const { isAreaStock, areaText } = require('../packages/pricing-contract/box-quantity');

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

const s = StyleSheet.create({
  page: { padding: 34, fontFamily: 'Helvetica', color: '#211b16', backgroundColor: '#fffdf9' },
  pageCompact: { paddingTop: 24, paddingLeft: 28, paddingRight: 28, paddingBottom: 28 },
  rule: { height: 4, backgroundColor: '#9f2924', marginBottom: 18 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  identity: { flexDirection: 'row', gap: 12, alignItems: 'center', maxWidth: 330 },
  logo: { width: 52, height: 52, objectFit: 'contain', backgroundColor: '#ffffff' },
  logoFallback: { width: 52, height: 52, backgroundColor: '#171717', color: '#ffffff', alignItems: 'center', justifyContent: 'center', fontWeight: 800 },
  company: { fontSize: 20, fontWeight: 900 },
  small: { marginTop: 3, fontSize: 8, lineHeight: 1.35, color: '#665b54' },
  title: { fontSize: 23, fontWeight: 900, textAlign: 'right' },
  reference: { marginTop: 4, fontSize: 9, fontWeight: 700, textAlign: 'right', color: '#9f2924' },
  panels: { marginTop: 22, flexDirection: 'row', gap: 12 },
  panelsCompact: { marginTop: 12, gap: 8 },
  panel: { flex: 1, minHeight: 92, borderWidth: 1, borderColor: '#e2d8ce', padding: 12, backgroundColor: '#ffffff' },
  panelCompact: { minHeight: 66, padding: 9 },
  label: { fontSize: 7, fontWeight: 900, textTransform: 'uppercase', letterSpacing: 1.2, color: '#9f2924' },
  value: { marginTop: 5, fontSize: 11, fontWeight: 900 },
  table: { marginTop: 20, borderWidth: 1, borderColor: '#e2d8ce' },
  tableCompact: { marginTop: 12 },
  tr: { flexDirection: 'row', minHeight: 32, borderBottomWidth: 1, borderBottomColor: '#eee7e1', paddingHorizontal: 7, paddingVertical: 7 },
  trCompact: { minHeight: 24, paddingVertical: 5 },
  th: { backgroundColor: '#211b16', color: '#ffffff' },
  c1: { width: '5%', fontSize: 7 }, c2: { width: '22%', fontSize: 7, paddingRight: 8 }, c3: { width: '33%', fontSize: 7, paddingRight: 8 }, c4: { width: '10%', fontSize: 7, textAlign: 'right' }, c5: { width: '15%', fontSize: 7, textAlign: 'right' }, c6: { width: '15%', fontSize: 7, textAlign: 'right' },
  totalBlock: { marginTop: 14, marginLeft: 'auto', width: 240, borderTopWidth: 2, borderTopColor: '#211b16', paddingTop: 9 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4, fontSize: 10 },
  totalStrong: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4, fontSize: 13, fontWeight: 900 },
  notes: { marginTop: 22, borderWidth: 1, borderColor: '#e2d8ce', padding: 12, minHeight: 58, backgroundColor: '#ffffff' },
  notesCompact: { marginTop: 12, padding: 9, minHeight: 42 },
  signatures: { marginTop: 44, flexDirection: 'row', justifyContent: 'space-between' },
  signaturesCompact: { marginTop: 26 },
  sign: { width: '42%', borderTopWidth: 1, borderTopColor: '#766b63', paddingTop: 7, fontSize: 8, color: '#665b54' },
  footer: { position: 'absolute', bottom: 20, left: 34, right: 34, borderTopWidth: 1, borderTopColor: '#e2d8ce', paddingTop: 7, flexDirection: 'row', justifyContent: 'space-between', fontSize: 7, color: '#766b63' },
});

function money(value) { return `Rs. ${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
function date(value) { const d = value ? new Date(value) : new Date(); return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString('en-IN'); }
function absolute(raw, requestUrl) { if (!raw) return null; try { return new URL(String(raw), requestUrl).href; } catch { return null; } }
async function embeddedImage(raw, requestUrl, apiUrl) {
  const url = absolute(raw, requestUrl);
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
      const mime = response.headers.get('content-type')?.split(';')[0] || (parsed.pathname.endsWith('.png') ? 'image/png' : 'image/jpeg');
      return `data:${mime};base64,${bytes.toString('base64')}`;
    } catch {}
  }
  return null;
}

function token() { const value = String(process.env.PDF_SESSION_TOKEN || '').trim(); if (!value) throw new Error('Login required'); return value; }

async function fetchData(id, apiUrl) {
  const auth = token();
  const query = 'query($id: ID!) { purchaseOrder(id: $id) documentSettings { data } }';
  const response = await fetch(apiUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${auth}` }, body: JSON.stringify({ query, variables: { id } }) });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length || !payload.data?.purchaseOrder) throw new Error(payload.errors?.[0]?.message || 'Purchase order not found');
  return { order: payload.data.purchaseOrder, settings: payload.data.documentSettings?.data || {} };
}

function commercialTotals(order, lines) {
  const fallbackSubtotal = lines.reduce((sum, line) => sum + Number(line.orderedQuantity || 0) * Number(line.unitCost || 0), 0);
  const discountPercent = Number(order.discountPercent || 0);
  const taxRate = Number(order.taxRate || 0);
  const subtotal = Number(order.subtotal || 0) || fallbackSubtotal;
  const discountAmount = Number(order.discountAmount || 0) || Math.round((fallbackSubtotal * discountPercent / 100) * 100) / 100;
  const taxableValue = Number(order.taxableValue || 0) || Math.round((fallbackSubtotal - discountAmount) * 100) / 100;
  const taxAmount = Number(order.taxAmount || 0) || Math.round((taxableValue * taxRate / 100) * 100) / 100;
  const grandTotal = Number(order.grandTotal || 0) || Math.round((taxableValue + taxAmount) * 100) / 100;
  return { subtotal, discountAmount, taxableValue, taxAmount, grandTotal, discountPercent, taxRate };
}

function build({ order, settings }, requestUrl) {
  const e = React.createElement;
  const lines = Array.isArray(order.lines) ? order.lines : [];
  const totals = commercialTotals(order, lines);
  const compact = lines.length <= 6;
  const hasPendingCost = lines.some((line) => Number(line.enteredUnitCost || line.unitCost || 0) <= 0 || String(line.costStatus || 'complete') === 'missing');
  const pendingCount = lines.filter((line) => Number(line.enteredUnitCost || line.unitCost || 0) <= 0 || String(line.costStatus || 'complete') === 'missing').length;
  const noValueYet = hasPendingCost && !(Number(totals.grandTotal || 0) > 0);
  const vendorGst = order.vendor?.gstNo || order.vendor?.gstNumber || '';
  const logo = absolute(settings.logoUrl, requestUrl);
  return e(Document, null, e(Page, { size: 'A4', style: [s.page, compact ? s.pageCompact : null] },
    e(View, { style: s.rule }),
    e(View, { style: s.header },
      e(View, { style: s.identity }, logo ? e(Image, { src: logo, style: s.logo }) : e(View, { style: s.logoFallback }, e(Text, null, 'MP')), e(View, null, e(Text, { style: s.company }, settings.companyName || 'Marble Park'), e(Text, { style: s.small }, settings.companyAddress || ''), settings.gstNumber ? e(Text, { style: s.small }, `GSTIN ${settings.gstNumber}`) : null)),
      e(View, null, e(Text, { style: s.title }, 'PURCHASE ORDER'), e(Text, { style: s.reference }, order.poNumber), e(Text, { style: s.small }, `Date: ${date(order.orderedAt || order.createdAt)}`)),
    ),
    e(View, { style: [s.panels, compact ? s.panelsCompact : null] },
      e(View, { style: [s.panel, compact ? s.panelCompact : null] }, e(Text, { style: s.label }, 'Supplier'), e(Text, { style: s.value }, order.vendorName || 'Vendor'), e(Text, { style: s.small }, order.vendor?.address || ''), vendorGst ? e(Text, { style: s.small }, `GSTIN ${vendorGst}`) : null),
      e(View, { style: [s.panel, compact ? s.panelCompact : null] }, e(Text, { style: s.label }, 'Delivery'), e(Text, { style: s.value }, settings.companyName || 'Marble Park'), e(Text, { style: s.small }, settings.companyAddress || ''), e(Text, { style: s.small }, `Expected: ${date(order.expectedDate)}`)),
    ),
    e(View, { style: [s.table, compact ? s.tableCompact : null] },
      e(View, { style: [s.tr, compact ? s.trCompact : null, s.th], fixed: !compact }, e(Text, { style: s.c1 }, '#'), e(Text, { style: s.c2 }, 'SKU / CODE'), e(Text, { style: s.c3 }, 'DESCRIPTION'), e(Text, { style: s.c4 }, 'QTY'), e(Text, { style: s.c5 }, 'UNIT COST'), e(Text, { style: s.c6 }, 'VALUE')),
      ...lines.map((line, index) => {
        const enteredRate = Number(line.enteredUnitCost || line.unitCost || 0);
        const known = enteredRate > 0 && String(line.costStatus || 'complete') !== 'missing';
        // Stone reaches this page in sq ft with its rate per sq ft, so nothing is converted again.
        const stone = isAreaStock(line.product);
        const factor = stone ? 1 : Math.max(1, Number(line.rateUomFactor || 1));
        const baseQuantity = Number(line.orderedQuantity || 0);
        const displayQuantity = factor > 1 && baseQuantity % factor === 0 ? baseQuantity / factor : baseQuantity;
        const displayUom = factor > 1 && baseQuantity % factor === 0 ? (line.rateUom || line.unit || 'PC') : (line.unit || 'PC');
        const displayRate = factor > 1 && baseQuantity % factor !== 0 ? Number(line.unitCost || 0) : enteredRate;
        const lineValue = Number(line.metadata?.lineGross || 0) > 0 ? Number(line.metadata.lineGross) : baseQuantity * Number(line.unitCost || 0);
        return e(View, { key: line.id || index, style: [s.tr, compact ? s.trCompact : null], wrap: false },
          e(Text, { style: s.c1 }, String(index + 1)),
          e(Text, { style: s.c2, hyphenationCallback: codeBreaks }, breakable(line.metadata?.internalCode || line.sku || '')),
          e(Text, { style: s.c3, hyphenationCallback: codeBreaks }, breakable([line.name, line.brand, line.finish].filter(Boolean).join(' · '))),
          e(Text, { style: s.c4 }, stone ? `${areaText(baseQuantity)} sq ft` : `${displayQuantity} ${displayUom}`),
          e(Text, { style: s.c5 }, known ? `${money(displayRate)} / ${stone ? 'sq ft' : displayUom}` : 'Pending supplier rate'),
          e(Text, { style: s.c6 }, known ? money(lineValue) : 'Pending'),
        );
      }),
    ),
    e(View, { style: s.totalBlock },
      // No rate known yet: say so instead of printing Rs. 0.00 as the order value (5 Dec 2026).
      noValueYet ? null : e(View, { style: s.totalRow }, e(Text, null, 'Subtotal'), e(Text, null, money(totals.subtotal))),
      totals.discountAmount > 0 ? e(View, { style: s.totalRow }, e(Text, null, `Discount ${totals.discountPercent}%`), e(Text, null, `- ${money(totals.discountAmount)}`)) : null,
      totals.taxAmount > 0 ? e(View, { style: s.totalRow }, e(Text, null, `GST ${totals.taxRate}%`), e(Text, null, money(totals.taxAmount))) : null,
      e(View, { style: s.totalStrong }, e(Text, null, noValueYet ? 'Order value' : hasPendingCost ? `Known order value (${pendingCount} rate${pendingCount === 1 ? '' : 's'} pending)` : 'Order value'), e(Text, null, noValueYet ? 'Rate pending' : money(totals.grandTotal))),
    ),
    e(View, { style: [s.notes, compact ? s.notesCompact : null], wrap: false }, e(Text, { style: s.label }, 'Instructions / terms'), e(Text, { style: s.small }, [order.notes || 'Supply against this purchase order only. Quantity and condition are subject to GRN verification.', hasPendingCost ? 'A pending supplier rate may be recorded during inward or later in the permanent delayed-cost queue. Stock may be received while cost remains pending; every later cost completion is audited.' : '', 'Stock cost is the PO net pre-tax base-unit snapshot after header discount. GST is recorded on the commercial document and never capitalized into inventory cost.'].filter(Boolean).join('\n'))),
    e(View, { style: [s.signatures, compact ? s.signaturesCompact : null], wrap: false }, e(Text, { style: s.sign }, 'Supplier acceptance'), e(Text, { style: s.sign }, `For ${settings.companyName || 'Marble Park'}`)),
    e(View, { style: s.footer }, e(Text, null, settings.supportPhone || settings.supportEmail || ''), e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}` })),
  ));
}

async function main() { const [, , id, requestUrl, apiUrl] = process.argv; if (!id || !requestUrl || !apiUrl) throw new Error('Usage: render-purchase-order-pdf.cjs <id> <requestUrl> <apiUrl>'); const data = await fetchData(id, apiUrl); data.settings.logoUrl = await embeddedImage(data.settings.logoUrl || '/brand/marble-park-logo.png', requestUrl, apiUrl); const buffer = await renderToBuffer(build(data, requestUrl)); process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(data.order?.poNumber || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer); }
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
