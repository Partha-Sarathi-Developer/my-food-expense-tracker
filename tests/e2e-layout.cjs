// Layout + theme test (Playwright + Microsoft Edge): which blocks show on which screen, the slim top bar, the order of
// the Food screen, and measured text contrast. Needs the site at http://localhost:8765/ and `npm i playwright-core`.
// Run:  node tests/e2e-layout.cjs      Screenshots go to screenshots/ (git-ignored).
const { chromium } = require('playwright-core');
const { clickMenu } = require('./menu-helper.cjs');
const fs = require('fs');
const URL = 'http://localhost:8765/';
let pass = 0, fail = 0;
const ck = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };

// WCAG contrast ratio of two CSS colours (rgb/rgba strings from getComputedStyle).
const parse = c => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const l1 = lum(parse(a)), l2 = lum(parse(b)); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

(async () => {
  fs.mkdirSync('screenshots', { recursive: true });
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { try { localStorage.setItem('weekday_food_expense_tracker_v4', JSON.stringify({ '2026-12': { '2026-12-01': { afternoon: true, evening: true }, '2026-12-02': { afternoon: true, evening: false } } })); } catch (e) { /* ignore */ } });
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(URL); await p.waitForSelector('.menu-bar');
  const vis = sel => p.locator(sel).first().isVisible();
  const go = async id => { await clickMenu(p, id); await p.waitForTimeout(150); };

  console.log('== title block: Home only');
  ck('Home shows the big title and subtitle', await vis('.app > h1') && await vis('.subtitle'));
  ck('Home does not show the screen heading block', !(await vis('#pageHead')));
  ck('Home has exactly one visible h1', (await p.locator('h1:visible').count()) === 1);
  for (const [id, title] of [['food', 'Food Expense'], ['rent', 'Rent & Water'], ['electricity', 'Electricity'], ['act', 'ACT Fibre'], ['other', 'Other Expenses'], ['household', 'Household']]) {
    await go(id);
    ck(id + ': Home banner hidden, screen has its own heading', !(await vis('.app > h1')) && !(await vis('.subtitle')) && (await p.locator('#pageHeadTitle').innerText()) === title);
    const desc = (await p.locator('#pageHeadDesc').innerText()).trim();
    ck(id + ': short description (1-2 sentences)', desc.length > 20 && (desc.match(/[.!?](s|$)/g) || []).length <= 2, desc.length + ' chars');
    ck(id + ': exactly one visible h1', (await p.locator('h1:visible').count()) === 1);
    ck(id + ': month dropdown still available', await vis('#month'));
  }

  console.log('== slim bar stays on screen while scrolling');
  await go('food'); await p.evaluate(() => window.scrollTo(0, 400)); await p.waitForTimeout(150);
  const bar = await p.locator('.controls').boundingBox();
  const top = await p.locator('.menu-bar').boundingBox();
  ck('month bar sticks just under the menu bar', bar && top.y === 0 && Math.abs(bar.y - (top.y + top.height)) <= 2, bar && 'y=' + Math.round(bar.y) + ' menu bar=' + Math.round(top.height));
  ck('slim bar is compact (under 70px)', bar && bar.height < 70, bar && 'h=' + Math.round(bar.height));
  await p.evaluate(() => window.scrollTo(0, 0));

  console.log('== Food screen order and content');
  await go('food');
  const order = await p.evaluate(() => ['#mealSync', '#weekView', '.stats', '.tracker', '#historySection'].map(s => document.querySelector(s).getBoundingClientRect().top + scrollY));
  ck('order: sync chip, week view, total tiles, monthly table, month history', order.every((v, i) => i === 0 || v > order[i - 1]), order.map(Math.round).join(' < '));
  ck('total tiles still show correct figures', (await p.locator('#grandTotal').innerText()) !== '' && (await p.locator('#weekdayCount').innerText()) !== '0');
  ck('Food no longer starts with the tiles', (await p.evaluate(() => document.querySelector('.stats').getBoundingClientRect().top)) > (await p.evaluate(() => document.querySelector('#weekView').getBoundingClientRect().top)));

  console.log('== Home has the dashboard and combined total');
  await go('home');
  ck('Home shows dashboard and combined card', await vis('#dashboard') && await vis('.comb-card'));
  ck('Home does not show the "no records" notice', !(await vis('#fallbackNotice')));

  console.log('== nothing overflows at 375px');
  for (const id of ['home', 'food', 'rent', 'electricity', 'act', 'other', 'settings', 'household']) {
    await go(id);
    ck(id + ': no sideways scroll', !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
  }

  console.log('== contrast (WCAG AA needs 4.5 for normal text)');
  await go('home');
  const px = (sel, prop = 'color') => p.evaluate(([s, pr]) => getComputedStyle(document.querySelector(s))[pr], [sel, prop]);
  const pairs = [
    ['body text on page', await px('body'), await px('body', 'backgroundColor')],
    ['muted text on page', await px('.subtitle'), await px('body', 'backgroundColor')],
    ['page title on page', await px('.app > h1'), await px('body', 'backgroundColor')],
    ['screen name in the top bar', await px('.menu-title'), await px('.menu-bar', 'backgroundColor')],
    ['bills table heading', await px('.bt-table thead th'), await px('.bt-table thead th', 'backgroundColor')],
    ['Total Spent tile text', await px('.stat.total .label'), await px('.stat.total', 'backgroundColor')],
    ['menu item', await px('.menu-link'), '#ffffff']
  ];
  await p.evaluate(() => 0);
  const hex = h => { const n = parseInt(h.slice(1), 16); return 'rgb(' + [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(',') + ')'; };
  for (const [name, fg, bg] of pairs) { const r = ratio(fg, bg.startsWith('#') ? hex(bg) : bg); ck(name + ' contrast', r >= 4.5, r.toFixed(2) + ':1'); }
  await go('food');
  const dl = await p.evaluate(() => { const e = document.querySelector('.dl-pill'); return [getComputedStyle(e).color, getComputedStyle(e).backgroundColor]; });
  ck('Download pill text on its green', ratio(dl[0], dl[1]) >= 4.5, ratio(dl[0], dl[1]).toFixed(2) + ':1');
  const tap = await p.evaluate(() => Array.from(document.querySelectorAll('.menu-btn, .menu-link, .dl-pill, #month')).filter(e => !e.closest('[hidden]')).map(e => { const r = e.getBoundingClientRect(); return Math.min(r.width, r.height); }));
  ck('tap targets are at least 44px', tap.every(v => v >= 44), 'smallest ' + Math.round(Math.min(...tap)) + 'px');

  console.log('== screenshots');
  for (const id of ['home', 'food', 'electricity']) { await go(id); await p.evaluate(() => window.scrollTo(0, 0)); await p.screenshot({ path: 'screenshots/theme-' + id + '.png' }); }
  ck('no JS errors', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
