/* eslint-disable */
// Management reports with tables: the monthly sales audit and the architect commission ledger.
// The same rows as the Excel file, from accountReportPdf.
const React = require('react');
const { Document, Page, Text, View, StyleSheet } = require('@react-pdf/renderer');
const { renderToBuffer } = require('./lib/render-pdf.cjs');

const s = StyleSheet.create({
  page: { paddingTop: 24, paddingHorizontal: 24, paddingBottom: 34, fontFamily: 'Helvetica', color: '#202020', fontSize: 8, lineHeight: 1.3 },
  title: { fontSize: 16, fontFamily: 'Helvetica-Bold', lineHeight: 1.2 }, note: { color: '#444444', marginTop: 1.5 }, bold: { fontFamily: 'Helvetica-Bold' },
  heading: { fontSize: 12, fontFamily: 'Helvetica-Bold', marginTop: 12, marginBottom: 4 },
  head: { flexDirection: 'row', backgroundColor: '#7f2925', color: '#ffffff', fontFamily: 'Helvetica-Bold', alignItems: 'center' },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#cccccc' }, total: { flexDirection: 'row', backgroundColor: '#f3ece6', fontFamily: 'Helvetica-Bold' },
  cell: { paddingVertical: 3, paddingHorizontal: 4 }, right: { textAlign: 'right' }, minus: { color: '#a01818' },
  footer: { position: 'absolute', left: 24, right: 24, top: 571, flexDirection: 'row', justifyContent: 'space-between', fontSize: 7.5, color: '#666666' },
});
const text = (value) => String(value ?? '').replace(/₹/g, 'Rs ').replace(/[–—]/g, '-').replace(/×/g, 'x').replace(/·/g, '-');
const RIGHT = new Set(['inr', 'num', 'pct']);
const WEIGHT = { inr: 1.15, num: 0.7, pct: 0.6, date: 0.85 };
function show(column, value) {
  if (value === undefined || value === null || value === '') return '';
  if (column.kind === 'inr') return Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (column.kind === 'pct') return `${Number(value)}%`;
  if (column.kind === 'date') return new Date(value).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
  return text(value);
}

async function fetchReport(kind, filters, apiUrl) {
  const token = String(process.env.PDF_SESSION_TOKEN || '').trim();
  if (!token) throw new Error('Login required');
  const response = await fetch(apiUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ query: 'query($kind: String!, $filters: AccountFilterInput) { accountReportPdf(kind: $kind, filters: $filters) }', variables: { kind, filters } }) });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) throw new Error(payload.errors?.[0]?.message || 'Report not found');
  return payload.data.accountReportPdf;
}

function build(report) {
  const e = React.createElement;
  const table = (data, at) => {
    const last = at === report.tables.length - 1; // its headings are printed again on every page
    const flex = (column) => WEIGHT[column.kind] || (column.width ? Math.max(1, column.width / 18) : 1.4);
    const line = (style, values, key, fixed) => e(View, { style, key, wrap: false, fixed }, ...data.columns.map((column, index) => e(Text, { key: column.key, style: [s.cell, { flex: flex(column) }, RIGHT.has(column.kind) ? s.right : {}, column.kind === 'inr' && Number(values[index]?.raw) < 0 ? s.minus : {}] }, values[index]?.text ?? '')));
    const cells = (row) => data.columns.map((column) => ({ text: show(column, row[column.key]), raw: row[column.key] }));
    // Rows stand directly on the page: one tall box around hundreds of rows breaks the page maths of the library.
    return e(React.Fragment, { key: data.title },
      e(Text, { style: s.heading, minPresenceAhead: 50 }, data.title),
      line(s.head, data.columns.map((column) => ({ text: text(column.label) })), 'head', last),
      ...data.rows.map((row, index) => line(s.row, cells(row), `r${index}`)),
      data.rows.length ? null : e(Text, { style: { padding: 6 }, key: 'none' }, 'Nothing in this period.'),
      data.totals ? line(s.total, cells(data.totals).map((cell, index) => (index === 0 ? { text: 'Total' } : cell)), 'total') : null);
  };
  return e(Document, { title: report.title }, e(Page, { size: 'A4', orientation: 'landscape', style: s.page },
    e(Text, { style: s.title }, text(`Marble Park: ${report.title}`)),
    ...report.notes.map(([label, value]) => e(Text, { key: label, style: s.note }, e(Text, { style: s.bold }, `${label}: `), text(value))),
    e(Text, { style: s.note }, 'All amounts are in rupees.'),
    ...report.tables.map(table),
    e(View, { style: s.footer, fixed: true }, e(Text, null, 'For management only'), e(Text, { render: ({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}` })),
  ));
}

async function main() {
  const [, , kind, requestUrl, apiUrl] = process.argv;
  if (!kind || !apiUrl) throw new Error('Usage: render-account-report-pdf.cjs <kind> <requestUrl> <apiUrl>');
  const params = new URL(requestUrl).searchParams;
  const filters = {};
  for (const key of ['month', 'from', 'to', 'ownerId', 'architectId', 'payout', 'search']) if (params.get(key)) filters[key] = params.get(key);
  const report = await fetchReport(kind, filters, apiUrl);
  const buffer = await renderToBuffer(build(report));
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(report.fileName)}\n`);
  process.stdout.write(buffer);
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
