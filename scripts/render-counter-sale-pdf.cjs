/* eslint-disable */
// Receipt and slip of a counter sale on one page: what was sold, how it was paid, and a place to sign for the goods.
const kit = require('./lib/finance-pdf-kit.cjs');
const { React, Document, Page, Text, View, renderToBuffer, styles: s, money, date, embeddedImage, fetchGql, header } = kit;

const MODES = { cash: 'Cash', upi: 'UPI', card: 'Card', cheque: 'Cheque', neft: 'NEFT', rtgs: 'RTGS', bank_transfer: 'Bank transfer', other: 'Other' };

async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  if (!id || !requestUrl || !apiUrl) throw new Error('Usage: render-counter-sale-pdf.cjs <id> <requestUrl> <apiUrl>');
  const data = await fetchGql('query($id: ID!) { counterSale(id: $id) documentSettings { data } }', { id }, apiUrl);
  const sale = data.counterSale; if (!sale) throw new Error('Counter sale not found');
  const settings = data.documentSettings?.data || {}; settings.logoUrl = await embeddedImage(settings.logoUrl || '/brand/marble-park-logo.png', requestUrl, apiUrl);
  const e = React.createElement;
  const c1 = { width: '46%', fontSize: 9, paddingRight: 6 }, c2 = { width: '18%', fontSize: 9, textAlign: 'right' };
  const sum = (label, value) => e(View, { key: label, style: { marginTop: 5, marginLeft: 'auto', width: 300, flexDirection: 'row', justifyContent: 'space-between', fontSize: 9 } }, e(Text, null, label), e(Text, null, value));
  const document = e(Document, null, e(Page, { size: 'A4', style: s.page },
    e(View, { style: s.rule }), header(e, settings, sale.cancelled ? 'CANCELLED SALE' : 'RECEIPT AND SLIP', sale.orderNumber, requestUrl),
    e(View, { style: s.panels },
      e(View, { style: s.panel }, e(Text, { style: s.label }, 'Customer'), e(Text, { style: s.value }, sale.customer.name), sale.customer.mobile ? e(Text, { style: s.small }, sale.customer.mobile) : null),
      e(View, { style: s.panel }, e(Text, { style: s.label }, 'Counter sale'), e(Text, { style: s.value }, date(sale.createdAt)), e(Text, { style: s.small }, `Slip ${sale.slips.map((slip) => slip.number).join(', ')}`), sale.seller ? e(Text, { style: s.small }, `Sold by ${sale.seller}`) : null),
    ),
    e(View, { style: s.table }, e(View, { style: [s.tr, s.th], fixed: true }, e(Text, { style: c1 }, 'ITEM'), e(Text, { style: c2 }, 'QUANTITY'), e(Text, { style: c2 }, 'RATE'), e(Text, { style: c2 }, sale.taxMode === 'gst' ? 'WITH GST' : 'AMOUNT')),
      ...sale.items.map((item) => e(View, { key: item.id, style: s.tr, wrap: false },
        e(View, { style: c1 }, e(Text, null, item.name), e(Text, { style: s.small }, [item.sku, ...item.shades.map((shade) => `Shade ${shade}`)].join(', '))),
        e(Text, { style: c2 }, item.quantityText), e(View, { style: c2 }, e(Text, null, money(item.rate)), e(Text, { style: s.small }, `per ${item.rateUnit}`)), e(Text, { style: c2 }, money(item.amount)))),
    ),
    sale.taxMode === 'gst' ? sum('Goods', money(sale.taxable)) : null,
    sale.taxMode === 'gst' ? sum('GST', money(sale.gst)) : null,
    e(View, { style: [s.total, { width: 300 }] }, e(Text, null, 'Total'), e(Text, null, money(sale.total))),
    ...sale.payments.map((row) => sum(`${MODES[row.mode] || row.mode}, ${row.receiptNumber}${row.reference ? `, ref ${row.reference}` : ''}`, money(row.amount))),
    sale.payments.some((row) => row.givenBack > 0) ? sum('Given back', money(sale.payments.reduce((total, row) => total + row.givenBack, 0))) : null,
    e(View, { style: [s.note, { flexDirection: 'row', justifyContent: 'space-between', minHeight: 78 }], wrap: false },
      e(View, { style: { width: '55%' } }, e(Text, { style: s.label }, 'Goods received'), e(Text, { style: s.small }, sale.cancelled ? `This sale was cancelled: ${sale.cancelReason || ''}` : 'Paid in full. I have checked and taken these goods.')),
      e(View, { style: { width: '38%', justifyContent: 'flex-end' } }, e(View, { style: { borderTopWidth: 1, borderTopColor: '#77716c', paddingTop: 4 } }, e(Text, { style: s.small }, 'Customer signature')))),
    e(View, { style: s.footer, fixed: true }, e(Text, null, settings.supportPhone || settings.supportEmail || ''), e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}` })),
  ));
  const buffer = await renderToBuffer(document);
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(sale.orderNumber || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
