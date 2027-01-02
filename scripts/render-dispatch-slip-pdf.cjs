/* eslint-disable */
const React = require('react');
const { fetchImage } = require('./lib/fetch-image.cjs');
const { assetMime } = require('./lib/pdf-image.cjs');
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

/** "Cementa Olive · 1200 x 600 mm (3 PC) · PRO MATT" already says its finish and size: say each thing once. */
function itemText(line) {
  const same = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const said = new Set();
  const parts = String(line.name || '').split(' · ').map((part) => part.trim()).filter((part) => part && !said.has(same(part)) && said.add(same(part)));
  const extra = [line.brand, line.finish].map((part) => String(part || '').trim()).filter((part) => part && !said.has(same(part)) && said.add(same(part)));
  return { title: parts[0] || 'Item', about: [...parts.slice(1), ...extra].join(' · ') };
}

const s = StyleSheet.create({
  page: { paddingHorizontal: 34, paddingTop: 26, paddingBottom: 44, fontFamily: 'Helvetica', color: '#202020', backgroundColor: '#ffffff' },
  rule: { height: 4, backgroundColor: '#9f2924', marginBottom: 12 },
  header: { flexDirection: 'row', justifyContent: 'space-between' },
  identity: { flexDirection: 'row', gap: 12, maxWidth: 350 },
  logo: { width: 50, height: 50, objectFit: 'contain' },
  logoFallback: { width: 50, height: 50, backgroundColor: '#171717', color: '#ffffff', alignItems: 'center', justifyContent: 'center', fontWeight: 800 },
  company: { fontSize: 20, fontWeight: 900 }, small: { marginTop: 3, fontSize: 8, lineHeight: 1.35, color: '#626262' },
  title: { fontSize: 23, fontWeight: 900, textAlign: 'right' }, reference: { marginTop: 4, color: '#9f2924', fontSize: 10, fontWeight: 900, textAlign: 'right' },
  status: { marginTop: 8, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: '#f7eee9', color: '#8a2622', fontSize: 7, fontWeight: 900, textTransform: 'uppercase', textAlign: 'center' },
  panels: { flexDirection: 'row', gap: 12, marginTop: 12 }, panel: { flex: 1, minHeight: 58, borderWidth: 1, borderColor: '#dedede', paddingHorizontal: 12, paddingVertical: 9 },
  label: { fontSize: 7, fontWeight: 900, letterSpacing: 1.2, textTransform: 'uppercase', color: '#9f2924' }, value: { marginTop: 5, fontSize: 11, fontWeight: 900 },
  metaGrid: { marginTop: 10, flexDirection: 'row', flexWrap: 'wrap', borderWidth: 1, borderColor: '#dedede' }, metaCell: { width: '50%', minHeight: 34, paddingHorizontal: 12, paddingVertical: 7, borderBottomWidth: 1, borderRightWidth: 1, borderColor: '#eeeeee' },
  table: { marginTop: 12, borderWidth: 1, borderColor: '#dedede' }, tr: { flexDirection: 'row', minHeight: 26, paddingHorizontal: 10, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: '#eeeeee' }, th: { backgroundColor: '#202020', color: '#ffffff' },
  c1: { width: '6%', fontSize: 11 }, c3: { width: '68%', paddingRight: 10 }, c4: { width: '26%', textAlign: 'right' }, head: { fontSize: 9, fontWeight: 900 },
  itemName: { fontSize: 13, fontWeight: 900 }, itemAbout: { marginTop: 3, fontSize: 10.5, color: '#333333' }, itemNote: { marginTop: 3, fontSize: 10.5 },
  qtyMain: { fontSize: 14, fontWeight: 900, textAlign: 'right' }, qtySub: { marginTop: 3, fontSize: 9, color: '#555555', textAlign: 'right' }, totalRow: { backgroundColor: '#f6f6f6' }, totalText: { fontSize: 12, fontWeight: 900 },
  remarks: { marginTop: 12, minHeight: 40, borderWidth: 1, borderColor: '#dedede', paddingHorizontal: 12, paddingVertical: 9 },
  signatures: { marginTop: 40, flexDirection: 'row', justifyContent: 'space-between' }, sign: { width: '30%', borderTopWidth: 1, borderTopColor: '#777777', paddingTop: 7, fontSize: 8, color: '#666666' },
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
function date(value) { const d = value ? new Date(value) : new Date(); return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }); }
function absolute(raw, base) { if (!raw) return null; try { return new URL(String(raw), base).href; } catch { return null; } }
async function embeddedImage(raw, requestUrl, apiUrl) {
  const url = absolute(raw, requestUrl);
  if (!url || url.startsWith('data:')) return url;
  const image = await fetchImage(url, requestUrl, apiUrl);
  return image ? `data:${assetMime(url, image.contentType)};base64,${image.content.toString('base64')}` : null;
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
    e(View, { style: s.table }, e(View, { style: [s.tr, s.th], fixed: true }, e(Text, { style: [s.c1, s.head] }, '#'), e(Text, { style: [s.c3, s.head] }, 'ITEM'), e(Text, { style: [s.c4, s.head] }, 'QUANTITY')),
      ...lines.map((line, index) => {
        const qty = quantities[index]; const item = itemText(line);
        const notes = [...(Array.isArray(line.cutLines) ? line.cutLines : []).map((text) => `Cut ${text}`), line.remark ? `Remark: ${line.remark}` : '', cameBackText(line)].filter(Boolean);
        const unit = qty.isArea ? 'Sq ft' : qty.isBoxed ? qty.unitLabel : (line.unit || 'PC');
        return e(View, { key: line.pickLineId || index, style: s.tr, wrap: false },
          e(Text, { style: s.c1 }, String(index + 1)),
          e(View, { style: s.c3 }, e(Text, { style: s.itemName }, item.title), item.about || line.shadeText ? e(Text, { style: s.itemAbout }, item.about, line.shadeText ? e(Text, { style: { fontWeight: 900, color: '#202020' } }, `${item.about ? '  ·  ' : ''}${line.shadeText}`) : null) : null, ...notes.map((text) => e(Text, { key: text, style: s.itemNote }, text))),
          e(View, { style: s.c4 }, e(Text, { style: s.qtyMain }, `${qtyText(qty)} ${/^box$/i.test(unit) ? 'Box' : unit}`), qty.isBoxed ? e(Text, { style: s.qtySub }, `${qty.piecesLabel} · ${qty.piecesPerBox} pc/box`) : null));
      }),
      lines.length ? e(View, { style: [s.tr, s.totalRow], wrap: false }, e(Text, { style: s.c1 }, ''), e(Text, { style: [s.c3, s.totalText] }, `Total (${lines.length} item${lines.length === 1 ? '' : 's'})`), e(Text, { style: [s.c4, s.totalText] }, totalsText(quantities))) : null),
    challan.remarks ? e(View, { style: s.remarks, wrap: false }, e(Text, { style: s.label }, 'Remarks'), e(Text, { style: s.itemNote }, challan.remarks)) : null, e(View, { style: s.signatures, wrap: false }, e(Text, { style: s.sign }, 'Godown signature'), pickup ? null : e(Text, { style: s.sign }, 'Driver signature'), e(Text, { style: s.sign }, 'Customer signature')), e(View, { style: s.footer, fixed: true }, e(Text, null, settings.supportPhone || settings.supportEmail || ''), e(Text, { render: ({ subPageNumber, subPageTotalPages }) => `${challan.challanNumber}   ${subPageNumber}/${subPageTotalPages}` })),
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
