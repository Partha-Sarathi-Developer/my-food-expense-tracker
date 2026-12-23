// Your own bill columns and menu name, and the bordered header (Playwright + Microsoft Edge, Demo mode, 360px phone).
// Needs the site at http://localhost:8765/ and `npm i playwright-core`.  Run:  node tests/e2e-personal.cjs
const { chromium } = require('playwright-core');
const fs = require('fs');
const { clickMenu } = require('./menu-helper.cjs');

const URL = 'http://localhost:8765/';
let pass = 0, fail = 0;
const ck = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const monthKey = back => { const d = new Date(now.getFullYear(), now.getMonth() - back, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); };
const NOW = monthKey(0), PREV = monthKey(1);
const rupees = t => Number(String(t).replace(/[^0-9.-]/g, '') || 0);

const table = p => p.evaluate(() => {
  const cells = r => Array.from(r.children).map(c => c.textContent);
  return { head: cells(document.querySelector('.bt-table thead tr')), rows: Array.from(document.querySelectorAll('.bt-table tbody tr'), cells) };
});
const lastRow = async p => { const t = await table(p); const row = t.rows[t.rows.length - 1]; return Object.fromEntries(t.head.map((h, i) => [h, row[i]])); };
const combTotal = async p => rupees(await p.locator('#combTotal').innerText());
const dialogOpen = p => p.evaluate(() => !!document.querySelector('dialog.bt-dialog[open]'));
const dialogError = p => p.locator('.bt-dialog .bt-err').innerText();
async function submit(p, fields) {
  for (const [name, value] of Object.entries(fields)) await p.fill('.bt-dialog input[name=' + name + ']', value);
  await p.click('.bt-dialog button[type=submit]');
}
async function addColumn(p, name, every = '') { await p.click('.bt-add'); await submit(p, { name, every }); }
const noSideScroll = p => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

(async () => {
  fs.mkdirSync('screenshots', { recursive: true });
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(URL); await p.waitForSelector('.bt-table');

  console.log('== header');
  ck('top bar names the app and the screen', (await p.locator('.menu-app').innerText()) === 'TenantTrack' && (await p.locator('.menu-title').innerText()) === 'Home');
  ck('menu button is labelled and 44px', (await p.locator('#menuButton').getAttribute('aria-label')) === 'Open menu' && (await p.locator('#menuButton').boundingBox()).height >= 44);
  ck('icons are decorative line drawings', (await p.locator('.menu-ico svg[aria-hidden=true]').count()) === 8 && !/\p{Extended_Pictographic}/u.test(await p.locator('#mainMenu').textContent()));
  ck('no role tag when signed out', !(await p.locator('.menu-chip').isVisible()));

  console.log('== table without own columns');
  let t = await table(p);
  ck('six months, ending at the current one', t.rows.length === 6);
  ck('built-in bills and a total', t.head[0] === 'Month' && t.head[t.head.length - 1] === 'Bills total' && t.head.includes('ACT Fibre'), t.head.join('|'));
  const before = await combTotal(p);

  console.log('== add a column');
  await p.click('.bt-add');
  ck('dialog opens with the name box focused', await dialogOpen(p) && await p.evaluate(() => document.activeElement.name === 'name'));
  await submit(p, { name: '   ', every: '' });
  ck('empty name refused', await dialogOpen(p) && /name/i.test(await dialogError(p)));
  await submit(p, { name: 'Maintenance', every: '-5' });
  ck('negative amount refused', await dialogOpen(p) && /zero or more/.test(await dialogError(p)));
  await submit(p, { name: 'Maintenance', every: '500' });
  ck('column added', !(await dialogOpen(p)) && (await lastRow(p)).Maintenance === '₹500.00');
  ck('focus returns to Add column', await p.evaluate(() => document.activeElement.className === 'bt-add'));
  ck('combined total includes it', (await combTotal(p)) === before + 500, before + ' -> ' + await combTotal(p));
  ck('listed in the combined card', /Maintenance/.test(await p.locator('#combRows').innerText()) && /your own columns/.test(await p.locator('#combNote').innerText()));
  ck('dashboard shows your columns', /Your columns/.test(await p.locator('#dashboard').innerText()));
  t = await table(p);
  ck('a standing amount starts at the viewed month, not before', t.rows[4][t.head.indexOf('Maintenance')] === '—', t.rows[4].join('|'));
  await addColumn(p, 'maintenance');
  ck('duplicate name refused', /already/.test(await dialogError(p)));
  await p.keyboard.press('Escape');
  ck('Escape closes the dialog', !(await dialogOpen(p)));

  console.log('== one month\'s amount, and the totals by hand');
  await addColumn(p, 'Water charges');
  await p.locator('.bt-cell[data-focus^="' + PREV + '"]').nth(1).click();
  await submit(p, { amount: '120.50' });
  t = await table(p);
  const prevRow = t.rows[4];
  ck('typed amount shows', prevRow[t.head.indexOf('Water charges')] === '₹120.50', prevRow.join('|'));
  ck('focus returns to that cell', await p.evaluate(m => (document.activeElement.getAttribute('data-focus') || '').startsWith(m), PREV));
  ck('each row total is the sum of its cells', t.rows.every(r => Math.abs(r.slice(1, -1).reduce((s, c) => s + rupees(c), 0) - rupees(r[r.length - 1])) < 0.001), JSON.stringify(t.rows));
  await p.selectOption('#month', PREV); await p.waitForTimeout(200);
  ck('that month\'s combined list has the amount', /Water charges\s*₹120\.50/.test((await p.locator('#combRows').innerText()).replace(/\n/g, ' ')));
  await p.selectOption('#month', NOW); await p.waitForTimeout(200);

  console.log('== rename, hide, show, reload');
  await p.locator('.bt-table thead .bt-cell', { hasText: 'Maintenance' }).click();
  await submit(p, { name: 'Society <img src=x>' });
  ck('name with markup stays text', (await lastRow(p))['Society <img src=x>'] === '₹500.00' && (await p.locator('#billTable img, #combRows img').count()) === 0);
  await p.locator('.bt-table thead .bt-cell', { hasText: 'Society' }).click();
  await p.click('.bt-dialog button:has-text("Hide column")');
  const focused = () => p.evaluate(() => document.activeElement.getAttribute('data-focus') || document.activeElement.tagName);
  ck('after Hide, focus is on the Show button', (await focused()).startsWith('show '), await focused());
  ck('hidden column leaves table and totals', !(await lastRow(p))['Society <img src=x>'] && (await combTotal(p)) === before, String(await combTotal(p)));
  await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  ck('after Show, focus is on that column heading', (await focused()).startsWith('head '), await focused());
  ck('Show brings it back with its amount', (await lastRow(p))['Society <img src=x>'] === '₹500.00');
  await p.reload(); await p.waitForSelector('.bt-table');
  t = await table(p);
  ck('columns and amounts survive a reload', t.head.includes('Water charges') && t.rows[4][t.head.indexOf('Water charges')] === '₹120.50' && (await lastRow(p))['Society <img src=x>'] === '₹500.00');

  console.log('== a second tab');
  const q = await ctx.newPage(); q.on('pageerror', e => errs.push('tab 2: ' + e.message));
  await q.goto(URL); await q.waitForSelector('.bt-table');
  await addColumn(q, 'Parking', '100');
  await p.waitForTimeout(400);
  ck('a column added in another tab appears here', (await lastRow(p)).Parking === '₹100.00');
  await q.close();

  console.log('== limit');
  for (let i = 4; i <= 12; i++) await addColumn(p, 'Extra ' + i);
  ck('12 columns at most', await p.locator('.bt-add').isDisabled() && /12/.test(await p.locator('#billTable .bt-actions + .bt-note').innerText()));

  console.log('== 360px phone');
  ck('only the table scrolls sideways', await noSideScroll(p) && await p.evaluate(() => { const s = document.querySelector('.bt-scroll'); return s.scrollWidth > s.clientWidth; }));
  await p.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await p.addStyleTag({ content: '.bt-table{font-size:26px}' });
  ck('large text: still no sideways page scroll', await noSideScroll(p));
  await p.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await p.reload(); await p.waitForSelector('.bt-table');

  console.log('== keyboard');
  await p.locator('.bt-add').evaluate(e => e.disabled);
  await p.locator('.bt-table thead .bt-cell').first().focus(); await p.keyboard.press('Enter');
  ck('Enter on a heading opens its dialog', await dialogOpen(p));
  await p.keyboard.press('Escape');
  ck('Escape returns to the heading', await p.evaluate(() => (document.activeElement.getAttribute('data-focus') || '').startsWith('head ')));
  ck('table has column and row headings', await p.evaluate(() => Array.from(document.querySelectorAll('.bt-table th')).every(h => h.scope === 'col' || h.scope === 'row') && !!document.querySelector('.bt-table caption')));
  await p.locator('.bt-add').count();
  await p.locator('.bt-table thead .bt-cell').first().click();
  await p.evaluate(() => { location.hash = '#food'; }); await p.waitForTimeout(300);
  ck('leaving the screen closes the dialog', !(await dialogOpen(p)) && await p.evaluate(() => !document.querySelector('dialog[open]')));

  console.log('== jumping to the table from the combined card');
  await p.evaluate(() => { location.hash = '#home'; }); await p.waitForTimeout(200);
  await p.locator('.comb-row', { hasText: 'Extra 4' }).click(); await p.waitForTimeout(900);
  const gap = await p.evaluate(() => document.getElementById('billTable').getBoundingClientRect().top - document.querySelector('.menu-bar').getBoundingClientRect().bottom);
  ck('the table heading is not under the top bar', gap >= 0, Math.round(gap) + 'px');

  console.log('== your own menu name');
  await clickMenu(p, 'settings');
  ck('Settings opens with the name box and no owner tools', await p.locator('#personalise').isVisible() && !(await p.locator('#appSettings').isVisible()));
  await p.click('#psForm button[type=submit]');
  ck('empty name refused', /name/i.test(await p.locator('#psErr').innerText()));
  ck('at most 30 characters', (await p.locator('#psName').getAttribute('maxlength')) === '30');
  await p.fill('#psName', 'Airtel'); await p.click('#psForm button[type=submit]');
  ck('saved', /Saved/.test(await p.locator('#psMsg').innerText()) && (await p.locator('a.menu-link[href="#act"]').textContent()) === 'Airtel');
  await clickMenu(p, 'act');
  ck('page, bar and tab titles use it', (await p.locator('#pageHeadTitle').innerText()) === 'Airtel' && (await p.locator('.menu-title').innerText()) === 'Airtel' && (await p.title()) === 'Airtel · TenantTrack');
  await clickMenu(p, 'home');
  ck('totals, table and dashboard use it', /Airtel/.test(await p.locator('#combRows').innerText()) && (await table(p)).head.includes('Airtel') && /Airtel/.test(await p.locator('#dashboard').innerText()) && !/ACT Fibre/.test(await p.locator('#combRows').innerText()));
  await p.reload(); await p.waitForSelector('.bt-table');
  ck('survives a reload', (await p.locator('a.menu-link[href="#act"]').textContent()) === 'Airtel' && /Airtel/.test(await p.locator('#combRows').innerText()));
  await clickMenu(p, 'settings'); await p.click('#psReset');
  ck('Use default restores ACT Fibre', (await p.locator('a.menu-link[href="#act"]').textContent()) === 'ACT Fibre' && (await p.locator('#psName').inputValue()) === '');

  console.log('== damaged saved data');
  await p.evaluate(() => localStorage.setItem('tt_personal_v1', '{oops'));
  await p.goto(URL); await p.waitForSelector('.bt-table');
  ck('page still works, unreadable copy kept', (await p.evaluate(() => localStorage.getItem('tt_personal_v1_corrupt_backup'))) === '{oops');
  await p.evaluate(() => localStorage.setItem('tt_personal_v1', JSON.stringify({ c: { x: null, y: { name: 5 }, z: { name: 'Ok', every: { bad: 1, '2026-01': -4 } } }, a: { junk: 7 }, p: { app: 9 } })));
  await p.reload(); await p.waitForSelector('.bt-table');
  ck('bad entries are ignored', (await table(p)).head.filter(h => h === 'Ok').length === 1 && (await lastRow(p)).Ok === '—');

  console.log('== screenshots');
  await p.evaluate(() => localStorage.removeItem('tt_personal_v1')); await p.reload(); await p.waitForSelector('.bt-table');
  await addColumn(p, 'Maintenance', '500'); await addColumn(p, 'Water charges', '150');
  await p.evaluate(() => { document.activeElement.blur(); window.scrollTo(0, 0); });
  await p.screenshot({ path: 'screenshots/personal-home.png', fullPage: true });
  await p.click('#menuButton'); await p.waitForTimeout(300); await p.screenshot({ path: 'screenshots/personal-menu.png' }); await p.keyboard.press('Escape');
  await clickMenu(p, 'settings'); await p.waitForTimeout(400); await p.screenshot({ path: 'screenshots/personal-settings.png' });
  await p.setViewportSize({ width: 1280, height: 900 }); await clickMenu(p, 'home'); await p.waitForTimeout(400); await p.screenshot({ path: 'screenshots/personal-desktop.png' });

  ck('no JS errors', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
