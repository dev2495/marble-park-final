// Counter sale: two items, part cash and part UPI, the receipt.
const { record } = require('../rec.cjs');

record('counter', async ({ as, beat, type, pick, look, button, paper }) => {
  const p = await as('office');
  const scan = p.getByPlaceholder(/^Scan a label/).or(p.getByLabel(/^Scan a label/)).first();
  const find = (words) => ({ ...type(words), do: async (spot) => { await spot.fill(words); await p.waitForTimeout(900); } });
  await p.go('/dashboard/counter');
  await beat(p, 'find', scan, find('adhesive'));
  await beat(p, 'choose', p.locator('li', { hasText: 'Tile adhesive' }), null, { wait: 500 });
  await beat(p, 'qty', p.getByLabel(/^Quantity of Tile adhesive/), type(2));
  await beat(p, 'second', scan, { ...find('mixer'), do: async (spot) => { await spot.fill('mixer'); await p.waitForTimeout(900); await p.locator('li', { hasText: 'Basin mixer' }).first().click(); } }, { wait: 500 });
  await beat(p, 'mobile', p.getByLabel(/^Customer mobile/), type('9825000001'), { wait: 1000 });
  await beat(p, 'name', p.getByLabel(/^Customer name/), type('Shanti Bungalow'));
  await beat(p, 'two', button(p, 'Paid in two ways'), null, { wait: 400 });
  await beat(p, 'amount', p.getByLabel(/^Amount/), type(3000), { wait: 300 });
  await beat(p, 'reference', p.getByLabel(/^UPI reference/), type('UPI 4401'));
  await beat(p, 'sell', button(p, /^Take .* hand over/), null, { wait: 2000 });
  await beat(p, 'sold', p.getByText(/taken, goods handed over/).locator('xpath=ancestor::*[2]'), look);
  const print = p.getByRole('link', { name: 'Print receipt and slip' });
  await beat(p, 'print', print, { do: async () => {} });
  await paper(p, await print.getAttribute('href'), [[0, 'receipt']]);
  await beat(p, 'today', p.getByText(/^1 sale,/).locator('xpath=ancestor::section[1]'), look);
  const phone = await as('office', 'phone');
  await phone.go('/dashboard/counter');
  await beat(phone, 'phone', button(phone, 'Scan with the camera'), look);
});
