// Regression tests for the tracker fixes (personal screens, menu, dashboard), in Demo mode with a fixed clock.
// Needs Edge + playwright-core and the site at http://localhost:8765/.
// Run: node tests/e2e-fixes-tracker.cjs   (BASE=http://127.0.0.1:PORT/ to point at another server)
const { chromium } = require('playwright-core');
const { clickMenu } = require('./menu-helper.cjs');
const URL = process.env.BASE || 'http://localhost:8765/';
const MEAL_KEY = 'weekday_food_expense_tracker_v4', BILL_KEY = 'weekday_food_expense_tracker_bills_v1';
let pass = 0, fail = 0;
const ck = (n, ok, x = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); ok ? pass++ : fail++; };
const until = async (p, fn, arg) => { try { await p.waitForFunction(fn, arg, { timeout: 5000 }); return true; } catch (e) { return false; } };
const text = (p, sel) => p.locator(sel).first().textContent();
const go = async (p, id) => { await clickMenu(p, id); await p.waitForTimeout(150); };
const errs = [];
// One section failing to run must not hide the results of the others.
const section = async (name, fn) => {
  console.log('== ' + name);
  try { await fn(); } catch (e) { ck(name + ': ran to the end', false, e.message.split('\n')[0]); }
};

let browser;
async function context(seed, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ...opts });
  ctx.setDefaultTimeout(8000);
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  if (seed) await ctx.addInitScript(s => { if (!localStorage.getItem('__seeded')) { Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, JSON.stringify(v))); localStorage.setItem('__seeded', '1'); } }, seed);
  return ctx;
}
async function open(ctx, hash = '', when = new Date(2026, 11, 15, 10, 0)) {
  const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.clock.setFixedTime(when);
  await p.goto(URL + hash); await p.waitForSelector('.menu-bar');
  return p;
}
async function person(ctx, name, link) {
  const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.clock.setFixedTime(new Date(2026, 11, 15, 10, 0));
  await p.goto(link || (URL + '#household')); await p.waitForSelector('#hhName');
  await p.fill('#hhName', name); await p.click('#hhSignIn'); return p;
}
async function household(ctx, preset) {
  const O = await person(ctx, 'Olive');
  await O.waitForSelector('#hhHName'); await O.fill('#hhHName', 'Flat'); await O.click('#hhCreate'); await O.waitForSelector('#hhMembers');
  if (!preset) return { O };
  await O.selectOption('#hhInvitePreset', preset); await O.click('#hhAddRoommate'); await O.waitForSelector('#hhInviteLink');
  const R = await person(ctx, 'Ravi', await O.inputValue('#hhInviteLink'));
  await R.click('#hhAcceptJoin'); await R.waitForSelector('#hhMembers');
  return { O, R };
}
async function ownerFields(O, values) {          // { rent: { name, amount }, ... }
  await go(O, 'settings'); await O.click('[data-as=fields]');
  for (const [key, v] of Object.entries(values)) for (const [part, value] of Object.entries(v)) await O.fill('#asFields fieldset[data-key=' + key + '] [data-part=' + part + ']', value);
  await O.click('#asFields button[type=submit]'); await O.waitForTimeout(400);
}
async function setAccess(O, who, mod, level) {
  await go(O, 'household');
  if (!(await O.locator('#hhAccessBody').isVisible())) await O.click('#hhAccess summary');
  await O.locator('fieldset.hh-access:has(legend:text("' + who + '")) select[data-mod=' + mod + ']').selectOption(level);
  await O.waitForTimeout(400);
}
const stored = (p, key) => p.evaluate(k => JSON.parse(localStorage.getItem(k) || 'null'), key);
const options = p => p.locator('#month option').evaluateAll(o => o.map(x => x.value));
const totals = async p => [(await text(p, '.dash-kpi.main .dash-kpi-value')).trim(), (await text(p, '#combTotal')).trim()];
const activeKey = p => p.evaluate(() => document.activeElement.getAttribute('data-focus'));

(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true });

  await section('past months with only bills, or nothing at all, can be opened', async () => {
    const ctx = await context({ [BILL_KEY]: { '2026-09': { electricity: { previousReading: 100, currentReading: 150, billAmount: 400 }, otherExpenses: [{ id: 'g', label: 'Gas', amount: 500 }] } } });
    const p = await open(ctx);
    const opts = await options(p);
    ck('dropdown reaches a year back and 11 months ahead', opts[0] === '2025-12' && opts[opts.length - 1] === '2027-11', opts[0] + '..' + opts[opts.length - 1]);
    const tiles = () => p.locator('.history-card').evaluateAll(t => t.map(x => x.dataset.focus));
    ck('history tiles start at the first month with data', (await tiles())[0] === '2026-09', (await tiles())[0]);
    await p.selectOption('#month', '2026-02');
    ck('an empty older month chosen in the list gets its own tile', (await tiles())[0] === '2026-02' && !(await tiles()).includes('2026-03'));
    await p.selectOption('#month', '2026-12');
    await p.click('.dash-col[data-focus="2026-09"]');
    ck('tapping the September bar opens it', (await p.inputValue('#month')) === '2026-09');
    await go(p, 'other');
    ck('its saved expense is shown', /Gas/.test(await text(p, '#otherList')));
    await ctx.close();
  });
  await section('past months with only bills, or nothing at all, can be opened', async () => {
    const ctx = await context({ [MEAL_KEY]: { '2025-03': { '2025-03-03': { afternoon: true, evening: false } } } });
    const p = await open(ctx, '#food');
    await p.selectOption('#month', '2025-03');
    await p.locator('#rows input[data-date="2025-03-03"][data-meal="afternoon"]').uncheck();
    ck('unticking the only tick of an old month keeps that month open', (await p.inputValue('#month')) === '2025-03');
    await ctx.close();
  });
  await section('past months with only bills, or nothing at all, can be opened', async () => {
    const ctx = await context();
    const p = await open(ctx, '#other');
    await p.selectOption('#month', '2025-12');
    await p.fill('#otherLabel', 'Old bill'); await p.fill('#otherAmount', '10'); await p.click('#otherForm button[type=submit]');
    await go(p, 'food');
    ck('saving a bill in an empty old month adds its history tile', (await p.locator('.history-card[data-focus="2025-12"]').count()) === 1);
    await ctx.close();
  });

  await section('a tick far ahead keeps "View it" working', async () => {
    const ctx = await context({ [MEAL_KEY]: { '2028-01': { '2028-01-03': { afternoon: true, evening: false } } } });
    const p = await open(ctx, '#food');
    await p.click('#goLast');
    ck('View it opens January 2028', (await p.inputValue('#month')) === '2028-01' && /January 2028/.test(await text(p, '#monthTitle')), await text(p, '#monthTitle'));
    await ctx.close();
  });

  await section('two tabs do not erase each other', async () => {
    const ctx = await context();
    const A = await open(ctx, '#food'), B = await open(ctx, '#food');
    await A.locator('#rows input[data-date="2026-12-01"][data-meal="afternoon"]').check();
    await B.locator('#rows input[data-date="2026-12-02"][data-meal="afternoon"]').check();
    const days = Object.keys((await stored(B, MEAL_KEY))['2026-12']).sort().join();
    ck('both ticks are saved', days === '2026-12-01,2026-12-02', days);
    ck('and each tab shows the other one', await until(A, () => document.querySelectorAll('#rows input:checked').length === 2) && await B.locator('#rows input:checked').count() === 2);
    // A write this tab has not been told about (no storage event in the same tab) must survive the next tick.
    await B.evaluate(k => { const s = JSON.parse(localStorage.getItem(k)); s['2026-12']['2026-12-03'] = { afternoon: false, evening: true }; localStorage.setItem(k, JSON.stringify(s)); }, MEAL_KEY);
    await B.locator('#rows input[data-date="2026-12-04"][data-meal="evening"]').check();
    ck('a tick changes only its own box in the saved copy', !!(await stored(B, MEAL_KEY))['2026-12']['2026-12-03']);
    await go(A, 'other'); await go(B, 'other');
    for (const [p, label, amount] of [[A, 'Gas', '900'], [B, 'Milk', '40']]) { await p.fill('#otherLabel', label); await p.fill('#otherAmount', amount); await p.click('#otherForm button[type=submit]'); }
    const items = async p => (await stored(p, BILL_KEY))['2026-12'].otherExpenses.map(x => x.label).join();
    ck('both expenses are saved', (await items(B)) === 'Gas,Milk', await items(B));
    await B.click('[aria-label="Delete Gas"]');
    ck('deleting in one tab removes just that entry', (await items(B)) === 'Milk' && await until(A, () => !/Gas/.test(document.getElementById('otherList').textContent) && /Milk/.test(document.getElementById('otherList').textContent)));
    await go(A, 'electricity'); await go(B, 'electricity');
    await A.fill('#prevReading', '100'); await A.fill('#currReading', '200');
    await B.fill('#prevReading', '100');
    const e = (await stored(B, BILL_KEY))['2026-12'].electricity;
    ck('typing only the previous reading keeps the other tab\'s reading and bill', e.currentReading === 200 && e.billAmount === 800, JSON.stringify(e));
    await go(A, 'food'); await go(B, 'food');
    await A.fill('#priceA', '90'); await A.click('#priceForm button[type=submit]');
    await B.waitForTimeout(200);
    await B.fill('#priceE', '100'); await B.click('#priceForm button[type=submit]');
    const price = await stored(B, 'food_meal_prices_v1');
    ck('prices saved in two tabs are both kept', price.afternoon === 90 && price.evening === 100, JSON.stringify(price));
    await ctx.close();
  });

  await section('days changed by the person are listed for sync', async () => {
    const ctx = await context();
    const p = await open(ctx, '#food');
    await p.evaluate(() => { window.__atEvent = []; window.addEventListener('meal-saved', ev => window.__atEvent.push((localStorage.getItem('tt_meals_dirty_v1') || '').includes(ev.detail.date))); });
    await p.locator('#rows input[data-date="2026-12-01"][data-meal="afternoon"]').check();
    await p.locator('#weekView input[data-focus="2026-12-15 evening"]').check();
    await p.locator('#rows input[data-date="2026-12-01"][data-meal="afternoon"]').uncheck();
    const dirty = await stored(p, 'tt_meals_dirty_v1');
    ck('ticks and unticks from table and week view, without duplicates', JSON.stringify(dirty) === '["2026-12-01","2026-12-15"]', JSON.stringify(dirty));
    ck('listed before "meal-saved" is sent', (await p.evaluate(() => window.__atEvent)).join() === 'true,true,true');
    await p.evaluate(() => window.applyRemoteMeals([{ date: '2026-12-09', afternoon: true, evening: false }]));
    ck('data arriving from the account is not listed', (await stored(p, 'tt_meals_dirty_v1')).length === 2);
    await p.evaluate(() => localStorage.setItem('tt_meals_dirty_v1', '{bad'));
    await p.locator('#rows input[data-date="2026-12-02"][data-meal="evening"]').check();
    ck('an unreadable list is started again', JSON.stringify(await stored(p, 'tt_meals_dirty_v1')) === '["2026-12-02"]');
    await ctx.close();
  });

  await section('an emptied or rejected meter reading', async () => {
    const ctx = await context();
    const p = await open(ctx, '#electricity');
    await p.fill('#prevReading', '1000'); await p.fill('#currReading', '1250');
    await p.fill('#currReading', '900');
    ck('rejected reading: the card says the saved bill still counts', /Saved bill ₹2,000\.00 \(reading 1250\) is still counted/.test(await text(p, '#elecResult')), await text(p, '#elecResult'));
    await p.reload(); await p.waitForSelector('.menu-bar');
    await p.focus('#currReading'); await p.keyboard.press('Control+a'); await p.keyboard.press('-');
    ck('replacing the reading with "-" keeps the saved bill', (await stored(p, BILL_KEY))['2026-12'].electricity.billAmount === 2000);
    await p.keyboard.press('Backspace');
    await p.fill('#currReading', '1250'); await p.fill('#currReading', '');
    const e = (await stored(p, BILL_KEY))['2026-12'].electricity;
    ck('emptying the current reading removes the bill', e.billAmount === undefined && e.currentReading === undefined && e.previousReading === 1000, JSON.stringify(e));
    ck('totals drop it and nothing claims it is counted', !/still counted/.test(await text(p, '#elecResult')));
    await go(p, 'home');
    ck('Combined card shows electricity as not entered', /Electricity billNot entered/.test(await text(p, '#combRows')));
    await p.reload(); await p.waitForSelector('.menu-bar'); await go(p, 'electricity');
    ck('it stays removed after reload', (await p.inputValue('#currReading')) === '');
    await ctx.close();
  });

  await section('start of a month, the badge and the notes', async () => {
    const ctx = await context({ [MEAL_KEY]: { '2026-11': { '2026-11-02': { afternoon: true, evening: true } } } });
    const p = await open(ctx);
    ck('dashboard: no entries yet, not "no earlier month"', /No entries yet this month/.test(await text(p, '.dash-kpi.main')), await text(p, '.dash-kpi.main'));
    ck('Combined card says the same', (await text(p, '#combChip')) === 'No entries yet this month', await text(p, '#combChip'));
    ck('badge is about meals only', (await text(p, '#statusBadge')) === 'No meals ticked this month');
    ck('footnote unchanged with built-in values', (await text(p, '#combNote')) === 'Includes food, room rent + water, electricity, ACT Fibre monthly share (₹2,474.46 ÷ 3) and other expenses.', await text(p, '#combNote'));
    ck('subtitle says what stays on this device', /Electricity, other expenses and meal prices stay on this device/.test(await text(p, '.subtitle')));
    await ctx.close();
  });

  await section('a damaged day record does not break the page', async () => {
    const ctx = await context({ [MEAL_KEY]: { '2026-12': { '2026-12-01': null } } });
    const before = errs.length;
    const p = await open(ctx, '#food');
    ck('history tiles still show, with no errors', (await p.locator('.history-card').count()) > 0 && errs.length === before, errs.slice(before).join('|'));
    await ctx.close();
  });

  await section('names, focus and keyboard', async () => {
    const ctx = await context(null, { viewport: { width: 375, height: 812 } });
    const p = await open(ctx, '#food');
    const names = await p.locator('#rows input').evaluateAll(i => i.map(x => x.getAttribute('aria-label')));
    ck('every table checkbox is named with day, meal and price', names.length === 46 && /^Tue 0?1 Dec 2026 Afternoon ₹70$/.test(names[0]) && new Set(names).size === 46, names[0]);
    const snap = await p.locator('#rows .row').first().ariaSnapshot();
    ck('the name reaches the accessibility tree on phones', /checkbox "Tue 0?1 Dec 2026 Afternoon ₹70"/.test(snap), snap.replace(/\s+/g, ' '));
    ck('week view names use the same words', /Afternoon ₹70$/.test(await p.locator('#weekView input').first().getAttribute('aria-label')));
    await p.focus('#rows input[data-date="2026-12-15"][data-meal="evening"]'); await p.keyboard.press('Space');
    ck('table tick keeps focus on the same box', (await activeKey(p)) === '2026-12-15 evening' && await p.evaluate(() => document.activeElement.checked && !!document.activeElement.closest('#rows')));
    await p.focus('#weekView input[data-focus="2026-12-16 afternoon"]'); await p.keyboard.press('Space');
    ck('week view tick keeps focus', (await activeKey(p)) === '2026-12-16 afternoon' && await p.evaluate(() => !!document.activeElement.closest('#weekView')));
    await p.focus('#weekView [data-focus=next]'); await p.keyboard.press('Enter'); await p.keyboard.press('Enter');
    ck('Next week works twice in a row from the keyboard', /28 Dec/.test(await text(p, '#weekView h2')), await text(p, '#weekView h2'));
    const tile = p.locator('.history-card[data-focus="2027-01"]');
    ck('history tiles are buttons', await tile.evaluate(t => t.tagName === 'BUTTON' && t.getAttribute('aria-pressed') === 'false'));
    await tile.focus(); await p.keyboard.press('Enter');
    ck('a tile opens its month from the keyboard and keeps focus', (await p.inputValue('#month')) === '2027-01' && (await activeKey(p)) === '2027-01' && (await tile.getAttribute('aria-pressed')) === 'true');
    await p.focus('#priceA');
    await p.evaluate(k => window.dispatchEvent(new StorageEvent('storage', { key: k })), MEAL_KEY);
    ck('a redraw from elsewhere does not steal focus', await p.evaluate(() => document.activeElement.id === 'priceA'));
    await go(p, 'home');
    await p.locator('#month').selectOption('2026-12');
    await p.focus('.dash-col[data-focus="2026-11"]'); await p.keyboard.press('Enter');
    ck('month bar on Home keeps focus', (await activeKey(p)) === '2026-11');
    await go(p, 'other');
    for (const n of ['one', 'two']) { await p.fill('#otherLabel', n); await p.fill('#otherAmount', '5'); await p.click('#otherForm button[type=submit]'); }
    await p.focus('[aria-label="Delete one"]'); await p.keyboard.press('Enter');
    ck('after a delete, focus moves to the next entry', await p.evaluate(() => document.activeElement.getAttribute('aria-label') === 'Delete two'));
    await p.keyboard.press('Enter');
    ck('after the last delete, focus moves to the section title', await p.evaluate(() => document.activeElement.id === 'otherHeading'));
    await ctx.close();
  });

  await section('"today" after midnight and into a new month', async () => {
    const ctx = await context();
    const p = await open(ctx, '#food', new Date(2026, 11, 21, 22, 0));
    await p.locator('#weekView input[data-focus="2026-12-21 afternoon"]').check();
    await p.locator('#weekView input[data-focus="2026-12-21 evening"]').check();
    await go(p, 'home');
    ck('Monday evening: both ticked', /Both meals ticked/.test(await text(p, '.dash-today')));
    await p.clock.setFixedTime(new Date(2026, 11, 22, 9, 0));
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    ck('Tuesday, on return: nothing ticked yet', /No meals ticked yet/.test(await text(p, '.dash-today')), await text(p, '.dash-today'));
    ck('week view marks Tuesday', /^Tue/.test(await p.locator('#weekView .wk-row.today .wk-day').textContent()));
    await p.clock.setFixedTime(new Date(2027, 0, 4, 9, 0));
    await p.evaluate(() => window.dispatchEvent(new Event('focus')));
    ck('new month: the view follows it', (await p.inputValue('#month')) === '2027-01');
    ck('"Current" tile and week move too', (await p.locator('.history-card:has(.h-chip)').getAttribute('data-focus')) === '2027-01' && /04 Jan/.test(await text(p, '#weekView h2')));
    await p.selectOption('#month', '2026-11');
    await p.clock.setFixedTime(new Date(2027, 1, 1, 9, 0));
    await p.evaluate(() => window.dispatchEvent(new Event('focus')));
    ck('a month you chose yourself stays chosen', (await p.inputValue('#month')) === '2026-11');
    await ctx.close();
  });

  await section('menu drawer, jumps, icon, headings and announcements', async () => {
    const ctx = await context(null, { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
    const icons = [];
    ctx.on('request', r => { if (/favicon/.test(r.url())) icons.push(r.url()); });
    const p = await open(ctx, '#food');
    await p.evaluate(() => window.scrollTo(0, 700)); await p.waitForTimeout(200);
    const y = await p.evaluate(() => scrollY);
    await p.tap('#month'); await p.waitForTimeout(400);
    ck('tapping Month while scrolled does not move the page', (await p.evaluate(() => scrollY)) === y, y + ' -> ' + await p.evaluate(() => scrollY));
    await p.keyboard.press('Escape');
    const below = sel => p.evaluate(s => Math.round(document.querySelector(s).getBoundingClientRect().top - document.querySelector('.controls').getBoundingClientRect().bottom), sel);
    await p.evaluate(() => { location.hash = '#history'; }); await p.waitForTimeout(300);
    ck('#history stops below the sticky bars', (await below('#historySection')) >= 0, 'gap ' + await below('#historySection'));
    await p.locator('.history-card').first().focus();
    let hidden = 0;
    for (let i = 0; i < 30; i++) {
      await p.keyboard.press('Shift+Tab');
      hidden += await p.evaluate(() => { const a = document.activeElement; return a.closest('.app') && !a.closest('.controls') && a.getBoundingClientRect().top < document.querySelector('.controls').getBoundingClientRect().bottom - 1 ? 1 : 0; });
    }
    ck('tabbing upwards never leaves the focused control under the sticky bars', hidden === 0, hidden + ' hidden');

    await p.click('#menuButton');
    const shut = p.locator('.menu-close');
    const box = await shut.boundingBox();
    ck('drawer has a Close menu button of 44px or more', (await shut.getAttribute('aria-label')) === 'Close menu' && box.width >= 44 && box.height >= 44);
    await shut.click(); await p.waitForTimeout(300);
    ck('it closes the drawer and returns focus', !(await p.locator('#mainMenu').isVisible()) && await p.evaluate(() => document.activeElement.id === 'menuButton' && !document.querySelector('.app').inert));
    await p.click('#menuButton');
    await p.addStyleTag({ content: '.menu-link{font-size:30px}.menu-link .menu-ico{font-size:38px}' });
    const overlap = await p.locator('.menu-link:visible').evaluateAll(a => a.filter(x => { const i = x.firstElementChild, l = x.lastElementChild; return i.scrollWidth > i.clientWidth + 1 || i.getBoundingClientRect().right > l.getBoundingClientRect().left; }).map(x => x.textContent));
    ck('icons keep their own room at large text', overlap.length === 0, overlap.join());
    await p.keyboard.press('Escape');
    await go(p, 'electricity');
    ck('a new screen is announced and titles the tab', (await text(p, '#screenAnnounce')) === 'Electricity' && (await p.title()) === 'Electricity · TenantTrack', (await text(p, '#screenAnnounce')) + ' / ' + await p.title());
    ck('announcement region is live and not display:none', await p.evaluate(() => { const a = document.getElementById('screenAnnounce'); return a.getAttribute('aria-live') === 'polite' && getComputedStyle(a).display !== 'none' && a.getBoundingClientRect().width <= 1; }));
    ck('page has one main landmark', (await p.locator('main').count()) === 1);
    ck('icon is inline, so no favicon.ico request', (await p.locator('link[rel=icon]').getAttribute('href')).startsWith('data:image/svg+xml') && icons.length === 0 && await p.evaluate(() => new Promise(res => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = document.querySelector('link[rel=icon]').href; })));
    await ctx.close();
  });

  await section('contrast', async () => {
    const ctx = await context();
    const p = await open(ctx, '#food');
    const ratio = (sel, bgSel) => p.evaluate(([s, b]) => {
      const rgb = c => c.match(/[\d.]+/g).slice(0, 3).map(Number);
      const lum = c => { const [r, g, bl] = rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
      const fg = lum(getComputedStyle(document.querySelector(s)).color), bg = lum(getComputedStyle(document.querySelector(b || s)).backgroundColor);
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    }, [sel, bgSel]);
    ck('Save prices text', (await ratio('#priceForm button[type=submit]')) >= 4.5, (await ratio('#priceForm button[type=submit]')).toFixed(2));
    ck('empty month tile amount', (await ratio('.history-card.empty:not(.active) .history-amount', '.history-card.empty:not(.active)')) >= 4.5);
    await go(p, 'home');
    ck('"Not entered" text', (await ratio('.comb-row.missing .comb-amt', '.comb-row.missing')) >= 4.5);
    await p.keyboard.press('Tab');
    const ring = await p.evaluate(() => getComputedStyle(document.activeElement).outlineColor);
    ck('focus ring is the darker green', ring === 'rgb(29, 128, 85)', ring);
    await ctx.close();
  });

  for (const [width, scale] of [[375, 2], [320, 1.5]]) {
    await section('large text, ' + width + 'px', async () => {
    const ctx = await context(null, { viewport: { width, height: 800 } });
    const p = await open(ctx, '#food');
    const enlarge = () => p.evaluate(k => { const all = Array.from(document.querySelectorAll('body *')); const size = all.map(e => parseFloat(getComputedStyle(e).fontSize)); all.forEach((e, i) => { e.style.fontSize = size[i] * k + 'px'; }); }, scale);
    await enlarge();
    const out = await p.evaluate(() => { const edge = document.querySelector('.tracker').getBoundingClientRect().right; return ['#priceA', '#priceE', '#priceReset'].filter(s => document.querySelector(s).getBoundingClientRect().right > edge + 0.5); });
    ck(width + 'px at ' + scale * 100 + '%: price boxes and Reset stay inside the card', out.length === 0, out.join());
    await go(p, 'home'); await p.evaluate(() => render()); await enlarge();
    const chart = await p.evaluate(() => { const t = document.querySelector('.dash-trend'); return [Math.round(t.lastElementChild.getBoundingClientRect().right), Math.round(t.getBoundingClientRect().right)]; });
    ck(width + 'px: the six-month chart fits its card', chart[0] <= chart[1] + 1, chart.join(' / '));
    await ctx.close();
    });
  }

  await section('owner amounts and names are used everywhere', async () => {
    const ctx = await context();
    const { O } = await household(ctx);
    await go(O, 'electricity');
    const month = await O.inputValue('#month');
    const [y, m] = month.split('-').map(Number), before = new Date(y, m - 2, 1), prevMonth = before.getFullYear() + '-' + String(before.getMonth() + 1).padStart(2, '0');
    await O.selectOption('#month', prevMonth); await O.fill('#prevReading', '900'); await O.fill('#currReading', '1000');
    await O.selectOption('#month', month); await O.fill('#prevReading', '1000'); await O.fill('#currReading', '1250');
    await ownerFields(O, { electricityRate: { amount: '10' }, actQuarter: { name: 'Airtel', amount: '3600' }, afternoon: { name: 'Lunch "<img src=x>"', amount: '75' } });
    ck('Settings screen has its heading', await O.locator('#pageHeadTitle').isVisible() && (await text(O, '#pageHeadTitle')) === 'Settings' && (await O.locator('h1:visible').count()) === 1);
    ck('selected Settings tab is readable', await O.locator('.hh-appset .hh-tab[aria-selected=true]').evaluate(e => getComputedStyle(e).backgroundColor === 'rgb(25, 115, 74)'));
    await go(O, 'electricity');
    ck('new rate: card shows 2,500', /2,500\.00/.test(await text(O, '#billOut')), await text(O, '#billOut'));
    ck('earlier month keeps the old rate in the comparison', /higher than previous bill ₹800\.00/.test(await text(O, '#cmpOut')), await text(O, '#cmpOut'));
    ck('description quotes no fixed rate', !/₹8/.test(await text(O, '#pageHeadDesc')));
    await go(O, 'home');
    ck('new rate: Combined card and dashboard agree at 2,500', /Electricity bill₹2,500\.00/.test(await text(O, '#combRows')) && /Electricity₹2,500\.00/.test(await text(O, '.dash-legend')));
    const [a, b] = await totals(O);
    ck('both totals match', a === b, a + ' / ' + b);
    ck('footnote uses the new name and amount', /Airtel monthly share \(₹3,600\.00 ÷ 3\)/.test(await text(O, '#combNote')), await text(O, '#combNote'));
    ck('dashboard legend and note use the new name', /Airtel/.test(await text(O, '.dash-legend')) && /Airtel/.test(await text(O, '.dash-note')) && !/ACT Fibre/.test(await text(O, '#dashboard')));
    ck('menu item uses the new name', (await O.locator('a.menu-link[href="#act"]').textContent()).includes('Airtel'));
    await go(O, 'act');
    ck('page and tab title use the new name', (await text(O, '#pageHeadTitle')) === 'Airtel' && (await O.title()) === 'Airtel · TenantTrack' && (await text(O, '.menu-title')) === 'Airtel');

    console.log('== one meal price set by the owner');
    await go(O, 'food');
    ck('only the Afternoon box is replaced', !(await O.locator('#priceA').isVisible()) && await O.locator('#priceE').isVisible() && await O.locator('#priceForm button[type=submit]').isVisible());
    ck('the note names only that price', /= ₹75 \(set by the household owner\)$/.test(await text(O, '#priceOwned')) && !/Evening/.test(await text(O, '#priceOwned')), await text(O, '#priceOwned'));
    await O.fill('#priceE', '95'); await O.click('#priceForm button[type=submit]');
    const price = await stored(O, 'food_meal_prices_v1');
    ck('the other price can be changed; your Afternoon price is kept', price.evening === 95 && price.afternoon === 70, JSON.stringify(price));
    await O.click('#priceReset');
    ck('Reset restores only the box you own', (await stored(O, 'food_meal_prices_v1')).evening === 80 && (await stored(O, 'food_meal_prices_v1')).afternoon === 70);
    const label = await O.locator('#rows input[data-meal=afternoon]').first().getAttribute('aria-label');
    ck('a name with HTML stays text in checkbox names', label.includes('Lunch "<img src=x>"') && (await O.locator('#rows img, #weekView img').count()) === 0, label);

    console.log('== reload on #settings');
    await O.evaluate(() => history.replaceState(null, '', '#settings')); await O.reload();
    ck('the owner stays on Settings', await until(O, () => document.body.getAttribute('data-screen') === 'settings' && !!document.querySelector('#asMenus')) && await O.evaluate(() => location.hash === '#settings'));

    // With real accounts the household code first sends "no list" (account not known yet) and the real list a moment later.
    let release; const held = new Promise(r => { release = r; });
    await O.route('**/household/app.js', async route => { await held; await route.fallback(); });
    await O.reload({ waitUntil: 'commit' });
    await O.waitForFunction(() => !!window.setAllowedScreens);
    await O.evaluate(() => window.setAllowedScreens(null));
    release();
    ck('an early answer without a list does not lose the Settings link', await until(O, () => document.body.getAttribute('data-screen') === 'settings' && location.hash === '#settings'));
    await O.unroute('**/household/app.js');
    await ctx.close();
  });
  await section('owner amounts and names are used everywhere', async () => {
    const ctx = await context();
    const p = await open(ctx, '#settings');
    ck('signed out: Settings holds only your own options', await until(p, () => document.body.getAttribute('data-screen') === 'settings') && await p.locator('#personalise').isVisible() && !(await p.locator('#asMenus').count()) && !(await p.locator('#accessNotice').count()));
    await ctx.close();
  });

  await section('hidden sections are left out of both totals', async () => {
    const ctx = await context({ [MEAL_KEY]: { '2026-12': { '2026-12-01': { afternoon: true, evening: true } } } });
    const { O, R } = await household(ctx, 'bills-only');
    await R.selectOption('#month', '2026-12'); await go(R, 'home');
    await R.evaluate(() => { window.showScreen('electricity'); }); await R.fill('#prevReading', '100'); await R.fill('#currReading', '200'); await go(R, 'home');
    let [a, b] = await totals(R);
    ck('tenant without Food: one total', a === b, a + ' / ' + b);
    ck('no Food row or footnote for them', !/Food/.test(await text(R, '#combRows')) && !/food/.test(await text(R, '#combNote')));
    ck('no meal badge for them', !/meal/i.test(await text(R, '#statusBadge')), await text(R, '#statusBadge'));
    await go(R, 'electricity');
    await R.evaluate(() => { location.hash = '#settings'; }); await R.waitForTimeout(200);
    await R.evaluate(() => history.replaceState(null, '', '#settings')); await R.reload();
    ck('tenant reloading #settings stays there, without the owner tools', await until(R, () => document.body.getAttribute('data-screen') === 'settings' && !!document.getElementById('psName')) && !(await R.locator('#asMenus').count()) && !(await R.locator('#accessNotice').count()));

    await setAccess(O, 'Ravi', 'electricity', 'off');
    await go(R, 'home');
    await until(R, () => !/Electricity/.test(document.getElementById('combRows').textContent));
    [a, b] = await totals(R);
    ck('electricity hidden: totals still agree and drop it', a === b && !/Electricity/.test(await text(R, '#combRows')) && !/Electricity/.test(await text(R, '.dash-legend')), a + ' / ' + b);
    await R.click('#menuButton');
    await setAccess(O, 'Ravi', 'rent', 'off');
    await setAccess(O, 'Ravi', 'water', 'off');
    await until(R, () => !!document.querySelector('#accessNotice:not([hidden])') && !/rent/i.test(document.getElementById('combRows').textContent));
    const top = await R.evaluate(() => { const n = document.getElementById('accessNotice'), r = n.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === n; });
    ck('access notice is drawn above the open menu', top);
    await R.keyboard.press('Escape'); await go(R, 'home');
    [a, b] = await totals(R);
    ck('rent and water hidden: left out of both totals and the text', a === b && !/rent|water/i.test(await text(R, '#combRows')) && !/rent|water/i.test(await text(R, '#combNote')) && !/Rent|Water/.test(await text(R, '.dash-legend')), a + ' / ' + b);

    // Rent and Water share a screen; with window.moduleAllowed (to be provided by the household code) they split.
    await setAccess(O, 'Ravi', 'water', 'edit');
    await until(R, () => window.screenAllowed('rent'));
    await R.evaluate(() => { window.moduleAllowed = m => m !== 'rent'; render(); });
    [a, b] = await totals(R);
    ck('with per-module access, only water is counted', a === b && /Water charge₹300\.00/.test(await text(R, '#combRows')), await text(R, '#combRows'));
    await go(R, 'rent');
    ck('and the rent line is hidden on its screen', !(await R.locator('#rentAmount').isVisible()) && (await text(R, '#rentTotal')) === '₹300.00');
    await ctx.close();
  });

  ck('no page errors anywhere', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
