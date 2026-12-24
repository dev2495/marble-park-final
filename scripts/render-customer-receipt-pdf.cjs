/* eslint-disable */
const kit = require('./lib/finance-pdf-kit.cjs');
const { React, Document, Page, Text, View, renderToBuffer, styles: s, money, date, embeddedImage, fetchGql, header } = kit;
const { documentParty } = require('../packages/pricing-contract/document-party');

async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  if (!id || !requestUrl || !apiUrl) throw new Error('Usage: render-customer-receipt-pdf.cjs <id> <requestUrl> <apiUrl>');
  const data = await fetchGql('query($id: ID!) { customerPayment(id: $id) documentSettings { data } }', { id }, apiUrl);
  const payment = data.customerPayment; if (!payment) throw new Error('Receipt not found');
  const settings = data.documentSettings?.data || {}; settings.logoUrl = await embeddedImage(settings.logoUrl || '/brand/marble-park-logo.png', requestUrl, apiUrl);
  const e = React.createElement;
  // "Received from ABC Interiors Pvt Ltd (Devarsh)" when the money was for a document in another name.
  const party = documentParty({ billTo: payment.billTo }, payment.customer || {});
  const receivedFrom = party.isOtherName ? `${party.billTo.name} (${party.contact.name})` : (party.contact.name || 'Customer');
  // The paper says the full sum that came in on this receipt, even when parts of it were counted for several orders since.
  const story = payment.story || null;
  const whole = Boolean(story?.isRoot);
  const received = whole ? Number(story.received) : Number(payment.amount || 0);
  const kept = whole ? Number(story.kept) : 0;
  const onInvoices = (payment.allocations || []).filter((row) => row.status === 'posted').map((row) => ({ label: row.invoice?.orderNumber ? `Sales order ${row.invoice.orderNumber}` : 'Invoice', invoice: row.invoice?.invoiceNumber, amount: row.amount }));
  const billed = onInvoices.reduce((sum, row) => sum + Math.round(Number(row.amount || 0) * 100), 0);
  const usedFor = billed && billed === Math.round(received * 100) ? onInvoices : [
    ...(whole ? story.uses : payment.order ? [{ orderNumber: payment.order.orderNumber, amount: payment.amount }] : []).map((row) => ({ label: row.orderNumber ? `Sales order ${row.orderNumber}` : 'Invoices', amount: row.amount })),
    ...(kept > 0 ? [{ label: 'Advance, to use on any order', amount: kept }] : []),
    ...(whole && story.paidBack > 0 ? [{ label: 'Paid back to the customer', amount: story.paidBack }] : []),
  ];
  const c1 = { width: '42%', fontSize: 8 }, c2 = { width: '30%', fontSize: 8 }, c3 = { width: '28%', fontSize: 8, textAlign: 'right' };
  const document = e(Document, null, e(Page, { size: 'A4', style: s.page },
    e(View, { style: s.rule }), header(e, settings, payment.status === 'void' ? 'CANCELLED RECEIPT' : whole && story.isAdvance && !payment.salesOrderId ? 'ADVANCE RECEIPT' : 'PAYMENT RECEIPT', payment.receiptNumber, requestUrl),
    e(View, { style: s.panels },
      e(View, { style: s.panel }, e(Text, { style: s.label }, 'Received from'), e(Text, { style: s.value }, receivedFrom), party.isOtherName && party.billTo.gstin ? e(Text, { style: s.small }, `GSTIN ${party.billTo.gstin}`) : null, e(Text, { style: s.small }, payment.customer?.mobile || ''), e(Text, { style: s.small }, payment.customer?.siteAddress || '')),
      e(View, { style: s.panel }, e(Text, { style: s.label }, 'Payment detail'), e(Text, { style: s.value }, money(received)), e(Text, { style: s.small }, `${String(payment.paymentMode || '').toUpperCase()} · ${payment.moneyAccount || 'bank'}`), e(Text, { style: s.small }, `Received: ${date(payment.receivedAt)}`), payment.reference ? e(Text, { style: s.small }, `Ref: ${payment.reference}`) : null, story && !whole ? e(Text, { style: s.small }, `Part of receipt ${story.rootReceiptNumber} for ${money(story.received)}`) : null),
    ),
    e(View, { style: s.table }, e(View, { style: [s.tr, s.th] }, e(Text, { style: c1 }, 'USED FOR'), e(Text, { style: c2 }, 'INVOICE'), e(Text, { style: c3 }, 'AMOUNT')),
      ...usedFor.map((row, index) => e(View, { key: index, style: s.tr }, e(Text, { style: c1 }, row.label), e(Text, { style: c2 }, row.invoice || '-'), e(Text, { style: c3 }, money(row.amount)))),
    ),
    e(View, { style: s.total }, e(Text, null, 'Received'), e(Text, null, money(received))),
    kept > 0 ? e(View, { style: { marginTop: 5, marginLeft: 'auto', width: 220, flexDirection: 'row', justifyContent: 'space-between', fontSize: 9 } }, e(Text, null, 'Advance still with us'), e(Text, null, money(kept))) : null,
    e(View, { style: s.note }, e(Text, { style: s.label }, 'Narration'), e(Text, { style: s.small }, whole && story.uses.length + (kept > 0 ? 1 : 0) > 1 ? 'Thank you. The money was used as shown above.' : payment.notes || 'Payment received with thanks.')),
    e(View, { style: s.footer }, e(Text, null, settings.supportPhone || settings.supportEmail || ''), e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}` })),
  ));
  const buffer = await renderToBuffer(document);
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(payment.receiptNumber || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
