// node peek.cjs <login> <desktop|phone> </address> ["js to run, p is the page"] : what can be pressed there, and a picture in out/peek.png
const { chromium } = require('playwright');
const { newPage, still } = require('./app.cjs');
const { listed } = require('./rec.cjs');
(async () => {
  const [login, size, address, code] = process.argv.slice(2);
  const browser = await chromium.launch();
  const p = await newPage(browser, login, size);
  await p.go(address);
  try { if (code) await new Function('p', `return (async () => { ${code} })()`)(p); } catch (error) { console.log('ERROR', error.message.split('\n')[0]); }
  await still(p);
  await p.screenshot({ path: `${__dirname}/out/peek.png` });
  console.log(p.url(), '\n' + await listed(p));
  await browser.close();
})();
