// Display pieces: a tile taken from stock to the showroom wall, and a free sample from a supplier.
const { record } = require('../rec.cjs');

record('display', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const p = await as('inventory');
  await p.go('/dashboard/inventory/display-assets');
  await beat(p, 'from_stock', button(p, 'From inventory'), null, { wait: 700 });

  await beat(p, 'item', p.getByLabel(/^Product or tile/).or(p.getByPlaceholder(/^Product or tile/)), { ...type('statuario'), do: async (spot) => { await spot.fill('statuario'); await p.waitForTimeout(1200); } });
  await beat(p, 'item_pick', button(p, /^Statuario Gold/), null, { wait: 900 });
  await beat(p, 'code', p.getByLabel(/^Unique display code/), type('WALL-01'));
  await beat(p, 'place', p.getByLabel(/^Where the piece stands/), pick('SHOW · Showroom store'));
  await beat(p, 'zone', p.getByLabel(/^Zone/), type('Tile wall'));
  await beat(p, 'lot', button(p, /^OS\/2026\/0001-001/), null, { wait: 500 });
  await beat(p, 'taken', p.getByLabel(/^Taken from/), null, { wait: 300 });
  await beat(p, 'make', button(p, /^Create asset/), null, { wait: 2000 });
  await beat(p, 'made', p.getByRole('link', { name: 'Print label' }), null, { wait: 2500 });
  await beat(p, 'add', button(p, /^Add 1 matching/), null, { wait: 500 });
  await beat(p, 'size', p.locator('label', { hasText: '4 × 2 inch' }), null, { wait: 400 });

  const opened = p.context().waitForEvent('page');
  await beat(p, 'prepare', button(p, /^Prepare/), null, { wait: 1500 });
  const sheet = await opened;
  sheet.phone = false;
  await sheet.waitForTimeout(2500);
  await beat(sheet, 'label_sheet', null);
  await sheet.close();
  // The other kind: a free sample that never was stock.
  await p.go('/dashboard/inventory/display-assets');
  await beat(p, 'free', button(p, 'Vendor sample'), null, { wait: 700 });
  await beat(p, 'free_item', p.getByLabel(/^Product or tile/), { ...type('calacatta'), do: async (spot) => { await spot.fill('calacatta'); await p.waitForTimeout(1200); await p.locator('button', { hasText: 'Calacatta White' }).first().click(); } }, { wait: 600 });
  await beat(p, 'free_code', p.getByLabel(/^Unique display code/), { ...type('WALL-02'), do: async (spot) => { await spot.fill('WALL-02'); await p.getByLabel(/^Where the piece stands/).selectOption({ label: 'SHOW · Showroom store' }); await p.getByLabel(/^Zone/).fill('Tile wall'); } });
  await beat(p, 'free_make', button(p, /^Create asset/), null, { wait: 2000 });
  await beat(p, 'both', p.locator('button', { hasText: 'WALL-01' }), null, { wait: 900 });

});
