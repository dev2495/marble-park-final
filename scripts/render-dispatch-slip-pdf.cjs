/* eslint-disable */
const React = require('react');
const { Document, Page, Text, View, StyleSheet, Image } = require('@react-pdf/renderer');
const { renderToBuffer } = require('./lib/render-pdf.cjs');
const { formatBoxQuantity, areaText } = require('../packages/pricing-contract/box-quantity');
const { documentParty } = require('../packages/pricing-contract/document-party');

// Challan lines count pieces; a boxed tile reads in boxes with the pieces beneath.
function lineQuantity(line) {
  return formatBoxQuantity(line.dispatchQty || 0, { unit: line.unit || 'PC', orderUnit: line.orderUnit, piecesPerUnit: line.piecesPerUnit ?? 1, piecesPerBox: line.piecesPerBox, soldBy: line.soldBy, baseUom: line.baseUom });
}
// Box-sold: whole boxes ("39"); piece-sold: "38 + 2 pc".
function qtyText(qty) {
  if (qty.isArea) return areaText(qty.boxes);
  return qty.isBoxed ? `${qty.boxes}${qty.loosePieces ? ` + ${qty.loosePieces} pc` : ''}` : String(qty.boxes);
}
// Total boxes (and loose pieces) across boxed lines, then a total per other unit.
function totalsText(quantities) {
  const boxed = quantities.filter((qty) => qty.isBoxed);
  const parts = [];
  if (boxed.length) {
    const boxes = boxed.reduce((sum, qty) => sum + qty.boxes, 0);
    const loose = boxed.reduce((sum, qty) => sum + qty.loosePieces, 0);
    parts.push(`${boxes} Box${loose ? ` + ${loose} pc` : ''}`);
  }
  const other = new Map();
  for (const qty of quantities.filter((row) => !row.isBoxed)) other.set(qty.unitLabel, Number(((other.get(qty.unitLabel) || 0) + qty.boxes).toFixed(3)));
  for (const [unit, total] of other) parts.push(unit === 'SQFT' ? `${areaText(total)} sq ft` : `${total} ${unit}`);
  return parts.join(' · ');
}

// One order line sent from several batches is one row on paper; a different shade stays its own row.
function slipRows(lines) {
  const rows = new Map();
  for (const line of lines) {
    const key = line.salesOrderLineId ? `${line.salesOrderLineId}:${line.shadeText || ''}` : `line:${rows.size}`;
    const same = rows.get(key);
    if (!same) { rows.set(key, { ...line }); continue; }
    for (const field of ['dispatchQty', 'cameBackGood', 'cameBackDamaged']) same[field] = Number(same[field] || 0) + Number(line[field] || 0);
  }
  return Array.from(rows.values());
}
function cameBackText(line) {
  const text = (count) => { const qty = lineQuantity({ ...line, dispatchQty: count }); if (qty.isArea) return qty.label; return qty.isBoxed ? `${qty.pieces} pc` : `${qty.boxes} ${String(line.unit || 'pc').toLowerCase()}`; };
  return [Number(line.cameBackGood) ? `${text(line.cameBackGood)} came back` : '', Number(line.cameBackDamaged) ? `${text(line.cameBackDamaged)} broken` : ''].filter(Boolean).join(', ');
}
const STATUS = { pending: 'Loading', dispatched: 'On the road', delivered: 'Delivered', failed_delivery: 'Delivery failed', cancelled: 'Cancelled' };
const rupees = (value) => `Rs ${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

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
  page: { padding: 34, fontFamily: 'Helvetica', color: '#202020', backgroundColor: '#ffffff' },
  rule: { height: 4, backgroundColor: '#9f2924', marginBottom: 18 },
  header: { flexDirection: 'row', justifyContent: 'space-between' },
  identity: { flexDirection: 'row', gap: 12, maxWidth: 350 },
  logo: { width: 50, height: 50, objectFit: 'contain' },
  logoFallback: { width: 50, height: 50, backgroundColor: '#171717', color: '#ffffff', alignItems: 'center', justifyContent: 'center', fontWeight: 800 },
  company: { fontSize: 20, fontWeight: 900 }, small: { marginTop: 3, fontSize: 8, lineHeight: 1.35, color: '#626262' },
  title: { fontSize: 23, fontWeight: 900, textAlign: 'right' }, reference: { marginTop: 4, color: '#9f2924', fontSize: 10, fontWeight: 900, textAlign: 'right' },
  status: { marginTop: 8, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: '#f7eee9', color: '#8a2622', fontSize: 7, fontWeight: 900, textTransform: 'uppercase', textAlign: 'center' },
  panels: { flexDirection: 'row', gap: 12, marginTop: 22 }, panel: { flex: 1, minHeight: 88, borderWidth: 1, borderColor: '#dedede', padding: 12 },
  label: { fontSize: 7, fontWeight: 900, letterSpacing: 1.2, textTransform: 'uppercase', color: '#9f2924' }, value: { marginTop: 5, fontSize: 11, fontWeight: 900 },
  metaGrid: { marginTop: 14, flexDirection: 'row', flexWrap: 'wrap', borderWidth: 1, borderColor: '#dedede' }, metaCell: { width: '50%', minHeight: 45, padding: 10, borderBottomWidth: 1, borderRightWidth: 1, borderColor: '#eeeeee' },
  table: { marginTop: 18, borderWidth: 1, borderColor: '#dedede' }, tr: { flexDirection: 'row', minHeight: 34, paddingHorizontal: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#eeeeee' }, th: { backgroundColor: '#202020', color: '#ffffff' },
  c1: { width: '8%', fontSize: 7 }, c2: { width: '20%', fontSize: 7, paddingRight: 8 }, c3: { width: '46%', fontSize: 7, paddingRight: 8 }, c4: { width: '12%', fontSize: 7, textAlign: 'right' }, c5: { width: '14%', fontSize: 7, textAlign: 'right' },
  qtyMain: { fontSize: 8, fontWeight: 900, textAlign: 'right' }, qtySub: { marginTop: 2, fontSize: 6, color: '#777777', textAlign: 'right' }, totalRow: { backgroundColor: '#f6f6f6' }, totalText: { fontSize: 8, fontWeight: 900 },
  remarks: { marginTop: 16, minHeight: 52, borderWidth: 1, borderColor: '#dedede', padding: 11 },
  due: { marginTop: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderWidth: 1, borderColor: '#202020', paddingHorizontal: 12, paddingVertical: 9 }, dueText: { fontSize: 10, fontWeight: 900 },
  signatures: { marginTop: 48, flexDirection: 'row', justifyContent: 'space-between' }, sign: { width: '30%', borderTopWidth: 1, borderTopColor: '#777777', paddingTop: 7, fontSize: 8, color: '#666666' },
  footer: { position: 'absolute', left: 34, right: 34, bottom: 20, borderTopWidth: 1, borderTopColor: '#dedede', paddingTop: 7, flexDirection: 'row', justifyContent: 'space-between', fontSize: 7, color: '#777777' },
});
// Challans made before the transport form carry stand-in values; print them as not entered.
const PLACEHOLDER = { vehicleNumber: 'PENDING', driverName: 'Dispatch desk', transporterName: 'Store vehicle', contactPhone: '0000000000' };
function transportValue(challan, field) {
  const value = String(challan[field] || '').trim();
  if (challan.transportMode === 'self_pickup') {
    if (field === 'transporterName') return 'Customer pickup';
    if (field === 'vehicleNumber') return '-';
  }
  if (field === 'transporterName' && challan.transportMode === 'vehicle' && !value) return 'Our vehicle';
  // Each stand-in value reads "Not entered" on its own (some old challans carry only one of them).
  const legacyPlaceholder = !challan.transportMode && Object.keys(PLACEHOLDER).some((key) => challan[key] === PLACEHOLDER[key]);
  if (!value || (legacyPlaceholder && value === PLACEHOLDER[field])) return 'Not entered';
  return value;
}
function date(value) { const d = value ? new Date(value) : new Date(); return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('en-IN'); }
function absolute(raw, base) { if (!raw) return null; try { return new URL(String(raw), base).href; } catch { return null; } }
async function embeddedImage(raw, requestUrl, apiUrl) {
  const url = absolute(raw, requestUrl); if (!url || url.startsWith('data:')) return url;
  const parsed = new URL(url); const candidates = [];
  if (parsed.pathname.startsWith('/catalogue-images/')) candidates.push(`${new URL(apiUrl).origin}${parsed.pathname}${parsed.search}`);
  else if (/^\/(?:brand|catalogue-art)\//.test(parsed.pathname)) candidates.push(`http://127.0.0.1:${process.env.PORT || 3000}${parsed.pathname}${parsed.search}`);
  candidates.push(url);
  for (const candidate of candidates) { try { const response = await fetch(candidate); if (!response.ok) continue; const bytes = Buffer.from(await response.arrayBuffer()); if (!bytes.length) continue; const mime = response.headers.get('content-type')?.split(';')[0] || (parsed.pathname.endsWith('.png') ? 'image/png' : 'image/jpeg'); return `data:${mime};base64,${bytes.toString('base64')}`; } catch {} }
  return null;
}
function token() { const value = String(process.env.PDF_SESSION_TOKEN || '').trim(); if (!value) throw new Error('Login required'); return value; }
async function ask(apiUrl, query, variables) {
  const response = await fetch(apiUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token()}` }, body: JSON.stringify({ query, variables }) });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) throw new Error(payload.errors?.[0]?.message || 'Dispatch slip not found');
  return payload.data;
}
/** The slips in the order asked for. One missing slip stops the print, so staff never hand over a short set. */
async function fetchData(ids, apiUrl) {
  const settings = (await ask(apiUrl, 'query { documentSettings { data } }', {})).documentSettings?.data || {};
  const challans = [];
  for (const id of ids) {
    const { dispatchChallan } = await ask(apiUrl, 'query($id: ID!) { dispatchChallan(id: $id) }', { id });
    if (!dispatchChallan) throw new Error('Dispatch slip not found');
    challans.push(dispatchChallan);
  }
  return { challans, settings };
}
function build({ challans, settings }, requestUrl) {
  return React.createElement(Document, null, ...challans.map((challan) => slipPage(challan, settings, requestUrl)));
}
function slipPage(challan, settings, requestUrl) {
  const e = React.createElement; const pickup = challan.transportMode === 'self_pickup'; const lines = slipRows(Array.isArray(challan.lines) ? challan.lines : []); const quantities = lines.map(lineQuantity); const logo = absolute(settings.logoUrl, requestUrl);
  // The consignee is the person (the driver needs them); the company the order is billed to is a small note.
  const party = documentParty(challan.salesOrder || challan.quote || {}, challan.customer || {});
  return e(Page, { key: challan.id, size: 'A4', style: s.page },
    e(View, { style: s.rule }), e(View, { style: s.header },
      e(View, { style: s.identity }, logo ? e(Image, { src: logo, style: s.logo }) : e(View, { style: s.logoFallback }, e(Text, null, 'MP')), e(View, null, e(Text, { style: s.company }, settings.companyName || 'Marble Park'), e(Text, { style: s.small }, settings.companyAddress || ''), settings.gstNumber ? e(Text, { style: s.small }, `GSTIN ${settings.gstNumber}`) : null)),
      e(View, null, e(Text, { style: s.title }, 'DISPATCH SLIP'), e(Text, { style: s.reference }, challan.challanNumber), e(Text, { style: s.status }, STATUS[challan.status] || 'Loading')),
    ),
    e(View, { style: s.panels }, e(View, { style: s.panel }, e(Text, { style: s.label }, 'Dispatch to'), e(Text, { style: s.value }, party.contact.name || 'Customer'), e(Text, { style: s.small }, challan.siteAddress || challan.customer?.siteAddress || ''), e(Text, { style: s.small }, challan.customer?.mobile || challan.customer?.phone || ''), party.isOtherName ? e(Text, { style: [s.small, { marginTop: 5 }] }, `Billed to: ${party.billTo.name}`) : null), e(View, { style: s.panel }, e(Text, { style: s.label }, 'References'), e(Text, { style: s.value }, challan.salesOrder?.orderNumber || challan.quote?.quoteNumber || '-'), e(Text, { style: s.small }, `Prepared: ${date(challan.createdAt)}`), challan.dispatchedAt ? e(Text, { style: s.small }, `Dispatched: ${date(challan.dispatchedAt)}`) : null)),
    e(View, { style: s.metaGrid }, e(View, { style: s.metaCell }, e(Text, { style: s.label }, 'Transporter'), e(Text, { style: s.value }, transportValue(challan, 'transporterName'))), e(View, { style: s.metaCell }, e(Text, { style: s.label }, 'Vehicle'), e(Text, { style: s.value }, transportValue(challan, 'vehicleNumber'))), e(View, { style: s.metaCell }, e(Text, { style: s.label }, challan.transportMode === 'self_pickup' ? 'Collected by' : 'Driver'), e(Text, { style: s.value }, transportValue(challan, 'driverName'))), e(View, { style: s.metaCell }, e(Text, { style: s.label }, 'Contact'), e(Text, { style: s.value }, transportValue(challan, 'contactPhone'))),
      ...(challan.lrNumber || challan.ewayBillNumber ? [['LR number', challan.lrNumber || '-'], ['E-way bill', challan.ewayBillNumber ? `${challan.ewayBillNumber}${challan.ewayValidTill ? `, valid till ${new Date(challan.ewayValidTill).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}` : ''}` : '-']] : []).map(([label, value]) => e(View, { key: label, style: s.metaCell }, e(Text, { style: s.label }, label), e(Text, { style: s.value }, value)))),
    e(View, { style: s.table }, e(View, { style: [s.tr, s.th] }, e(Text, { style: s.c1 }, '#'), e(Text, { style: s.c2 }, 'SKU / CODE'), e(Text, { style: s.c3 }, 'ITEM'), e(Text, { style: s.c4 }, 'QTY'), e(Text, { style: s.c5 }, 'UNIT')), ...lines.map((line, index) => { const qty = quantities[index]; return e(View, { key: line.pickLineId || index, style: s.tr, wrap: false }, e(Text, { style: s.c1 }, String(index + 1)), e(Text, { style: s.c2, hyphenationCallback: codeBreaks }, breakable(line.sku || '')), e(View, { style: s.c3 }, e(Text, null, [line.name, line.brand, line.finish].filter(Boolean).join(' · ')), line.shadeText ? e(Text, { style: { marginTop: 2, fontWeight: 900 } }, line.shadeText) : null, ...(Array.isArray(line.cutLines) ? line.cutLines : []).map((text) => e(Text, { key: text, style: { marginTop: 2 } }, `Cut ${text}`)), cameBackText(line) ? e(Text, { style: { marginTop: 2 } }, cameBackText(line)) : null), e(View, { style: s.c4 }, e(Text, { style: s.qtyMain }, qtyText(qty)), qty.isBoxed ? e(Text, { style: s.qtySub }, `${qty.piecesLabel} · ${qty.piecesPerBox} pc/box`) : null), e(Text, { style: s.c5 }, qty.isArea ? 'Sq ft' : qty.isBoxed ? qty.unitLabel : (line.unit || 'PC'))); }),
      lines.length ? e(View, { style: [s.tr, s.totalRow], wrap: false }, e(Text, { style: s.c1 }, ''), e(Text, { style: s.c2 }, ''), e(Text, { style: [s.c3, s.totalText] }, `Total (${lines.length} item${lines.length === 1 ? '' : 's'})`), e(Text, { style: [s.c4, s.totalText, { width: '26%' }] }, totalsText(quantities))) : null),
    Number(challan.stillToPay) > 0 ? e(View, { style: s.due, wrap: false }, e(Text, { style: s.dueText }, `Still to pay on ${challan.salesOrder?.orderNumber || 'this order'}`), e(Text, { style: s.dueText }, rupees(challan.stillToPay))) : null,
    e(View, { style: s.remarks }, e(Text, { style: s.label }, 'Remarks'), e(Text, { style: s.small }, challan.remarks || 'Goods dispatched in the quantities listed above.')), e(View, { style: s.signatures, wrap: false }, e(Text, { style: s.sign }, 'Godown signature'), pickup ? null : e(Text, { style: s.sign }, 'Driver signature'), e(Text, { style: s.sign }, 'Customer signature')), e(View, { style: s.footer }, e(Text, null, settings.supportPhone || settings.supportEmail || ''), e(Text, { render: ({ subPageNumber, subPageTotalPages }) => `${challan.challanNumber}   ${subPageNumber}/${subPageTotalPages}` })),
  );
}
async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  const ids = Array.from(new Set(String(id || '').split(',').map((value) => value.trim()).filter(Boolean)));
  if (!ids.length || !requestUrl || !apiUrl) throw new Error('Usage: render-dispatch-slip-pdf.cjs <id[,id...]> <requestUrl> <apiUrl>');
  const data = await fetchData(ids, apiUrl);
  data.settings.logoUrl = await embeddedImage(data.settings.logoUrl || '/brand/marble-park-logo.png', requestUrl, apiUrl);
  const buffer = await renderToBuffer(build(data, requestUrl));
  const first = String(data.challans[0]?.challanNumber || '');
  const name = data.challans.length > 1 ? `${first} and ${data.challans.length - 1} more` : first;
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(name)}\n`); // names the downloaded file
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
