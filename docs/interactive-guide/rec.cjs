// The recorder. A flow is a list of beats: a real screen, the place to press on it, and what happens there.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { newPage, still, WEB } = require('./app.cjs');

const share = (box, view, pad) => box && [(box.x - pad) / view.width, (box.y - pad) / view.height, (box.width + pad * 2) / view.width, (box.height + pad * 2) / view.height].map((n) => +n.toFixed(4));

/** What can be pressed on the page, or in the window open over it, and its words: printed when a recording stops. */
const listed = (page) => page.evaluate(() => {
  const windows = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].filter((e) => e.getBoundingClientRect().width);
  const root = windows.at(-1) || document.querySelector('main') || document.body;
  const name = (e) => (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.placeholder || e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const value = (e) => (/^(INPUT|TEXTAREA)$/.test(e.tagName) && e.value ? `=${e.value}` : e.tagName === 'SELECT' ? `=${[...e.options].slice(0, 8).map((o) => (o.selected ? '*' : '') + o.text).join('|')}` : '');
  const all = [...root.querySelectorAll('button, a, input, select, textarea, summary, [role=option], [role=tab]')].filter((e) => e.getBoundingClientRect().width)
    .slice(0, 80).map((e) => `${e.tagName.toLowerCase()} "${name(e)}"${value(e).slice(0, 90)}${e.disabled ? ' off' : ''}`);
  return `${windows.length ? 'WINDOW ' : ''}${[...new Set(all)].join('  ')}\nTEXT ${root.innerText.replace(/\s*\n\s*/g, ' / ').slice(0, 1300)}`;
});
exports.listed = listed;

exports.record = async (name, run) => {
  const dir = path.join(__dirname, 'out', name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ args: ['--lang=en-GB'], env: { ...process.env, LANGUAGE: 'en_GB' } });
  const beats = [];
  const pages = {};
  let current;

  const as = async (login, size = 'desktop') => (current = pages[login + size] ||= await newPage(browser, login, size));

  /**
   * One screen of the guide. The picture is taken before the action.
   *   say    id of the words        place  what to press, or null for "look at this"
   *   act    what to do there (default: click); { do } may do more than the one marked thing
   *   top    how far from the top of the screen the place should sit
   */
  const beat = async (page, say, place, act, { wait = 0, pad = 6, top } = {}) => {
    current = page;
    const spot = place ? (typeof place === 'string' ? page.locator(place) : place).first() : null;
    if (spot) {
      await spot.waitFor({ timeout: 9000 });
      if (top !== undefined) await spot.evaluate((e, y) => scrollBy({ top: e.getBoundingClientRect().top - y, behavior: 'instant' }), top);
      await spot.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
    }
    const file = `${String(beats.length).padStart(2, '0')}-${say}.jpg`;
    const view = page.viewportSize();
    await page.mouse.move(view.width - 3, view.height - 3); // away from the side menu, which opens under the pointer
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(dir, file), type: 'jpeg', quality: 90 });
    beats.push({
      say, file, phone: page.phone, box: spot ? share(await spot.boundingBox(), view, pad) : null,
      kind: act?.kind || (spot ? 'press' : 'look'), value: act?.value ?? null, url: new URL(page.url()).pathname,
    });
    if (spot) await (act?.do ? act.do(spot, page) : spot.click());
    await still(page);
    if (wait) await page.waitForTimeout(wait);
  };
  const type = (value) => ({ kind: 'type', value: String(value), do: (spot) => spot.fill(String(value)) });
  const pick = (label) => ({ kind: 'pick', value: label, do: (spot) => spot.selectOption({ label }) });
  const look = { kind: 'look', do: async () => {} };

  /** A PDF as a picture, because a browser that records cannot show one. sheets: [[page number from 0, say, pixels to move it down (negative: up)]] */
  const paper = async (page, address, sheets, width = 980) => {
    const answer = await page.context().request.get(new URL(address, WEB).href);
    if (!answer.ok()) throw new Error(`The PDF answered ${answer.status()}: ${(await answer.text()).slice(0, 200)}`);
    const pdf = path.join(__dirname, 'out', `${name}.pdf`);
    fs.writeFileSync(pdf, await answer.body());
    for (const file of fs.readdirSync(path.dirname(pdf))) if (file.startsWith(`${name}-page`)) fs.unlinkSync(path.join(path.dirname(pdf), file));
    execFileSync('pdftoppm', ['-r', '165', '-png', pdf, pdf.replace('.pdf', '-page')]);
    const files = fs.readdirSync(path.dirname(pdf)).filter((file) => file.startsWith(`${name}-page`)).sort();
    console.log('PDF pages', files.length);
    const view = await page.context().newPage();
    view.phone = false;
    await view.goto(page.url());
    for (const [n, say, down = 0] of sheets) {
      const picture = fs.readFileSync(path.join(path.dirname(pdf), files[n])).toString('base64');
      await view.setContent(`<body style="margin:0;height:900px;overflow:hidden;background:#e7e5e2"><img style="display:block;width:${width}px;margin:${down}px auto 0;box-shadow:0 10px 30px #0004" src="data:image/png;base64,${picture}">`);
      await beat(view, say, null);
    }
    await view.close();
  };

  try {
    await run({ paper, as, beat, type, pick, look, button: (page, name, exact) => page.getByRole('button', { name, exact }).or(page.getByRole('tab', { name, exact })), dialog: (page) => page.getByRole('dialog').or(page.getByRole('alertdialog')).last() });
  } catch (error) {
    console.log('STOPPED after', beats.at(-1)?.say, ':', error.message.split('\n').slice(0, 3).join(' '));
    await current.screenshot({ path: path.join(__dirname, 'out', `stop-${name}.png`) });
    console.log(current.url(), '\n' + await listed(current));
    process.exitCode = 1;
  }
  fs.writeFileSync(path.join(dir, 'beats.json'), JSON.stringify(beats, null, 1));
  await browser.close();
  console.log(name, beats.length, 'screens');
};
