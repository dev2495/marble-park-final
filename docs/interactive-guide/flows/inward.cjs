// Goods in and labels: 12 boxes arrive with 1 broken, the shade is written, labels are printed; one receipt has no purchase order.
const { record } = require('../rec.cjs');
const { customer, order, gql, run } = require('../helper.cjs');

record('inward', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  await order(shanti, { calacatta: 16 });
  const need = (await gql('inventory', '{ purchaseDemandPage }')).items[0];
  const po = await run('inventory', 'createPurchaseOrder', { vendorName: 'Morbi Tile House', demandIds: [need.id] });
  const p = await as('inventory');
  await p.go('/dashboard/procurement');
  await beat(p, 'orders', button(p, /^Purchase orders/), null, { wait: 900 });

  await beat(p, 'receive', button(p, 'Receive', true), null, { wait: 1200 });

  await beat(p, 'boxes', dialog(p).getByLabel(/^Boxes/), type(12));
  await beat(p, 'shade', dialog(p).getByLabel(/^Shade/), type('C7'));
  await beat(p, 'broken', dialog(p).getByLabel(/^Damaged pieces/), type(2), { wait: 500 });
  await beat(p, 'broken_why', dialog(p).getByLabel('Broken in transit'), null, { wait: 300 });
  await beat(p, 'rate', dialog(p).getByLabel(/^Rate/), type(1650));
  await beat(p, 'challan', dialog(p).getByLabel(/^Supplier challan/), type('MTH 118'));
  await beat(p, 'post', dialog(p).getByRole('button', { name: 'Post goods received' }), null, { wait: 2500 });
  await beat(p, 'posted', p.getByText(/^GRN\/2026\/0001 posted/), look);
  await beat(p, 'register', button(p, /^Goods received/), null, { wait: 900 });
  await p.go('/dashboard/inventory/labels');
  await beat(p, 'label_pick', button(p, /^Select Calacatta/), null, { wait: 500 });
  await beat(p, 'label_make', button(p, 'Create receipt label jobs'), null, { wait: 1500 });
  await beat(p, 'label_size', p.locator('label', { hasText: '4 × 2 inch' }), null, { wait: 400 });
  const opened = p.context().waitForEvent('page');
  await beat(p, 'label_prepare', button(p, /^Prepare/), null, { wait: 1500 });
  const sheet = await opened;
  sheet.phone = false;
  await sheet.waitForTimeout(2500);
  await beat(sheet, 'label_sheet', null);
  await sheet.close();
  // Goods that came without a purchase order.
  await p.go('/dashboard/procurement');
  await beat(p, 'no_po', button(p, 'Receive without PO'), null, { wait: 700 });
  await beat(p, 'no_po_from', dialog(p).getByLabel('Supplier', { exact: true }).or(dialog(p).getByPlaceholder(/supplier/i)), { ...type('City Bath Traders'), do: async (spot) => { await spot.fill('City Bath Traders'); await dialog(p).getByLabel('Bought locally').check(); } });
  await beat(p, 'no_po_item', dialog(p).getByLabel(/^Search products/).or(dialog(p).getByPlaceholder(/^Search/)), { ...type('basin mixer'), do: async (spot) => { await spot.fill('basin mixer'); await p.waitForTimeout(1200); await dialog(p).locator('button', { hasText: 'MIX-101' }).click(); } }, { wait: 700 });
  await beat(p, 'no_po_qty', dialog(p).getByLabel('Quantity', { exact: true }), { ...type(5), do: async (spot) => { await spot.fill('5'); await dialog(p).getByLabel(/^Inward supplier rate/).fill('2400'); } });
  await beat(p, 'no_po_post', dialog(p).getByRole('button', { name: 'Post goods received' }), null, { wait: 2200 });
  await beat(p, 'grn_list', button(p, /^Goods received/), null, { wait: 900 });
  await beat(p, 'grn_done', p.getByText('GRN/2026/0002').first(), look);

});
