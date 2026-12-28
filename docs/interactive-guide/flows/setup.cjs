// Setup and the owner's desk: a new tile, prices, users and rights, approvals and reports.
const { record } = require('../rec.cjs');

record('setup', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const p = await as('owner');
  await p.go('/dashboard/master-data/tiles');

  await beat(p, 'code', p.getByLabel(/^Permanent design code/), type('ONYX-HONEY'));
  await beat(p, 'name', p.getByLabel(/^Design name/), type('Onyx Honey'));
  await beat(p, 'brand', p.locator('button', { hasText: 'Select from Brand Master' }), null, { wait: 500 });
  await beat(p, 'brand_pick', p.getByText('Marble Park Select', { exact: true }).last(), null, { wait: 500 });
  await beat(p, 'photo', p.getByText(/^Design images/).locator('xpath=ancestor::*[.//input[@type="file"]][1]'), { do: async () => { await p.locator('input[type=file][accept*=image]').first().setInputFiles(require('path').join(__dirname, '../out/photos/manual/guide-onyx.jpg')); } }, { wait: 1500 });
  await beat(p, 'save_design', button(p, 'Save and clear design'), null, { wait: 1800 });
  await beat(p, 'first', button(p, 'Create first variant').or(p.locator('button', { hasText: 'Create first variant' })), null, { wait: 900 });
  await beat(p, 'size', p.locator('button', { hasText: 'Select size' }), null, { wait: 600 });
  await beat(p, 'size_pick', p.locator('button', { hasText: '600X1200' }).last(), null, { wait: 600 });
  await p.locator('button', { hasText: 'Select from Finish Master' }).click();
  await p.waitForTimeout(500);
  await beat(p, 'finish', p.getByRole('dialog').or(p.locator('[data-radix-popper-content-wrapper]')).last().locator('button', { hasText: 'Polished' }), null, { wait: 500 });
  await beat(p, 'mrp', p.getByLabel(/^MRP ₹/), type(180));
  await beat(p, 'nrp', p.getByLabel(/^Default NRP/), { ...type(150), do: async (spot) => { await spot.fill('150'); await p.getByLabel(/^Floor price/).fill('135'); } });
  await beat(p, 'save_variant', button(p, 'Save and clear variant'), null, { wait: 1800 });
  await beat(p, 'new_sku', p.getByText('ONYX-HONEY-600X1200-POLISHED').first(), look);
  await p.go('/dashboard/master-data/imports');
  await beat(p, 'excel', button(p, 'Latest Excel template'), look);
  await p.go('/dashboard/users');
  await beat(p, 'user', button(p, /Vikram/).first(), null, { wait: 700 });
  await beat(p, 'right', p.getByLabel('Search rights'), { ...type('MRP'), do: async (spot) => { await spot.fill('MRP'); await p.waitForTimeout(600); } });
  await beat(p, 'allow', p.locator('button', { hasText: /^Allow$/ }).last(), null, { wait: 500 });
  await beat(p, 'save_user', button(p, 'Save', true), null, { wait: 1200 });
  await p.go('/dashboard/settings');
  await beat(p, 'limit', p.getByLabel(/^APPROVAL DISCOUNT/i), look);
  await p.go('/dashboard/reports');

  await beat(p, 'reports', p.getByText('Stock at MRP', { exact: true }).first(), look);
});
