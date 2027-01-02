/* eslint-disable */
// 7 PM Reserve Sheet: goods in the godown that orders have booked and nobody has set aside yet.
// It never carries an amount of money.
const React = require('react');
const { Document, Page, Text, View, StyleSheet } = require('@react-pdf/renderer');
const { renderToBuffer } = require('./lib/render-pdf.cjs');

const s = StyleSheet.create({
  page: { paddingTop: 22, paddingHorizontal: 22, paddingBottom: 36, fontFamily: 'Helvetica', color: '#202020', fontSize: 9, lineHeight: 1.3 },
  head: { flexDirection: 'row', justifyContent: 'space-between', borderBottomWidth: 2, borderBottomColor: '#202020', paddingBottom: 6 },
  title: { fontSize: 17, fontFamily: 'Helvetica-Bold', lineHeight: 1.2 }, muted: { color: '#555555' }, right: { textAlign: 'right' }, bold: { fontFamily: 'Helvetica-Bold' },
  group: { marginTop: 9, padding: 4, backgroundColor: '#ededed', fontFamily: 'Helvetica-Bold', fontSize: 11 },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#aaaaaa', paddingVertical: 4 },
  tick: { width: 26 }, box: { width: 11, height: 11, borderWidth: 1, borderColor: '#202020' },
  item: { flex: 1, paddingRight: 8 }, name: { fontSize: 11, fontFamily: 'Helvetica-Bold', lineHeight: 1.2 },
  qty: { width: 96, paddingRight: 8, fontSize: 12, fontFamily: 'Helvetica-Bold' }, order: { width: 142, paddingRight: 8 }, when: { width: 72 },
  change: { fontFamily: 'Helvetica-Bold', color: '#a01818' }, late: { color: '#a01818', fontFamily: 'Helvetica-Bold' },
  colHead: { flexDirection: 'row', paddingTop: 5, color: '#555555', fontSize: 8 },
  end: { marginTop: 24, flexDirection: 'row', justifyContent: 'space-between' }, endSign: { width: '40%', borderTopWidth: 1, borderTopColor: '#777777', paddingTop: 4, color: '#555555' },
  footer: { position: 'absolute', left: 22, right: 22, top: 817, flexDirection: 'row', justifyContent: 'space-between', fontSize: 8, color: '#666666' },
});
const text = (value) => String(value ?? '').replace(/₹/g, 'Rs ').replace(/[–—]/g, '-').replace(/×/g, 'x');
const when = (value) => new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const CHANGE = { changed: 'CHANGED', released: 'RELEASED: take the name off' };

async function fetchSheet(search, apiUrl) {
  const token = String(process.env.PDF_SESSION_TOKEN || '').trim();
  if (!token) throw new Error('Login required');
  const response = await fetch(apiUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ query: 'query($search: String) { reserveSheet(search: $search) }', variables: { search } }) });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) throw new Error(payload.errors?.[0]?.message || 'Reserve sheet not found');
  return payload.data.reserveSheet;
}

function build(sheet) {
  const e = React.createElement;
  const groups = new Map();
  for (const row of sheet.rows) groups.set(row.salespersonName, [...(groups.get(row.salespersonName) || []), row]);
  const late = sheet.rows.filter((row) => row.late).length;
  return e(Document, { title: '7 PM Reserve Sheet' }, e(Page, { size: 'A4', style: s.page },
    e(View, { style: s.head },
      e(View, null, e(Text, { style: s.title }, '7 PM Reserve Sheet'), e(Text, { style: s.muted }, 'Set these goods aside and write the order number and salesperson on the boxes')),
      e(View, null, e(Text, { style: [s.bold, s.right] }, when(sheet.madeAt)), e(Text, { style: [s.muted, s.right] }, `${sheet.rows.length} to do${late ? `, ${late} from an earlier day` : ''}`))),
    e(View, { style: s.colHead, fixed: true }, e(Text, { style: s.tick }, 'Done'), e(Text, { style: s.item }, 'Item, size and batch'), e(Text, { style: [s.qty, { fontSize: 8, fontFamily: 'Helvetica' }] }, 'Set aside'), e(Text, { style: s.order }, 'Order and party'), e(Text, { style: s.when }, 'Booked')),
    sheet.rows.length ? null : e(Text, { style: { marginTop: 20 } }, 'Nothing is waiting to be set aside.'),
    ...Array.from(groups, ([name, rows]) => [
      e(Text, { key: `g-${name}`, style: s.group, minPresenceAhead: 40 }, text(`Salesperson: ${name || 'Not known'}`)),
      ...rows.map((row) => e(View, { key: row.id, style: s.row, wrap: false },
        e(View, { style: s.tick }, e(View, { style: s.box })),
        e(View, { style: s.item }, e(Text, { style: s.name }, text(row.itemName)), row.itemDetail ? e(Text, null, text(row.itemDetail)) : null, row.batchText ? e(Text, { style: s.muted }, text(row.batchText)) : null, row.remark ? e(Text, null, text(`Remark: ${row.remark}`)) : null,
          CHANGE[row.change] ? e(Text, { style: s.change }, text(`${CHANGE[row.change]}${row.reason ? `. ${row.reason}` : ''}`)) : null),
        e(View, { style: s.qty }, e(Text, null, text(row.quantityText)), row.oldQuantityText ? e(Text, { style: [s.change, { fontSize: 9 }] }, text(`was ${row.oldQuantityText}`)) : null),
        e(View, { style: s.order }, e(Text, { style: s.bold }, text(row.orderNumber)), e(Text, null, text(row.customerName))),
        e(View, { style: s.when }, e(Text, null, when(row.at)), row.late ? e(Text, { style: s.late }, 'Left over') : null))),
    ]).flat(),
    e(View, { style: s.end, wrap: false }, e(Text, { style: s.endSign }, 'Set aside by'), e(Text, { style: s.endSign }, 'Checked by')),
    e(View, { style: s.footer, fixed: true }, e(Text, null, 'After setting aside, tick Acknowledge in the app: Daily stock bookings.'), e(Text, { render: ({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}` })),
  ));
}

async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  if (!id || !apiUrl) throw new Error('Usage: render-reserve-sheet-pdf.cjs <id> <requestUrl> <apiUrl>');
  const sheet = await fetchSheet(new URL(requestUrl).searchParams.get('search') || '', apiUrl);
  const buffer = await renderToBuffer(build(sheet));
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(`Reserve sheet ${new Date(sheet.madeAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}`)}\n`);
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
