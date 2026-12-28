// Showroom visit to enquiry: the customer scans the poster, sales scans two items into a new lead by room.
const { record } = require('../rec.cjs');
const { display } = require('../helper.cjs');

record('visit', async ({ as, beat, type, pick, look, button, dialog }) => {
  const tile = await display('statuario', 'WALL-01', 'Tile wall');
  const second = await display('travertine', 'WALL-02', 'Tile wall');
  const phone = await as('sales', 'phone');
  await phone.context().clearCookies(); // the customer has no login
  await phone.go('/scan');
  await beat(phone, 'scan_page', phone.getByLabel('Your name').or(phone.getByPlaceholder('Your name')), type('Shanti Bungalow'));
  await beat(phone, 'mobile', phone.getByLabel(/^Mobile/).or(phone.getByPlaceholder(/^Mobile/)), type('9825000001'));
  await beat(phone, 'go_scan', phone.getByRole('button', { name: 'Continue to scanning' }), null, { wait: 1000 });
  await phone.getByRole('button', { name: 'Start scanning' }).waitFor();
  await beat(phone, 'camera', phone.getByRole('button', { name: 'Start scanning' }), look);
  await beat(phone, 'code', phone.getByLabel(/^No camera/).or(phone.getByPlaceholder(/^No camera/)), type(tile));
  await beat(phone, 'open_item', phone.getByRole('button', { name: 'Open', exact: true }), null, { wait: 1500 });

  await beat(phone, 'item_page', phone.getByRole('main').getByRole('heading').first(), look);
  await beat(phone, 'again', phone.getByRole('link', { name: 'Scan a product' }), null, { wait: 900 });
  await phone.getByPlaceholder(/^No camera/).or(phone.getByLabel(/^No camera/)).first().fill(second);
  await phone.getByRole('button', { name: 'Open', exact: true }).click();
  await phone.waitForTimeout(1500);

  const p = await as('sales');
  await p.go('/dashboard/walk-ins');

  await beat(p, 'walkin', p.getByText('Shanti Bungalow').first(), look);
  // The other way in: a visitor who gives the name to sales, with the items scanned into a lead.
  await p.go('/dashboard/leads/new');
  await beat(p, 'who', p.locator('button', { hasText: 'Search name or mobile' }), null, { wait: 700 });
  await beat(p, 'who_name', dialog(p).getByLabel('Name', { exact: true }).or(dialog(p).getByPlaceholder('Name', { exact: true })), { ...type('Ganga Residency'), do: async (spot) => { await spot.fill('Ganga Residency'); await dialog(p).getByLabel('Mobile', { exact: true }).or(dialog(p).getByPlaceholder('Mobile', { exact: true })).first().fill('9825000002'); } });
  await beat(p, 'who_use', dialog(p).getByRole('button', { name: 'Add and use' }), null, { wait: 900 });
  await beat(p, 'need', p.getByLabel(/^Project/), type('Hall tiles and bathroom floor tiles'));
  await beat(p, 'room', p.getByLabel(/^Add to room/), type('Hall'));
  await beat(p, 'scan', button(p, 'Scan showroom item'), null, { wait: 600 });
  const code = p.getByLabel(/^Scanned QR/).or(p.getByPlaceholder(/^Scanned QR/)).first();
  await beat(p, 'scan_code', code, type(tile));
  await beat(p, 'look_up', button(p, 'Look up'), null, { wait: 1500 });
  await beat(p, 'add_tile', button(p, 'Add selected to intent'), null, { wait: 900 });
  await p.getByLabel(/^Add to room/).fill('Bathroom');
  await code.fill(second);
  await button(p, 'Look up').click();
  await p.waitForTimeout(1500);
  await beat(p, 'bathroom', p.getByLabel(/^Add to room/), look);
  await beat(p, 'add_second', button(p, 'Add selected to intent'), null, { wait: 900 });
  await beat(p, 'area', p.getByLabel(/^Required SQFT/).or(p.getByLabel(/^Required/)).first(), type(250));
  await beat(p, 'area2', p.getByLabel(/^Required SQFT/).nth(1), type(90));
  await beat(p, 'create', button(p, /^Create lead/), null, { wait: 2000 });
  await p.go('/dashboard/intents');
  await beat(p, 'intent', p.getByRole('main').getByRole('link', { name: /Ganga Residency|Open/ }), null, { wait: 1200 });
  await beat(p, 'pieces', p.getByText('17 BOX').first(), look);
  // The office makes the quote from it.
  const o = await as('office');
  await o.go(new URL(p.url()).pathname);
  await beat(o, 'pick_up', button(o, 'Pick up'), null, { wait: 1500 });
  await beat(o, 'build', button(o, 'Build quote'), null, { wait: 2500 });
  await beat(o, 'quote_made', o.getByRole('main').getByText('Ganga-0001').first(), look);

});
