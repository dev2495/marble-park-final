// Change a quote: the next letter, a quote without prices, an architect's bundle.
const { record } = require('../rec.cjs');
const { customer, quote, gql } = require('../helper.cjs');

record('change', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const made = await quote(shanti, { statuario: 10, granite: 22 });
  const p = await as('sales');
  await p.go(`/dashboard/quotes/${made.id}`);
  await button(p, 'Mark as sent').click();
  await p.waitForTimeout(1200);
  await beat(p, 'area', p.getByLabel(/^Area in .* for .*Statuario/), type(200), { wait: 1500 });
  await beat(p, 'letter', p.getByRole('main').getByRole('heading').first(), look);
  await beat(p, 'save_letter', button(p, /^Save as Shanti-0001a/), null, { wait: 1800 });
  await beat(p, 'saved', p.getByRole('main').getByText('Shanti-0001a').first(), look);
  await beat(p, 'plain', p.getByLabel(/^PDF type/), pick('Selection only'), { wait: 1500 });
  await beat(p, 'plain_save', button(p, 'Save changes'), null, { wait: 1800 });
  await beat(p, 'plain_pdf', button(p, 'PDF'), null, { wait: 600 });
  await beat(p, 'plain_open', dialog(p).getByRole('link', { name: /^Quotation PDF/ }), { do: async () => {} });
  await paper(p, `/api/pdf/quote/${new URL(p.url()).pathname.split('/').pop()}`, [[0, 'plain_paper']]);
  await p.keyboard.press('Escape');
  await beat(p, 'architect', button(p, 'Architect'), null, { wait: 500 });
  await beat(p, 'architect_pick', dialog(p).locator('button', { hasText: 'Asha Design Studio' }), null, { wait: 1500 });
  await beat(p, 'architect_save', button(p, 'Save changes'), null, { wait: 1800 });
  await button(p, 'PDF').click();
  await p.waitForTimeout(500);
  await beat(p, 'bundle', dialog(p).getByRole('link', { name: /^Architect bundle/ }), { do: async () => {} });

  await paper(p, await dialog(p).getByRole('link', { name: /^Architect bundle/ }).getAttribute('href'), [[0, 'bundle_paper']]);
  await p.keyboard.press('Escape');
  await beat(p, 'final', button(p, 'Share'), look);
});
