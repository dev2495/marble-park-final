/* eslint-disable */
// The note that travels with goods sent back to a supplier: what goes, from which batch and why.
// Prices appear only when the server sends them, which it does only for people who may see buying cost.
const kit = require('./lib/finance-pdf-kit.cjs');
const { React, Document, Page, Text, View, renderToBuffer, styles: s, money, date, embeddedImage, fetchGql, header } = kit;

const text = (value) => String(value ?? '').replace(/₹/g, 'Rs ').replace(/[–—]/g, '-').replace(/×/g, 'x');

async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  if (!id || !requestUrl || !apiUrl) throw new Error('Usage: render-supplier-return-pdf.cjs <id> <requestUrl> <apiUrl>');
  const data = await fetchGql('query($id: ID!) { supplierReturn(id: $id) documentSettings { data } }', { id }, apiUrl);
  const row = data.supplierReturn; if (!row) throw new Error('Supplier return not found');
  const settings = data.documentSettings?.data || {}; settings.logoUrl = await embeddedImage(settings.logoUrl || '/brand/marble-park-logo.png', requestUrl, apiUrl);
  const e = React.createElement;
  const priced = row.lines.some((line) => Number(line.value) > 0);
  const c1 = { width: priced ? '44%' : '58%', fontSize: 9, paddingRight: 6 }, c2 = { width: '22%', fontSize: 9, paddingRight: 6 }, c3 = { width: priced ? '18%' : '20%', fontSize: 9, textAlign: 'right' }, c4 = { width: '16%', fontSize: 9, textAlign: 'right' };
  const slabs = (line) => (Array.isArray(line.lot?.slabs) && line.lot.slabs.length ? `Batch of ${line.lot.slabs.length} slabs` : '');
  const sign = (label) => e(View, { key: label, style: { width: '30%', borderTopWidth: 1, borderTopColor: '#77716c', paddingTop: 4 } }, e(Text, { style: s.small }, label));
  const document = e(Document, { title: `Return note ${row.returnNumber}` }, e(Page, { size: 'A4', style: s.page },
    e(View, { style: s.rule }), header(e, settings, row.status === 'cancelled' ? 'CANCELLED RETURN NOTE' : 'GOODS RETURN NOTE', row.returnNumber, requestUrl),
    e(View, { style: s.panels },
      e(View, { style: s.panel }, e(Text, { style: s.label }, 'Supplier'), e(Text, { style: s.value }, text(row.vendorName)), row.goodsReceiptNumber ? e(Text, { style: s.small }, `Received on ${row.goodsReceiptNumber}`) : null),
      e(View, { style: s.panel }, e(Text, { style: s.label }, row.sentAt ? 'Sent on' : 'Not sent yet'), e(Text, { style: s.value }, date(row.sentAt || row.createdAt)), e(Text, { style: s.small }, text([row.vehicleNumber && `Vehicle ${row.vehicleNumber}`, row.lrNumber && `LR ${row.lrNumber}`].filter(Boolean).join(', ')) || ' ')),
    ),
    e(View, { style: s.table }, e(View, { style: [s.tr, s.th], fixed: true }, e(Text, { style: c1 }, 'ITEM'), e(Text, { style: c2 }, 'BATCH'), e(Text, { style: c3 }, 'QUANTITY'), priced ? e(Text, { style: c4 }, 'VALUE') : null),
      ...row.lines.map((line) => e(View, { key: line.id, style: s.tr, wrap: false },
        e(View, { style: c1 }, e(Text, null, text(line.name)), e(Text, { style: s.small }, text(line.sku))),
        e(View, { style: c2 }, e(Text, null, text(line.lot?.lotNumber || '')), e(Text, { style: s.small }, text([line.lot?.supplierBatch && `Your batch ${line.lot.supplierBatch}`, line.lot?.shade && `Shade ${line.lot.shade}`, slabs(line)].filter(Boolean).join(', ')) || ' ')),
        e(Text, { style: c3 }, text(line.quantityText)), priced ? e(Text, { style: c4 }, Number(line.value) > 0 ? money(line.value) : 'Not known') : null))),
    priced ? e(View, { style: [s.total, { width: 300 }] }, e(Text, null, 'Value at our buying cost'), e(Text, null, money(row.lines.reduce((sum, line) => sum + Number(line.value || 0), 0)))) : null,
    e(View, { style: s.note, wrap: false }, e(Text, { style: s.label }, 'Why the goods go back'), e(Text, { style: s.small }, text(row.reason)), e(Text, { style: [s.label, { marginTop: 8 }] }, 'What we ask for'), e(Text, { style: s.small }, row.wants === 'money' ? 'Money back for these goods.' : 'New goods in place of these.'), row.notes ? e(Text, { style: [s.small, { marginTop: 8 }] }, text(row.notes)) : null),
    e(View, { style: { marginTop: 60, flexDirection: 'row', justifyContent: 'space-between' }, wrap: false }, ['Given by', 'Driver', 'Received by supplier'].map(sign)),
    e(View, { style: s.footer, fixed: true }, e(Text, null, settings.supportPhone || settings.supportEmail || ''), e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}` })),
  ));
  const buffer = await renderToBuffer(document);
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(row.returnNumber || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
