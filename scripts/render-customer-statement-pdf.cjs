/* eslint-disable */
const kit = require('./lib/finance-pdf-kit.cjs');
const { React, Document, Page, Text, View, renderToBuffer, styles: s, money, date, embeddedImage, fetchGql, header } = kit;
const { documentParty } = require('../packages/pricing-contract/document-party');

async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  if (!id || !requestUrl || !apiUrl) throw new Error('Usage: render-customer-statement-pdf.cjs <customerId> <requestUrl> <apiUrl>');
  // Optional ?from=YYYY-MM-DD&to=YYYY-MM-DD on the PDF address picks the period.
  let from = null; let to = null;
  try { const params = new URL(requestUrl).searchParams; from = params.get('from') || null; to = params.get('to') || null; } catch {}
  const data = await fetchGql('query($id: ID!, $from: String, $to: String) { customerLedger(customerId: $id, from: $from, to: $to, take: 5000) documentSettings { data } }', { id, from, to }, apiUrl);
  const ledger = data.customerLedger; if (!ledger) throw new Error('Customer account not found');
  const settings = data.documentSettings?.data || {}; settings.logoUrl = await embeddedImage(settings.logoUrl || '/brand/marble-park-logo.png', requestUrl, apiUrl);
  const e = React.createElement;
  const customer = ledger.customer || {};
  const customerName = documentParty({}, customer).contact.name || 'Customer';
  // Above zero the customer owes it; below zero the shop holds it for them.
  const balance = (value) => (Number(value) < 0 ? `${money(-value)} with us` : money(value));
  const mode = (row) => [String(row.paymentMode || '').replaceAll('_', ' ').toUpperCase(), row.reference ? `ref ${row.reference}` : ''].filter(Boolean).join(', ');
  const where = (row) => [
    ...(row.uses || []).map((use) => `${money(use.amount)} ${use.orderNumber ? `for ${use.orderNumber}` : 'on invoices'}`),
    Number(row.kept) > 0 && (row.uses || []).length ? `${money(row.kept)} kept as advance` : '',
  ].filter(Boolean).join(', ');
  const small = { fontSize: 6.5, color: '#5f5f67', marginTop: 1.5 };
  const c1 = { width: '12%', fontSize: 7.5 }, c2 = { width: '43%', fontSize: 7.5, paddingRight: 6 }, c3 = { width: '14%', fontSize: 7.5, textAlign: 'right' }, c4 = { width: '14%', fontSize: 7.5, textAlign: 'right' }, c5 = { width: '17%', fontSize: 7.5, textAlign: 'right' };
  const rows = ledger.entries || [];
  const cut = Number(ledger.total || 0) > rows.length;
  const closing = cut && rows.length ? rows[rows.length - 1].balance : ledger.closingBalance;
  const period = [ledger.from ? date(ledger.from) : 'Start of account', ledger.to ? date(new Date(new Date(ledger.to).getTime() - 1)) : date(new Date())].join(' to ');
  const sums = ledger.totals || {};
  const line = (label, value) => e(Text, { style: s.small }, `${label}: ${money(value)}`);
  const document = e(Document, null, e(Page, { size: 'A4', style: s.page },
    e(View, { style: s.rule }), header(e, settings, 'CUSTOMER LEDGER', customerName, requestUrl),
    e(View, { style: s.panels },
      e(View, { style: s.panel }, e(Text, { style: s.label }, 'Customer'), e(Text, { style: s.value }, customerName), e(Text, { style: s.small }, [customer.siteAddress, customer.city].filter(Boolean).join(', ')), e(Text, { style: s.small }, customer.mobile || '')),
      e(View, { style: s.panel }, e(Text, { style: s.label }, 'Period'), e(Text, { style: s.value }, period), line('Orders', sums.ordered), line('Received', sums.received), Number(sums.returned) > 0 ? line('Goods returned', sums.returned) : null, Number(sums.paidBack) > 0 ? line('Paid back', sums.paidBack) : null),
    ),
    e(View, { style: s.table }, e(View, { style: [s.tr, s.th], fixed: true }, e(Text, { style: c1 }, 'DATE'), e(Text, { style: c2 }, 'DETAILS'), e(Text, { style: c3 }, 'TO PAY'), e(Text, { style: c4 }, 'RECEIVED'), e(Text, { style: c5 }, 'BALANCE')),
      e(View, { style: s.tr, wrap: false }, e(Text, { style: c1 }, ''), e(Text, { style: c2 }, 'Opening balance'), e(Text, { style: c3 }, ''), e(Text, { style: c4 }, ''), e(Text, { style: c5 }, balance(ledger.openingBalance))),
      ...rows.map((row) => e(View, { key: row.id, style: s.tr, wrap: false }, e(Text, { style: c1 }, date(row.at)),
        e(View, { style: c2 }, e(Text, null, [row.title, row.number, row.kind === 'return' || row.kind === 'refund' ? row.orderNumber : ''].filter(Boolean).join(' ')),
          mode(row) ? e(Text, { style: small }, mode(row)) : null, where(row) ? e(Text, { style: small }, where(row)) : null, row.billedAs ? e(Text, { style: small }, `Billed as ${row.billedAs}`) : null),
        e(Text, { style: c3 }, Number(row.debit) ? money(row.debit) : ''), e(Text, { style: c4 }, Number(row.credit) ? money(row.credit) : ''), e(Text, { style: c5 }, balance(row.balance)))),
      cut ? e(View, { style: s.tr }, e(Text, { style: { ...c2, width: '100%' } }, `Showing the first ${rows.length} of ${ledger.total} entries. Choose a shorter period for the rest.`)) : null,
    ),
    e(View, { style: s.total }, e(Text, null, Number(closing) < 0 ? 'Your money with us' : 'Balance to pay'), e(Text, null, money(Math.abs(Number(closing))))),
    !cut && !ledger.to && Number(ledger.returnCredit) > 0 ? e(Text, { style: { ...s.small, textAlign: 'right' } }, `Includes ${money(ledger.returnCredit)} for returned goods, to come off the next bill.`) : null,
    !cut && !ledger.to && Number(closing) > 0 && Number(ledger.advance?.available) > 0 ? e(Text, { style: { ...s.small, textAlign: 'right' } }, `Advance of ${money(ledger.advance.available)} is already taken off.`) : null,
    e(View, { style: s.footer }, e(Text, null, settings.supportPhone || settings.supportEmail || ''), e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}` })),
  ));
  const buffer = await renderToBuffer(document);
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(customerName || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
