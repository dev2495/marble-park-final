// Change or cancel an order: more boxes on a line, held stock moved to another order, a cancelled order that keeps its advance.
const { record } = require('../rec.cjs');
const { customer, order } = require('../helper.cjs');

record('amend', async ({ as, beat, type, pick, look, button, dialog }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const other = await customer('Ganga Residency', '9825000002');
  const first = await order(other, { calacatta: 4 });
  const made = await order(shanti, { statuario: 10, calacatta: 3 });
  const p = await as('manager');
  await p.go('/dashboard/orders');
  await beat(p, 'open', p.getByRole('main').getByRole('link', { name: made.orderNumber }), null, { wait: 1200 });
  await beat(p, 'change', button(p, /^Change STAT/), null, { wait: 600 });
  await beat(p, 'more', p.getByRole('menuitem', { name: 'Increase quantity' }), null, { wait: 600 });
  await beat(p, 'total', dialog(p).getByLabel(/^New total/), type(12));
  await beat(p, 'why', dialog(p).getByLabel('Customer needs more'), null);
  await beat(p, 'increase', dialog(p).getByRole('button', { name: 'Increase line' }), null, { wait: 1500 });
  await beat(p, 'twelve', p.getByText('12 Box').first(), look);
  await p.go('/dashboard/orders');
  await beat(p, 'holder', p.getByRole('main').getByRole('link', { name: first.orderNumber }), null, { wait: 1200 });
  await beat(p, 'holder_change', button(p, /^Change CALA/), null, { wait: 500 });
  await beat(p, 'move', p.getByRole('menuitem', { name: 'Move stock to another order' }), null, { wait: 900 });
  await beat(p, 'move_to', dialog(p).locator('button', { hasText: 'Shanti Bungalow' }), null, { wait: 400 });
  await beat(p, 'move_qty', dialog(p).getByLabel(/^Quantity/), type(3));
  await beat(p, 'move_why', dialog(p).getByLabel('Other order is urgent'), null);
  await beat(p, 'move_go', dialog(p).getByRole('button', { name: 'Move stock' }), null, { wait: 1500 });
  await beat(p, 'moved', p.getByRole('main').getByText(/3 Box/).first(), look);
  await p.go(`/dashboard/orders/${made.id}`);
  await beat(p, 'got', p.getByRole('main').getByText(/^3 Box/).first(), look);
  // A third order is called off. Its advance stays with the customer.
  const third = await order(shanti, { travertine: 6 }, { advanceAmount: 3000, advancePaymentMode: 'upi', advanceReference: 'UPI 7001' });
  await p.go(`/dashboard/orders/${third.id}`);
  await beat(p, 'cancel', button(p, 'CANCEL ORDER'), null, { wait: 500 });
  await beat(p, 'cancel_why', dialog(p).getByLabel('Customer changed their mind'), null, { wait: 500 });
  await beat(p, 'cancel_go', dialog(p).getByRole('button', { name: 'Cancel order' }), null, { wait: 1800 });
  await beat(p, 'cancelled', p.getByRole('main').getByText(/^cancelled$/i).first(), look);
  await p.go(`/dashboard/customers/${shanti.id}`);
  await beat(p, 'advance_kept', p.getByText('Advance with us').first().locator('xpath=..'), look);

});
