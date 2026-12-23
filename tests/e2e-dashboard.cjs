// Dashboard + navigation test (Playwright + Microsoft Edge): Home dashboard figures, History moved into Food,
// old #history link, working "Go to section" links, month switching, phone and desktop widths.
// Needs the site at http://localhost:8765/ and `npm i playwright-core`.  Run: node tests/e2e-dashboard.cjs
const { chromium } = require('playwright-core');
const { clickMenu } = require('./menu-helper.cjs');
const fs = require('fs');
const URL = 'http://localhost:8765/';
let pass = 0, fail = 0;
const ck = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };

// Seed: Nov 2026 and Dec 2026 with meals and bills so every figure can be worked out by hand.
//  Nov: meals 150 (Mon both) + rent/water 7,300 + electricity 1,200 + ACT 824.82 + other 500        = 9,974.82
//  Dec: meals 220 (1 Dec both, 2 Dec afternoon) + 7,300 + electricity 1,360 + 824.82 + other 100    = 9,804.82   (down 170.00)
const MEALS = { '2026-11': { '2026-11-02': { afternoon: true, evening: true } }, '2026-12': { '2026-12-01': { afternoon: true, evening: true }, '2026-12-02': { afternoon: true, evening: false } } };
const BILLS = { '2026-11': { electricity: { billAmount: 1200, prevReading: 100, currReading: 250 }, otherExpenses: [{ label: 'Gas', amount: 500 }] }, '2026-12': { electricity: { billAmount: 1360, prevReading: 250, currReading: 420 }, otherExpenses: [{ label: 'Tea', amount: 100 }] } };

(async () => {
  fs.mkdirSync('screenshots', { recursive: true });
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, acceptDownloads: true });
  await ctx.addInitScript(([m, bl]) => { if (!localStorage.getItem('__seeded')) { localStorage.setItem('weekday_food_expense_tracker_v4', JSON.stringify(m)); localStorage.setItem('weekday_food_expense_tracker_bills_v1', JSON.stringify(bl)); localStorage.setItem('__seeded', '1'); } }, [MEALS, BILLS]);
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  const vis = sel => p.locator(sel).first().isVisible();
  const txt = sel => p.locator(sel).first().innerText();
  const go = async id => { await clickMenu(p, id); await p.waitForTimeout(150); };

  await p.goto(URL); await p.waitForSelector('.menu-bar');
  await p.evaluate(() => { monthSelect.value = '2026-12'; render(); });

  console.log('== menu: History moved into Food');
  const labels = await p.locator('li:not([hidden]) > .menu-link').allTextContents();
  ck('7 menu items, no History item', labels.length === 7 && !labels.some(l => /history/i.test(l)), labels.map(l => l.trim().split('\n').pop()).join(', '));

  console.log('== Food screen now holds the week view, monthly table and Month History');
  await go('food');
  ck('Food shows week view, monthly table and Month History', await vis('#weekView') && await vis('.tracker') && await vis('#historySection'));
  ck('Month History has a tile for each month', (await p.locator('#historyList .history-card').count()) >= 2);
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 8000 }).catch(() => null), p.click('#downloadExcel')]);
  ck('Download button on Food still downloads the month file', !!dl && /food-expenses-2026-12\.xls/.test(dl.suggestedFilename()), dl && dl.suggestedFilename());
  await p.locator('#historyList .history-card', { hasText: /Novembers*2026/ }).click();
  ck('tapping a history tile switches the month', (await p.locator('#month').inputValue()) === '2026-11');
  await p.evaluate(() => { monthSelect.value = '2026-12'; render(); });

  console.log('== old #history link still works');
  await p.goto(URL + '#history'); await p.waitForSelector('.menu-bar');
  ck('#history opens Food with Month History in view', await vis('#historySection') && await vis('#weekView'));
  ck('Food is highlighted in the menu', (await p.locator('.menu-link[aria-current="page"]').textContent()).includes('Food'));
  const hb = await p.locator('#historySection').boundingBox();
  ck('Month History is scrolled into view', hb && hb.y < 812, hb && 'y=' + Math.round(hb.y));
  await p.evaluate(() => { monthSelect.value = '2026-12'; render(); });

  console.log('== Home dashboard figures (December)');
  await go('home');
  ck('dashboard visible, big banner visible', await vis('#dashboard') && await vis('.app > h1'));
  ck('heading names the month', /December 2026 at a glance/.test(await txt('.dash-head h3')));
  ck('total this month = 9,804.82', (await txt('.dash-kpi.main .dash-kpi-value')).includes('9,804.82'), await txt('.dash-kpi.main .dash-kpi-value'));
  ck('dashboard total equals the Combined Monthly Total card', (await txt('.dash-kpi.main .dash-kpi-value')).trim() === (await txt('#combTotal')).trim());
  ck('change vs last month = down 170.00', /↓ ₹170\.00 \(1\.7%\) vs last month/.test(await txt('.dash-delta')), await txt('.dash-delta'));
  const kp = await p.locator('.dash-kpi').allInnerTexts();
  ck('food = 220.00 with 3 meals', kp.some(k => /Food/.test(k) && k.includes('220.00') && /3 meals/.test(k)));
  ck('fixed bills = rent + water + ACT = 8,124.82', kp.some(k => /Fixed bills/.test(k) && k.includes('8,124.82')));
  ck('electricity + other = 1,460.00', kp.some(k => /Electricity \+ other/.test(k) && k.includes('1,460.00')));
  const widths = await p.locator('.dash-stack span').evaluateAll(e => e.map(x => parseFloat(x.style.width)));
  ck('stacked bar has 5 parts adding to 100%', widths.length === 5 && Math.abs(widths.reduce((a, c) => a + c, 0) - 100) < 0.1, widths.map(w => w.toFixed(1)).join('+'));
  const legend = await p.locator('.dash-legend li').allInnerTexts();
  ck('legend names every part with its amount', legend.length === 5 && legend.every(l => /₹|—/.test(l)), legend.map(l => l.replace(/\s+/g, ' ')).join(' | '));

  console.log('== last 6 months');
  ck('six month columns', (await p.locator('.dash-col').count()) === 6);
  ck('December is the current column', /Dec/.test(await p.locator('.dash-col.current .dash-mon').innerText()));
  ck('November column labelled with its total', (await p.locator('.dash-col[aria-label^="November"]').getAttribute('aria-label')).includes('9,974.82'));
  ck('months without entries are marked fixed-only', (await p.locator('.dash-col.fixed').count()) >= 1);
  await p.locator('.dash-col[aria-label^="November"]').click();
  ck('tapping November switches the dashboard to November', /November 2026 at a glance/.test(await txt('.dash-head h3')) && (await txt('.dash-kpi.main .dash-kpi-value')).includes('9,974.82'));
  await p.selectOption('#month', '2026-12');
  ck('changing the month dropdown redraws the dashboard', /December 2026/.test(await txt('.dash-head h3')));

  console.log('== Combined Monthly Total links go to the right screens');
  for (const [label, sel] of [['Food', '#weekView'], ['Room rent', '#rentHeading'], ['Electricity', '#elecHeading'], ['ACT Fibre', '#actHeading'], ['Other', '#otherHeading']]) {
    await go('home');
    await p.locator('.comb-row', { hasText: label }).first().click(); await p.waitForTimeout(300);
    ck('"' + label + '" row opens its screen', await vis(sel));
  }

  console.log('== today shortcut');
  await go('home');
  const wd = new Date().getDay();
  if (wd !== 0 && wd !== 6) {
    ck('today chip invites a tick', /Tick now|ticked/.test(await txt('.dash-today')), await txt('.dash-today'));
    await p.click('.dash-today'); await p.waitForTimeout(200);
    ck('today chip opens the Food screen', await vis('#weekView'));
  } else console.log('SKIP today shortcut (weekend)');

  console.log('== layout at phone and desktop width');
  await go('home');
  ck('phone: no sideways scroll', !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
  await p.screenshot({ path: 'screenshots/dash-home-375.png', fullPage: true });
  await p.setViewportSize({ width: 1280, height: 900 }); await p.waitForTimeout(300);
  ck('desktop: no sideways scroll', !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
  const kb = await p.locator('.dash-kpi').evaluateAll(e => e.map(x => Math.round(x.getBoundingClientRect().top)));
  ck('desktop: all five KPI tiles sit in one row', new Set(kb).size === 1, kb.join(','));
  await p.screenshot({ path: 'screenshots/dash-home-1280.png', fullPage: true });
  await go('food'); await p.screenshot({ path: 'screenshots/dash-food-1280.png', fullPage: true });

  ck('no JS errors', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
