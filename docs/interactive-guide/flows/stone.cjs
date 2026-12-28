// Granite: three slabs measured in, a platform cut and sold by the square foot, wastage recorded.
const { record } = require('../rec.cjs');
const { customer, load, gql, key, orderLines } = require('../helper.cjs');

record('stone', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const p = await as('inventory');
  await p.go('/dashboard/procurement');
  await beat(p, 'receive', button(p, 'Receive without PO'), null, { wait: 900 });

  await beat(p, 'supplier', dialog(p).getByLabel('Supplier', { exact: true }).or(dialog(p).getByPlaceholder(/supplier/i)), { ...type('Udaipur Stone Yard'), do: async (spot) => { await spot.fill('Udaipur Stone Yard'); await p.waitForTimeout(900); } });
  await beat(p, 'why', dialog(p).getByLabel('PO not raised in time'), null);
  await beat(p, 'granite', dialog(p).getByLabel(/^Search products/).or(dialog(p).getByPlaceholder(/^Search/)), { ...type('black galaxy'), do: async (spot) => { await spot.fill('black galaxy'); await p.waitForTimeout(1200); } });
  await beat(p, 'granite_pick', dialog(p).locator('button', { hasText: 'BLACK-GALAXY' }), null, { wait: 700 });
  for (const [n, long, wide] of [[1, '9.5', '5.5'], [2, '9.5', '5.25'], [3, '9', '5.5']]) {
    if (n > 1) await dialog(p).getByRole('button', { name: 'Add slab' }).click();
    const both = { ...type(`${long} x ${wide}`), do: async (spot) => { await spot.fill(long); await dialog(p).getByLabel(`Slab ${n} width in feet`).fill(wide); } };
    await beat(p, `slab${n}`, dialog(p).getByLabel(`Slab ${n} length in feet`), both);
  }
  await beat(p, 'slab_rate', dialog(p).getByLabel(/^Supplier rate/), type(170));
  await beat(p, 'block', dialog(p).getByLabel(/^Block or lot/), type('BG-41'));
  await beat(p, 'post', dialog(p).getByRole('button', { name: 'Post goods received' }), null, { wait: 2500 });
  await beat(p, 'slabs_in', p.getByText(/^GRN\/2026\/0001 posted/), look);

  // The counter price is in sq ft: sales quotes a platform by its sizes, the office makes the order.
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const s = await as('sales');
  await s.go('/dashboard/quotes/new');
  await button(s, /^Customer \(/).click();
  await s.waitForTimeout(500);
  await dialog(s).locator('button', { hasText: 'Shanti Bungalow' }).click();
  await s.waitForTimeout(700);
  const search = s.getByLabel(/^Add item by code or name/);
  await beat(s, 'sell_find', search, { ...type('black galaxy'), do: async (spot) => { await spot.fill('black galaxy'); await s.waitForTimeout(900); } });
  await beat(s, 'sell_pick', s.getByRole('option', { name: /Black Galaxy/ }), null, { wait: 600 });
  await beat(s, 'sell_sizes', button(s, 'Enter sizes'), null, { wait: 400 });
  await beat(s, 'sell_size', s.locator('[aria-label^="Size 1 length"]'), { ...type(`8'6" x 2'1"`), do: async (spot) => { await spot.fill(`8'6"`); await s.locator('[aria-label^="Size 1 width"]').fill(`2'1"`); await s.getByLabel('Size 1 is for').fill('Platform'); } }, { wait: 500 });
  await beat(s, 'sell_area', s.locator('fieldset', { hasText: 'Sizes to cut' }), look);
  await beat(s, 'sell_confirm', button(s, 'Confirm quote'), null, { wait: 2500 });
  const quoteId = new URL(s.url()).pathname.split('/').pop();
  const made = await gql('office', 'mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }', { input: { quoteId, paymentMode: 'cash', idempotencyKey: key() } });
  const sold = (await orderLines(made.id || made.order.id))[0];
  await load([{ salesOrderId: made.id || made.order.id, lines: [{ salesOrderLineId: sold.id, quantity: 1771 }] }]);
  await p.go('/dashboard/inventory/stock-count');
  await p.getByLabel('Search the batches').fill('GRN/2026/0001');
  await p.waitForTimeout(1200);
  await beat(p, 'count', p.getByRole('button', { name: 'Count this batch' }), null, { wait: 900 });
  await p.getByText('Type total sq ft').click();
  await beat(p, 'count_type', p.getByLabel(/^Total sq ft/), type(130), { wait: 700 });
  await beat(p, 'count_why', p.locator('label', { hasText: 'Cutting wastage' }).or(p.locator('button', { hasText: 'Cutting wastage' })), look);
  await beat(p, 'count_send', button(p, /^Send .* for approval/), null, { wait: 1800 });
  const o = await as('owner');
  await o.go('/dashboard/inventory/stock-count');
  await beat(o, 'count_owner', button(o, /^Sent counts/), null, { wait: 900 });
  await beat(o, 'count_ok', button(o, /^Approve and change/), null, { wait: 1500 });
  await beat(o, 'count_done', o.getByText(/^Stock was changed/), look);
});
