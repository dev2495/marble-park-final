import { Harness, Session, World } from '../harness';
import { paise } from '../money-support';
import { OwnerReportsService } from '../../src/modules/owner-reports/owner-reports.service';

/** Owner report "Credit orders": one row per credit order, money read the way the Payments page reads it, and an Excel file that follows the filters. */
describe('reports: credit orders', () => {
  let h: Harness; let admin: Session; let w: World;
  let credit: any; let cash: any; let shipped: any; let unsent: any; let cancelled: any; let invoice: any;

  const report = (filters: Record<string, any> = {}) => admin.gql(`query($f: OwnerReportFilters) { ownerReport(kind: "credit-orders", filters: $f) }`, { f: filters }).then((d) => d.ownerReport);
  const mine = (r: any) => (r.table?.rows || []).filter((row: any) => [credit.id, cash.id, shipped.id, unsent.id, cancelled.id].includes(row.id));
  const istDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);

  beforeAll(async () => {
    h = await Harness.boot(); admin = await h.as('admin');
    w = await h.world(admin, { stock: 40 });
    // Credit order, delivered and invoiced, part paid; invoice put past its due date.
    credit = await w.directOrder({ qty: 3, paymentMode: 'credit' });
    const { challan } = await w.ship(credit.id);
    await w.deliver(challan.id);
    invoice = await w.invoice(credit.id, challan.id);
    await h.prisma.salesInvoice.update({ where: { id: invoice.id }, data: { dueDate: new Date(Date.now() - 5 * 86400000 - 3600000) } });
    await w.receipt({ amount: 1000, salesInvoiceId: invoice.id });
    // Credit order sent but not yet delivered and not invoiced.
    shipped = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    await w.ship(shipped.id);
    // Credit order nothing sent; credit order cancelled; a cash order.
    unsent = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    cancelled = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    await w.cancelOrder(cancelled.id);
    cash = await w.directOrder({ qty: 1, paymentMode: 'cash' });
  });
  afterAll(async () => { await h?.close(); });

  it('lists credit orders only, cancelled left out unless asked for, with dispatch state and money per order', async () => {
    const r = await report({ ownerId: w.ownerId, search: w.customer.name });
    const rows = mine(r);
    const ids = rows.map((row: any) => row.id);
    expect(ids).toEqual(expect.arrayContaining([credit.id, shipped.id, unsent.id]));
    expect(ids).not.toContain(cash.id);
    expect(ids).not.toContain(cancelled.id);
    expect(rows).toHaveLength(3);

    const orders = await h.prisma.salesOrder.findMany({ where: { id: { in: ids } } });
    for (const row of rows) expect(paise(row.value)).toBe(paise(orders.find((o: any) => o.id === row.id)!.totalAmount));

    const byId = new Map(rows.map((row: any) => [row.id, row]));
    const c: any = byId.get(credit.id); const s: any = byId.get(shipped.id); const u: any = byId.get(unsent.id);
    expect(c.dispatch).toBe('Delivered');
    expect(s.dispatch).toBe('Sent');
    expect(u.dispatch).toBe('Not sent');
    expect(paise(s.sentValue)).toBe(paise(s.value));
    expect(u.sentValue).toBe(0);

    const inv = await h.prisma.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(paise(c.invoiced)).toBe(paise(inv.totalAmount));
    expect(paise(c.received)).toBe(paise(1000));
    expect(paise(c.outstanding)).toBe(paise(inv.openAmount));
    expect(paise(c.outstanding)).toBe(paise(Number(inv.totalAmount) - 1000));
    expect(c.due).toBe(istDay(inv.dueDate!));
    expect(c.late).toBe(5);
    expect(s.outstanding).toBe(0);
    expect(s.invoiced).toBe(0);

    // Customer account (Payments page) agrees: this customer's open invoices = outstanding on their credit orders.
    const account = (await admin.gql(`query($id: ID!) { customerAccount(customerId: $id) }`, { id: w.customer.id })).customerAccount;
    const total = rows.reduce((sum: number, row: any) => sum + paise(row.outstanding), 0);
    expect(total).toBe(paise(account.summary.openInvoices));

    // KPIs total the same rows.
    const kpi = (key: string) => r.kpis.find((k: any) => k.key === key)?.value;
    expect(kpi('n')).toBe(r.table.rows.length);
    expect(paise(kpi('out'))).toBe(r.table.rows.reduce((sum: number, row: any) => sum + paise(row.outstanding), 0));

    const withCancelled = mine(await report({ ownerId: w.ownerId, search: w.customer.name, status: 'all' }));
    expect(withCancelled.map((row: any) => row.id)).toContain(cancelled.id);
    expect(withCancelled.find((row: any) => row.id === cancelled.id).dispatch).toBe('Cancelled');
    expect(mine(await report({ search: w.customer.name, status: 'cancelled' })).map((row: any) => row.id)).toEqual([cancelled.id]);
    expect(mine(await report({ search: w.customer.name, status: 'delivered' })).map((row: any) => row.id)).toEqual([credit.id]);
  });

  it('outstanding-only and overdue-only filters', async () => {
    expect(mine(await report({ search: w.customer.name, due: 'outstanding' })).map((row: any) => row.id)).toEqual([credit.id]);
    expect(mine(await report({ search: w.customer.name, due: 'overdue' })).map((row: any) => row.id)).toEqual([credit.id]);
    await h.prisma.salesInvoice.update({ where: { id: invoice.id }, data: { dueDate: new Date(Date.now() + 10 * 86400000) } });
    try {
      expect(mine(await report({ search: w.customer.name, due: 'overdue' }))).toHaveLength(0);
      const row = mine(await report({ search: w.customer.name, due: 'outstanding' }))[0];
      expect(row.late).toBeNull();
    } finally {
      await h.prisma.salesInvoice.update({ where: { id: invoice.id }, data: { dueDate: new Date(Date.now() - 5 * 86400000 - 3600000) } });
    }
  });

  it('filters by order date (India time)', async () => {
    const today = istDay(new Date());
    expect(mine(await report({ preset: 'custom', from: today, to: today, search: w.customer.name }))).toHaveLength(3);
    expect(mine(await report({ preset: 'custom', from: '2026-01-01', to: '2026-01-31', search: w.customer.name }))).toHaveLength(0);
    // Move one order to 10 Jan 2026, 11:30 pm India time (still 10 Jan there, 6 pm UTC).
    await h.prisma.salesOrder.update({ where: { id: unsent.id }, data: { createdAt: new Date('2026-01-10T23:30:00+05:30') } });
    const jan = mine(await report({ preset: 'custom', from: '2026-01-10', to: '2026-01-10', search: w.customer.name }));
    expect(jan.map((row: any) => row.id)).toEqual([unsent.id]);
    expect(jan[0].date).toBe('2026-01-10');
    expect(mine(await report({ preset: 'custom', from: '2026-01-11', to: '2026-01-31', search: w.customer.name }))).toHaveLength(0);
    expect(mine(await report({ preset: 'all', search: w.customer.name })).map((row: any) => row.id)).toEqual(expect.arrayContaining([unsent.id, credit.id, shipped.id]));
    expect(mine(await report({ preset: 'month', search: w.customer.name })).map((row: any) => row.id)).not.toContain(unsent.id);
  });

  it('Excel file follows the filters: header with filters used, totals row, typed dates and money', async () => {
    const ExcelJS = require('exceljs');
    const filters = { preset: 'all', search: w.customer.name, ownerId: w.ownerId };
    const view = await report(filters);
    const file = (await admin.gql(`mutation($f: OwnerReportFilters) { exportOwnerReport(kind: "credit-orders", filters: $f) }`, { f: filters })).exportOwnerReport;
    expect(file.filename).toMatch(/^marble-park-credit-orders-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(file.rows).toBe(3);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(file.contentBase64, 'base64'));
    const sheet = book.getWorksheet('Credit orders');
    const values = (n: number) => (sheet.getRow(n).values as any[]).slice(1);
    expect(values(1)[0]).toBe('Marble Park · Credit orders');
    const header = Array.from({ length: sheet.rowCount }, (_, i) => i + 1).find((n) => values(n)[0] === 'Order no')!;
    expect(header).toBeGreaterThan(2);
    const labels = values(header);
    const col = (label: string) => labels.indexOf(label);
    const above = Array.from({ length: header - 1 }, (_, i) => values(i + 1));
    expect(above.find((r) => r[0] === 'Customer search')?.[1]).toBe(w.customer.name);
    expect(above.find((r) => r[0] === 'Order date')?.[1]).toBe('All dates');
    expect(above.find((r) => r[0] === 'Status')?.[1]).toBe('All except cancelled');
    const totals = values(header - 1);
    expect(totals[0]).toBe('Total · 3 orders');

    const data = Array.from({ length: sheet.rowCount - header }, (_, i) => values(header + 1 + i));
    expect(data).toHaveLength(3);
    expect(data.map((r) => r[col('Order no')]).sort()).toEqual(view.table.rows.map((r: any) => r.number).sort());
    const row = data.find((r) => r[col('Order no')] === credit.orderNumber)!;
    const viewRow = view.table.rows.find((r: any) => r.id === credit.id);
    expect(row[col('Order date')]).toBeInstanceOf(Date);
    expect(row[col('Due date')]).toBeInstanceOf(Date);
    expect((row[col('Due date')] as Date).toISOString().slice(0, 10)).toBe(viewRow.due);
    expect(typeof row[col('Order value')]).toBe('number');
    expect(paise(row[col('Outstanding')])).toBe(paise(viewRow.outstanding));
    expect(row[col('Days overdue')]).toBe(5);
    expect(sheet.getColumn(col('Outstanding') + 1).numFmt).toContain('₹');
    expect(paise(totals[col('Outstanding')])).toBe(view.table.rows.reduce((s: number, r: any) => s + paise(r.outstanding), 0));
    expect(paise(totals[col('Order value')])).toBe(view.table.rows.reduce((s: number, r: any) => s + paise(r.value), 0));

    const overdueOnly = (await admin.gql(`mutation($f: OwnerReportFilters) { exportOwnerReport(kind: "credit-orders", filters: $f) }`, { f: { ...filters, due: 'overdue' } })).exportOwnerReport;
    expect(overdueOnly.rows).toBe(1);
  });

  it('says so on screen and in the Excel header when the order cap is hit', async () => {
    const service = h.app.get(OwnerReportsService);
    const filters = { preset: 'all', search: w.customer.name };
    try {
      service.creditOrderCap = 2;
      const r = await report(filters);
      expect(r.table.rows).toHaveLength(2);
      expect(r.notices.map((x: any) => x.text).join(' ')).toMatch(/Showing the first 2 orders.*Narrow the dates/);
      const file = (await admin.gql(`mutation($f: OwnerReportFilters) { exportOwnerReport(kind: "credit-orders", filters: $f) }`, { f: filters })).exportOwnerReport;
      expect(file.rows).toBe(2);
      const ExcelJS = require('exceljs');
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(file.contentBase64, 'base64'));
      const sheet = book.getWorksheet('Credit orders');
      const note = Array.from({ length: 12 }, (_, i) => (sheet.getRow(i + 1).values as any[]).slice(1)).find((r) => r[0] === 'Note');
      expect(note?.[1]).toMatch(/Showing the first 2 orders/);
      // The cap counts orders before the customer search: at exactly the number of credit orders on file, no notice.
      service.creditOrderCap = await h.prisma.salesOrder.count({ where: { paymentMode: 'credit', status: { not: 'cancelled' } } });
      expect((await report(filters)).notices.map((x: any) => x.text).join(' ')).not.toMatch(/Showing the first/);
    } finally {
      service.creditOrderCap = 10000;
    }
  });

  it('is refused to a role without finance or executive reports (sales has reports.sales only)', async () => {
    const sales = await h.as('sales');
    const opts = (await sales.gql(`query { ownerReportOptions }`)).ownerReportOptions;
    expect(opts.allowed).not.toContain('credit-orders');
    const res = await sales.gqlRaw(`query { ownerReport(kind: "credit-orders") }`);
    expect(res.errors?.[0]?.message).toMatch(/access/i);
    const file = await sales.gqlRaw(`mutation { exportOwnerReport(kind: "credit-orders") }`);
    expect(file.errors?.[0]?.message).toMatch(/access/i);
  });
});
