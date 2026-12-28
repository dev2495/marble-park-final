// Make a quotation: hall tiles by area, a granite platform by its sizes, adhesive by the bag, a price the owner must approve.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { record } = require('../rec.cjs');
const { WEB } = require('../app.cjs');

const CUSTOMER = 'Shanti Bungalow';

record('quote', async ({ as, beat, type, look }) => {
  let p = await as('sales');
  const search = '[aria-label="Add item by code or name"]';
  const found = (name) => p.getByRole('option', { name });
  const button = (name) => p.getByRole('button', { name });
  const room = (name) => ({ kind: 'type', value: name, do: async (spot) => { await spot.fill(name); await button('Add area').click(); } });

  await p.go('/dashboard/quotes');
  await beat(p, 'new', p.getByRole('main').getByRole('link', { name: 'Tile quote' }), null, { wait: 900 });
  await beat(p, 'customer', button(/^Customer \(/));
  await beat(p, 'name', '[placeholder="Customer name"]', type(CUSTOMER));
  await beat(p, 'mobile', '[placeholder="10-digit mobile"]', type('9825000001'));
  await beat(p, 'use', button('Add and use'), null, { wait: 900 });

  await beat(p, 'room', '[aria-label="New area name"]', room('Hall'));
  await beat(p, 'find', search, type('statuario'), { wait: 900 });
  await beat(p, 'choose', found(/Statuario/), null, { wait: 500 });
  await beat(p, 'area', p.getByLabel(/^Area in .* for .*Statuario/), type(250));
  await beat(p, 'rate', p.getByLabel(/^(NRP|Price).*Statuario/), type(115));

  await beat(p, 'room2', '[aria-label="New area name"]', room('Kitchen'));
  await beat(p, 'stone', search, { ...type('black galaxy'), do: async (spot) => { await spot.fill('black galaxy'); await p.waitForTimeout(900); } });
  await beat(p, 'stone_choose', found(/Black Galaxy/), null, { wait: 500 });
  await beat(p, 'sizes', button('Enter sizes'), null, { wait: 400 });
  await beat(p, 'length', '[aria-label^="Size 1 length"]', type(`10'6"`));
  await beat(p, 'width', '[aria-label^="Size 1 width"]', { ...type(`2'1"`), do: async (spot) => { await spot.fill(`2'1"`); await p.getByLabel('Size 1 is for').fill('Platform'); } });
  await beat(p, 'sqft', p.locator('fieldset', { hasText: 'Sizes to cut' }), look);
  await p.getByRole('button', { name: /More options for Black Galaxy/ }).click();

  await beat(p, 'bags', search, { ...type('adhesive'), do: async (spot) => { await spot.fill('adhesive'); await p.waitForTimeout(900); await found(/adhesive/i).first().click(); } });
  await beat(p, 'qty', p.getByLabel(/^Quantity for Tile adhesive/), type(8));
  await beat(p, 'freight', button('Freight'), null, { wait: 300 });
  await beat(p, 'freight_amount', p.getByLabel(/freight/i).and(p.locator('input')), type(1200));
  await beat(p, 'low', p.getByLabel(/^(NRP|Price).*Black Galaxy/), type(240), { wait: 400 });
  await beat(p, 'warning', p.getByText('Below floor price', { exact: true }).locator('xpath=ancestor::*[self::section or self::div][1]'), look);
  await beat(p, 'confirm', button('Confirm quote'), null, { wait: 2500 });
  await beat(p, 'waiting', p.getByText('Waiting for owner price approval'), look);
  const quote = new URL(p.url()).pathname;

  p = await as('owner');
  await p.go('/dashboard/approvals');
  await beat(p, 'approve', p.locator('li', { hasText: CUSTOMER }).getByRole('button', { name: 'Approve price' }), null, { wait: 600 });
  await beat(p, 'approve_ok', p.getByRole('dialog').getByRole('button', { name: 'Approve price' }).or(p.getByRole('alertdialog').getByRole('button', { name: 'Approve price' })), null, { wait: 1500 });

  p = await as('sales');
  await p.go(quote);
  await beat(p, 'pdf', button('PDF'), null, { wait: 500 });
  await beat(p, 'pdf_get', p.getByRole('dialog').getByRole('link', { name: /Quotation PDF/ }), { do: async () => {} });

  // The PDF itself, as a picture: a browser that records cannot show one.
  const answer = await p.context().request.get(`${WEB}/api/pdf/quote/${quote.split('/').pop()}`);
  if (!answer.ok()) throw new Error(`The PDF answered ${answer.status()}: ${(await answer.text()).slice(0, 200)}`);
  const pdf = path.join(__dirname, '../out/quote.pdf');
  fs.writeFileSync(pdf, await answer.body());
  execFileSync('pdftoppm', ['-r', '165', '-png', pdf, pdf.replace('.pdf', '-page')]);
  const sheets = fs.readdirSync(path.dirname(pdf)).filter((f) => /^quote-page.*png$/.test(f)).sort();
  console.log('PDF pages', sheets.length);
  const paper = await p.context().newPage();
  paper.phone = false;
  await paper.goto(`${WEB}${quote}`);
  for (const [n, say] of [[0, 'paper'], [1, 'paper_total']]) {
    const picture = fs.readFileSync(path.join(path.dirname(pdf), sheets[n])).toString('base64');
    await paper.setContent(`<body style="margin:0;height:900px;overflow:hidden;background:#e7e5e2"><img style="display:block;width:980px;margin:${n ? 60 : 0}px auto 0;box-shadow:0 10px 30px #0004" src="data:image/png;base64,${picture}">`);
    await beat(paper, say, null);
  }
  await paper.close();

  await p.keyboard.press('Escape');
  await beat(p, 'share', button('Share'), null, { wait: 700 });
  await beat(p, 'sent', button(/mark.*sent/i), null, { wait: 1200 });
  await beat(p, 'done', p.getByText(/^Sent \d/), look);
});
