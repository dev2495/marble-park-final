/* eslint-disable */
// One page for the driver: the stops in order, what goes to each, what to collect and where to sign.
// It never carries a price of goods or what we pay for the vehicle.
const React = require('react');
const { Document, Page, Text, View, StyleSheet } = require('@react-pdf/renderer');
const { renderToBuffer } = require('./lib/render-pdf.cjs');

const s = StyleSheet.create({
  page: { paddingTop: 26, paddingHorizontal: 28, paddingBottom: 40, fontFamily: 'Helvetica', color: '#202020', fontSize: 9, lineHeight: 1.35 },
  head: { flexDirection: 'row', justifyContent: 'space-between', borderBottomWidth: 2, borderBottomColor: '#202020', paddingBottom: 8 },
  title: { fontSize: 18, fontFamily: 'Helvetica-Bold', lineHeight: 1.2 }, vehicle: { fontSize: 18, fontFamily: 'Helvetica-Bold', textAlign: 'right', lineHeight: 1.2 }, muted: { color: '#555555' }, right: { textAlign: 'right' },
  facts: { flexDirection: 'row', marginTop: 8, marginBottom: 4 }, fact: { flex: 1, paddingRight: 10 }, label: { fontSize: 8, color: '#555555' }, value: { fontSize: 10.5, fontFamily: 'Helvetica-Bold' },
  note: { marginTop: 4, padding: 6, borderWidth: 1, borderColor: '#bbbbbb' },
  stop: { marginTop: 10, borderWidth: 1, borderColor: '#202020' }, stopHead: { flexDirection: 'row', padding: 7, backgroundColor: '#f1f1f1' },
  number: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#202020', color: '#ffffff', fontSize: 13, fontFamily: 'Helvetica-Bold', textAlign: 'center', paddingTop: 4, marginRight: 8 },
  name: { fontSize: 12, fontFamily: 'Helvetica-Bold', lineHeight: 1.25 }, collect: { width: 122, marginLeft: 8, borderWidth: 1, borderColor: '#202020', backgroundColor: '#ffffff', padding: 5, alignItems: 'center' }, money: { fontSize: 12, fontFamily: 'Helvetica-Bold' },
  slip: { paddingHorizontal: 7, paddingTop: 5, flexDirection: 'row', justifyContent: 'space-between' }, slipText: { fontFamily: 'Helvetica-Bold' },
  row: { flexDirection: 'row', paddingHorizontal: 7, paddingVertical: 2.5, borderTopWidth: 0.5, borderTopColor: '#cccccc' }, item: { flex: 1, paddingRight: 8 }, shade: { width: 92, paddingRight: 8 }, qty: { width: 92, fontFamily: 'Helvetica-Bold', textAlign: 'right' }, weight: { width: 82, textAlign: 'right', color: '#555555' },
  sign: { flexDirection: 'row', borderTopWidth: 0.5, borderTopColor: '#202020', marginTop: 5 }, signBox: { flex: 1, height: 40, padding: 4, borderRightWidth: 0.5, borderRightColor: '#202020' }, signLast: { flex: 1, height: 40, padding: 4 },
  end: { marginTop: 22, flexDirection: 'row', justifyContent: 'space-between' }, endSign: { width: '30%', borderTopWidth: 1, borderTopColor: '#777777', paddingTop: 4, color: '#555555' },
  footer: { position: 'absolute', left: 28, right: 28, bottom: 16, flexDirection: 'row', justifyContent: 'space-between', fontSize: 8, color: '#666666' },
});
const rupees = (value) => `Rs ${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const day = (value) => (value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00+05:30` : value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');
// The built-in font has no glyph for some signs people type.
const text = (value) => String(value ?? '').replace(/₹/g, 'Rs ').replace(/[–—]/g, '-').replace(/×/g, 'x');

async function fetchTrip(id, apiUrl) {
  const token = String(process.env.PDF_SESSION_TOKEN || '').trim();
  if (!token) throw new Error('Login required');
  const response = await fetch(apiUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ query: 'query($id: ID!) { tripSheet(id: $id) }', variables: { id } }) });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) throw new Error(payload.errors?.[0]?.message || 'Trip not found');
  return payload.data.tripSheet;
}

function build(trip) {
  const e = React.createElement;
  const collect = trip.stops.reduce((sum, stop) => sum + Number(stop.collect || 0), 0);
  const fact = (label, value) => e(View, { style: s.fact, key: label }, e(Text, { style: s.label }, label), e(Text, { style: s.value }, text(value)));
  const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return e(Document, { title: `Trip sheet ${trip.loadNumber}` }, e(Page, { size: 'A4', style: s.page },
    e(View, { style: s.head },
      e(View, null, e(Text, { style: s.title }, 'Trip sheet'), e(Text, { style: s.muted }, `${trip.loadNumber}, ${day(trip.leftAt || trip.madeAt)}`)),
      e(View, null, e(Text, { style: s.vehicle }, text(trip.vehicleNumber || 'Vehicle not written')), e(Text, { style: [s.muted, s.right] }, text([trip.vehicleType, trip.transporterName || 'Our vehicle'].filter(Boolean).join(', '))))),
    e(View, { style: s.facts }, fact('Driver', trip.driverName || 'Not written'), fact('Driver phone', trip.driverPhone || 'Not written'), fact('Total weight', trip.weightText || 'Not known'), fact('Stops and slips', `${many(trip.stops.length, 'stop')}, ${many(trip.slipCount, 'slip')}`)),
    trip.notWeighed.length ? e(Text, { style: s.muted }, text(`Weight does not count: ${trip.notWeighed.join(', ')}`)) : null,
    trip.notes ? e(Text, { style: s.note }, text(trip.notes)) : null,
    ...trip.stops.map((stop, index) => e(View, { key: stop.customerId, style: s.stop, wrap: stop.slips.reduce((sum, slip) => sum + slip.items.length, 0) > 14 },
      e(View, { style: s.stopHead, wrap: false },
        e(Text, { style: s.number }, String(index + 1)),
        e(View, { style: { flex: 1 } }, e(Text, { style: s.name }, text(stop.customerName)), e(Text, null, text(stop.phone || 'No phone')), e(Text, null, text([stop.address, stop.area && !String(stop.address).toLowerCase().includes(String(stop.area).toLowerCase()) ? stop.area : ''].filter(Boolean).join(', ') || 'No address'))),
        stop.collect > 0 || stop.waiting > 0 ? e(View, { style: s.collect }, e(Text, { style: s.label }, 'Money to collect'), e(Text, { style: s.money }, stop.collect > 0 ? rupees(stop.collect) : 'None'), stop.waiting > 0 ? e(Text, { style: [s.label, { marginTop: 4, textAlign: 'center' }] }, `${rupees(stop.waiting)} already given, waiting for the office`) : null) : null),
      ...stop.slips.flatMap((slip) => [
        e(View, { key: slip.id, style: s.slip, wrap: false }, e(Text, { style: s.slipText }, text([`Slip ${slip.challanNumber}`, slip.orderNumber && `Order ${slip.orderNumber}`].filter(Boolean).join('   '))), e(Text, { style: s.muted }, text([slip.lrNumber && `LR ${slip.lrNumber}`, slip.ewayBillNumber && `E-way ${slip.ewayBillNumber}${slip.ewayValidTill ? ` till ${day(slip.ewayValidTill)}` : ''}`].filter(Boolean).join('   ')))),
        ...slip.items.map((item, at) => e(View, { key: `${slip.id}-${at}`, style: s.row, wrap: false }, e(Text, { style: s.item }, text(item.name)), e(Text, { style: s.shade }, text(item.shade)), e(Text, { style: s.qty }, text(item.text)), e(Text, { style: s.weight }, item.weightText || 'not weighed'))),
      ]),
      e(View, { style: s.sign, wrap: false }, e(View, { style: s.signBox }, e(Text, { style: s.label }, 'Received by (name and signature)')), e(View, { style: s.signBox }, e(Text, { style: s.label }, 'Time')), e(View, { style: s.signLast }, e(Text, { style: s.label }, stop.collect > 0 ? 'Money taken' : 'What came back, if anything'))))),
    e(View, { style: s.end, wrap: false }, e(Text, { style: s.endSign }, 'Godown signature'), e(Text, { style: s.endSign }, 'Driver signature'), e(Text, { style: s.endSign }, collect > 0 ? `Money to bring back: ${rupees(collect)}` : 'Vehicle came back at')),
    e(View, { style: s.footer, fixed: true }, e(Text, null, `${text(trip.loadNumber)}. Bring back every signed slip.`), e(Text, { render: ({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}` })),
  ));
}

async function main() {
  const [, , id, , apiUrl] = process.argv;
  if (!id || !apiUrl) throw new Error('Usage: render-trip-sheet-pdf.cjs <tripId> <requestUrl> <apiUrl>');
  const trip = await fetchTrip(id, apiUrl);
  const buffer = await renderToBuffer(build(trip));
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(`Trip sheet ${trip.loadNumber}`)}\n`); // names the downloaded file
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
