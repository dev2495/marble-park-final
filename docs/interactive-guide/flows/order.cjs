// Quote to order: part of a quote ordered now, a second part on the company's bill, an order without a quote, and a credit order.
const { record } = require('../rec.cjs');
const { customer, quote } = require('../helper.cjs');

record('order', async ({ as, beat, type, pick, look, button, dialog }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const made = await quote(shanti, { statuario: 10 });
  const p = await as('office');
  const quantity = () => dialog(p).getByLabel(/^Order quantity for Statuario/);
  const inDialog = (name) => dialog(p).getByRole('button', { name });

  await p.go('/dashboard/quotes');
  await beat(p, 'open', p.getByRole('main').getByRole('link', { name: made.quoteNumber }), null, { wait: 900 });
  await beat(p, 'convert', button(p, 'Convert to order'), null, { wait: 600 });
  await beat(p, 'four', quantity(), type(4), { wait: 500 });
  await beat(p, 'advance', dialog(p).getByLabel(/^Advance received now/), type(5000), { wait: 400 });
  await beat(p, 'paid_by', inDialog('Cash'), null, { wait: 400 });
  await beat(p, 'create', inDialog('Create sales order'), null, { wait: 1800 });
  await beat(p, 'order_page', p.getByRole('main').getByRole('heading').first(), look);

  await p.go(`/dashboard/quotes/${made.id}`);
  await beat(p, 'left', button(p, 'Order remaining'), null, { wait: 600 });
  await beat(p, 'three', quantity(), type(3), { wait: 500 });
  await beat(p, 'bill_change', inDialog('Change'), null, { wait: 400 });
  await inDialog('Bill in another name').click();
  await beat(p, 'bill_add', inDialog('Add a billing name'), null, { wait: 500 });
  await beat(p, 'bill_name', dialog(p).getByRole('textbox', { name: /^Billing name/ }), { ...type('Shanti Developers'), do: async (spot) => { await spot.fill('Shanti Developers'); await dialog(p).getByRole('combobox', { name: 'State' }).selectOption({ label: 'Gujarat' }); await dialog(p).getByRole('textbox', { name: 'City' }).fill('Vapi'); } });
  await beat(p, 'bill_save', inDialog('Save and use'), null, { wait: 900 });
  await beat(p, 'create2', inDialog('Create sales order'), null, { wait: 1800 });
  await beat(p, 'order2', p.getByRole('main').getByRole('heading').first(), look);

  await p.go('/dashboard/orders');
  await beat(p, 'direct', p.getByRole('main').getByRole('link', { name: 'Direct order' }), null, { wait: 900 });
  await beat(p, 'who', button(p, 'Find by phone or name, or add new'), null, { wait: 600 });
  await beat(p, 'who_find', dialog(p).getByLabel('Search customers'), { ...type('shanti'), do: async (spot) => { await spot.fill('shanti'); await p.waitForTimeout(900); } });
  await beat(p, 'who_pick', inDialog(/^Shanti Bungalow/), null, { wait: 600 });
  await beat(p, 'person', p.getByLabel(/^SALES PERSON/i), { ...pick('Rajesh · sales') });
  await beat(p, 'item', p.getByPlaceholder(/^Add a product/).or(p.getByLabel(/^Add a product/)), { ...type('table top basin'), do: async (spot) => { await spot.fill('table top basin'); await p.waitForTimeout(1000); } });
  await beat(p, 'item_pick', button(p, /^Table top basin/), null, { wait: 700 });
  await beat(p, 'credit', button(p, 'CREDIT'), null, { wait: 400 });
  await beat(p, 'direct_create', button(p, /^Create order/), null, { wait: 1800 });
  await beat(p, 'direct_done', p.getByRole('link', { name: 'Open order' }), null, { wait: 900 });
  await beat(p, 'credit_page', p.getByRole('main').getByRole('heading').first(), look);
});
