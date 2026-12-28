// Dispatch: two customers on one vehicle, a part load, a shade warning, slips closed, one delivery that failed.
const { record } = require('../rec.cjs');
const { customer, order, gql, run, key, item } = require('../helper.cjs');

record('send', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const ganga = await customer('Ganga Residency', '9825000002');
  await order(shanti, { statuario: 10, adhesive: 6 });
  await order(ganga, { travertine: 8 });
  const p = await as('dispatch');
  await p.go('/dashboard/dispatch');

  const more = (name) => p.getByLabel(new RegExp(`^Send now, ${name}`));
  await beat(p, 'whole', p.getByLabel(/^Send everything here for Ganga/), null, { wait: 700 });
  await beat(p, 'part', more('Statuario'), { ...type(6), do: async (spot) => { await spot.fill('6'); await spot.press('Tab'); } }, { wait: 800 });
  await beat(p, 'bags', p.getByLabel(/^Send Tile adhesive/), null, { wait: 500 });
  await beat(p, 'order_stops', button(p, 'Visit Shanti Bungalow earlier'), null, { wait: 500 });
  await beat(p, 'vehicle', button(p, /^GJ 15 XX 0101/), null, { wait: 500 });
  await beat(p, 'make', button(p, /^Make 2 slips/), null, { wait: 2500 });
  await beat(p, 'made', p.getByRole('link', { name: 'Print slips' }), { do: async () => {} });
  await paper(p, await p.getByRole('link', { name: 'Print slips' }).getAttribute('href'), [[0, 'slip_paper']]);
  await beat(p, 'signed', p.getByLabel(/^Tick CH\/2026\/0001/), null, { wait: 700 });
  await beat(p, 'delivered', button(p, 'Mark delivered'), null, { wait: 900 });
  await beat(p, 'money', dialog(p).getByLabel(/^Money collected/), look);
  await beat(p, 'slip_back', dialog(p).getByLabel(/^Signed slips are back/), null);
  await beat(p, 'delivered_yes', dialog(p).getByRole('button', { name: 'Mark delivered' }), null, { wait: 1800 });
  await beat(p, 'failed', button(p, 'Delivery failed'), null, { wait: 700 });
  await beat(p, 'failed_why', dialog(p).getByLabel('Site was closed'), null);
  await beat(p, 'failed_yes', dialog(p).getByRole('button', { name: 'Mark delivery failed' }), null, { wait: 1800 });
  await beat(p, 'again', button(p, 'Goods are back'), null, { wait: 900 });
  await beat(p, 'back_why', dialog(p).getByLabel('Goods came back to the godown'), null);
  await beat(p, 'back_yes', dialog(p).getByRole('button', { name: 'Take goods back' }), null, { wait: 1800 });
  await beat(p, 'ready', button(p, /Ready to send/), null, { wait: 1200 });
  await beat(p, 'rest', p.getByLabel(/^Send now, Statuario/), look);

  // Two shades of one tile for one customer.
  const place = (await gql('owner', '{ stockLocations }')).find((row) => row.code === 'MAIN');
  await gql('inventory', 'mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }', { input: { vendorName: 'Morbi Tile House', locationId: place.id, reason: 'Bought locally', idempotencyKey: key(), lines: JSON.stringify([{ productId: (await item('calacatta')).id, receivedQuantity: 12, enteredUnitCost: 1650, rateUom: 'BOX', shade: 'C7' }]) } });
  await order(shanti, { calacatta: 8 });
  await p.go('/dashboard/dispatch');
  await p.getByLabel(/^Send Calacatta/).first().click();
  await p.waitForTimeout(900);
  const choice = p.getByText(/^Two shades of one item/).locator('xpath=ancestor::*[.//button][1]');
  await beat(p, 'shade', choice, look, { top: 560 });
  await beat(p, 'shade_pick', button(p, 'Send both shades'), null, { wait: 700 });
  await beat(p, 'shade_why', p.locator('label, button', { hasText: 'Customer saw both and agreed' }), null, { wait: 600 });
  await beat(p, 'shade_vehicle', button(p, /GJ 15 XX 0101/), null, { wait: 600 });
  await beat(p, 'shade_ready', button(p, /^Make 1 slip/), look);
});
