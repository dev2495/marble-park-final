// Buying: 20 boxes short for one order, 12 asked from one supplier and 8 from another.
const { record } = require('../rec.cjs');
const { customer, order } = require('../helper.cjs');

record('buy', async ({ as, beat, type, look, button, paper }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  await order(shanti, { calacatta: 24 });
  const p = await as('inventory');
  await p.go('/dashboard/procurement');
  await beat(p, 'to_order', button(p, /^To order/), null, { wait: 900 });

  await beat(p, 'tick', p.getByLabel(/^Select CALA/), null, { wait: 700 });
  await beat(p, 'twelve', p.getByLabel(/^Quantity to order now/), type(24));
  await beat(p, 'supplier', button(p, /^Supplier for selected lines/), null, { wait: 600 });
  await beat(p, 'supplier_pick', p.locator('button', { hasText: 'Morbi Tile House' }), null, { wait: 500 });
  await beat(p, 'rate', p.getByLabel(/^Supplier rate for/), type(1650));
  await beat(p, 'create', button(p, /^Create PO/), null, { wait: 1800 });

  // The other 8 boxes, from a second supplier.
  await button(p, /^To order/).click();
  await p.waitForTimeout(900);
  await beat(p, 'rest', p.getByLabel(/^Select CALA/), null, { wait: 700 });
  await button(p, /^Supplier for selected lines/).click();
  await p.waitForTimeout(500);
  await beat(p, 'second', p.locator('button', { hasText: 'Vapi Tile Depot' }), null, { wait: 500 });
  await p.getByLabel(/^Supplier rate for/).fill('1700');
  await beat(p, 'create2', button(p, /^Create PO/), null, { wait: 1800 });
  await beat(p, 'open_po', p.getByRole('main').getByRole('link', { name: 'PO/2026/0002', exact: true }), null, { wait: 1200 });
  await beat(p, 'supplier_pdf', p.getByRole('link', { name: 'PDF for supplier' }), { do: async () => {} });
  await paper(p, await p.getByRole('link', { name: 'PDF for supplier' }).getAttribute('href'), [[0, 'po_paper']]);
  await p.go('/dashboard/procurement?view=orders');
  await beat(p, 'both', p.getByText('PO/2026/0001', { exact: true }).first(), look);
});
