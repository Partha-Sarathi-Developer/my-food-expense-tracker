// Customisable meal prices (Playwright + Microsoft Edge). Needs the site at http://localhost:8765/ and `npm i playwright-core`.
// Run: node tests/e2e-prices.cjs
const { chromium } = require('playwright-core');
const URL = 'http://localhost:8765/';
let pass = 0, fail = 0;
const ck = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };
const MEALS = { '2026-12': { '2026-12-01': { afternoon: true, evening: true }, '2026-12-02': { afternoon: true, evening: false } } };
(async () => {
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 375, height: 812 } });
  await ctx.addInitScript(m => { if (!localStorage.getItem('__seeded')) { localStorage.setItem('weekday_food_expense_tracker_v4', JSON.stringify(m)); localStorage.setItem('__seeded', '1'); } }, MEALS);
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  const txt = sel => p.locator(sel).first().innerText();
  await p.goto(URL + '#food'); await p.waitForSelector('.menu-bar');
  await p.evaluate(() => { monthSelect.value = '2026-12'; render(); });

  ck('defaults are 70 and 80', (await p.inputValue('#priceA')) === '70' && (await p.inputValue('#priceE')) === '80');
  ck('default total 70+80+70 = 220', (await txt('#grandTotal')) === '₹220');
  await p.fill('#priceA', '90'); await p.fill('#priceE', '110'); await p.click('#priceForm button[type=submit]');
  ck('new prices: totals recompute (90+110+90 = 290)', (await txt('#grandTotal')) === '₹290', await txt('#grandTotal'));
  ck('afternoon and evening tiles update', (await txt('#afternoonTotal')) === '₹180' && (await txt('#eveningTotal')) === '₹110');
  ck('tick labels show the new price', (await txt('#rows .food-toggle span')) === '₹90');
  ck('week view uses the new price', /₹90/.test(await p.locator('#weekView').textContent()));
  ck('history tile uses the new price', /₹290/.test(await txt('#historyList')));
  ck('confirmation shown', /saved/i.test(await txt('#priceMsg')));
  await p.reload(); await p.waitForSelector('.menu-bar');
  ck('prices persist after reload', (await p.inputValue('#priceA')) === '90' && (await p.inputValue('#priceE')) === '110');
  await p.evaluate(() => { monthSelect.value = '2026-12'; render(); });
  await p.fill('#priceA', '-5'); await p.click('#priceForm button[type=submit]');
  ck('negative rejected, nothing changed', /whole amounts/i.test(await txt('#priceMsg')) && (await txt('#grandTotal')) === '₹290');
  await p.fill('#priceA', '12.5'); await p.click('#priceForm button[type=submit]');
  ck('decimal rejected', /whole amounts/i.test(await txt('#priceMsg')) && (await txt('#grandTotal')) === '₹290');
  await p.fill('#priceA', ''); await p.click('#priceForm button[type=submit]');
  ck('empty rejected', /whole amounts/i.test(await txt('#priceMsg')));
  await p.fill('#priceA', '0'); await p.fill('#priceE', '0'); await p.click('#priceForm button[type=submit]');
  ck('zero allowed (free meals)', (await txt('#grandTotal')) === '₹0');
  await p.click('#priceReset');
  ck('reset restores 70/80', (await p.inputValue('#priceA')) === '70' && (await txt('#grandTotal')) === '₹220');
  await p.fill('#priceA', '100'); await p.fill('#priceE', '120'); await p.click('#priceForm button[type=submit]');
  await p.click('a[href="#home"]'); await p.waitForTimeout(200);
  ck('Home dashboard uses the new price (100+120+100 = 320)', /320/.test(await txt('#dash, .dash, [data-screen="home"]')), '');
  await p.evaluate(() => localStorage.setItem('food_meal_prices_v1', '{bad'));
  await p.reload(); await p.waitForSelector('.menu-bar');
  ck('corrupt saved prices fall back to defaults', (await p.inputValue('#priceA')) === '70');
  ck('no JS errors', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
