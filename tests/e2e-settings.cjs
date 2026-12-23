// Owner Settings screen, end to end in Demo mode. Needs Edge + playwright-core and the site at http://localhost:8765/.
// Run: node tests/e2e-settings.cjs
const { chromium } = require('playwright-core');
const URL = process.env.BASE || 'http://localhost:8765/';
let pass = 0, fail = 0;
const ck = (n, ok, x = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); ok ? pass++ : fail++; };
const NOCFG = r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' });
const until = async (p, fn, arg) => { try { await p.waitForFunction(fn, arg, { timeout: 5000 }); return true; } catch (e) { return false; } };
const menu = (p, id) => p.locator('a.menu-link[href="#' + id + '"]');
const text = (p, sel) => p.locator(sel).first().textContent();
const go = async (p, id) => { await menu(p, id).click(); await p.waitForTimeout(150); };

async function person(ctx, name, link) {
  const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.route('**/household/firebase-config.js', NOCFG);
  await p.goto(link || (URL + '#household')); await p.waitForSelector('#hhName');
  await p.fill('#hhName', name); await p.click('#hhSignIn'); return p;
}
const field = (p, key, part) => p.locator('#asFields fieldset[data-key=' + key + '] [data-part=' + part + ']');
const save = async p => { await p.click('#asFields button[type=submit]'); await p.waitForTimeout(400); };
const openSettings = async (p, tab) => { await go(p, 'settings'); await p.click('[data-as=' + tab + ']'); };

(async () => {
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 900 } });

  const O = await person(ctx, 'Olive');
  await O.waitForSelector('#hhHName'); ck('no Settings menu before there is a household', !(await menu(O, 'settings').isVisible()));
  await O.fill('#hhHName', 'Flat'); await O.click('#hhCreate'); await O.waitForSelector('#hhMembers');
  ck('owner sees the Settings menu', await menu(O, 'settings').isVisible());
  for (const width of [320, 360, 390]) {
    await O.setViewportSize({ width, height: 800 });
    const bar = await O.evaluate(() => { const links = [...document.querySelectorAll('.menu-link')].filter(e => !e.closest('[hidden]')).map(e => e.getBoundingClientRect()); const ul = document.querySelector('.menu-list');
      return { n: links.length, onScreen: links.every(r => r.left >= -0.5 && r.right <= innerWidth + 0.5), swipe: ul.scrollWidth > ul.clientWidth + 1, tap: Math.min(...links.map(r => Math.min(r.width, r.height))) }; });
    ck(width + 'px: all 8 menu items on screen without swiping, 44px targets', bar.n === 8 && bar.onScreen && !bar.swipe && bar.tap >= 44, JSON.stringify(bar));
  }
  await O.setViewportSize({ width: 390, height: 900 });
  await O.click('#hhAddRoommate'); await O.waitForSelector('#hhInviteLink');
  const R = await person(ctx, 'Ravi', await O.inputValue('#hhInviteLink'));
  await R.click('#hhAcceptJoin'); await R.waitForSelector('#hhMembers');
  ck('tenant has no Settings menu', !(await menu(R, 'settings').isVisible()));
  await R.evaluate(() => { location.hash = '#settings'; });
  ck('tenant cannot open #settings', await until(R, () => document.body.getAttribute('data-screen') === 'home') && (await R.locator('#appSettings').textContent()) === '');

  console.log('== menu switches');
  await openSettings(O, 'menus');
  ck('five switches, all on', (await O.locator('[data-menu]').count()) === 5 && (await O.locator('[data-menu]:checked').count()) === 5);
  await O.locator('[data-menu=electricity]').uncheck();
  ck('switched-off menu disappears for the owner', await until(O, () => document.querySelector('a.menu-link[href="#electricity"]').parentElement.hidden));
  for (const id of ['food', 'rent', 'act', 'other', 'household', 'settings']) ck('  ' + id + ' menu unaffected', await menu(O, id).isVisible());
  ck('and for the tenant, live', await until(R, () => document.querySelector('a.menu-link[href="#electricity"]').parentElement.hidden));
  ck('its Household bill card is hidden too', await R.locator('.hh-bill[data-cat=electricity]').evaluate(e => e.hidden));
  await go(O, 'home');
  ck('switched-off amounts are not shown in the Home total list', !/Electricity bill/.test(await text(O, '#combRows')));
  await openSettings(O, 'menus'); await O.locator('[data-menu=electricity]').check();
  ck('switching it back on restores it', await until(R, () => !document.querySelector('a.menu-link[href="#electricity"]').parentElement.hidden));

  console.log('== names and amounts');
  await openSettings(O, 'fields');
  ck('form shows the built-in values', (await field(O, 'rent', 'amount').inputValue()) === '7000' && (await field(O, 'actQuarter', 'amount').inputValue()) === '2474.46');
  const thisMonth = await O.inputValue('#asMonth');
  await field(O, 'rent', 'name').fill('House rent'); await field(O, 'rent', 'amount').fill('9000');
  await field(O, 'afternoon', 'name').fill('Lunch'); await field(O, 'afternoon', 'amount').fill('100');
  await save(O);
  ck('saved message', /Saved/.test(await text(O, '#asMsg')));
  await go(O, 'rent');
  ck('Rent screen shows new name and amount', (await text(O, '#rentName')) === 'House rent' && /9,000\.00/.test(await text(O, '#rentAmount')));
  ck('water unchanged', /300\.00/.test(await text(O, '#waterAmount')));
  await go(O, 'food');
  ck('Food uses the owner price and name', /₹100/.test(await text(O, '#rows')) && (await text(O, '#colAfternoon')) === 'Lunch');
  ck('personal price boxes are replaced by the owner note', !(await O.locator('#priceA').isVisible()) && /set by the household owner/.test(await text(O, '#priceOwned')));
  await go(R, 'rent');
  ck('tenant sees the new rent live', await until(R, () => /9,000/.test(document.querySelector('#rentAmount').textContent)));
  await go(R, 'household'); await R.click('#tab-bills');
  ck('unsaved household rent card starts from the new amount and name', (await R.inputValue('#b-rent-total')).startsWith('9000') && (await text(R, '#bh-rent')) === 'House rent');

  console.log('== earlier months keep their values');
  const [y, m] = thisMonth.split('-').map(Number);
  const prev = new Date(y, m - 2, 1); const prevKey = prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');
  ck('previous month still uses the built-in rent', await O.evaluate(k => window.appConfig.amount(k, 'rent') === null, prevKey));

  console.log('== validation');
  await openSettings(O, 'fields');
  for (const [key, bad, why] of [['rent', '-5', 'negative'], ['rent', 'abc', 'not a number'], ['rent', '', 'empty'], ['afternoon', '70.5', 'paise on a meal price'], ['electricityRate', '0', 'zero rate']]) {
    const before = await field(O, key, 'amount').inputValue();
    await field(O, key, 'amount').fill(bad); await save(O);
    ck('rejected: ' + why, (await text(O, '#asErr')).length > 0);
    await field(O, key, 'amount').fill(before);
  }
  await field(O, 'water', 'name').fill('House rent'); await save(O);
  ck('rejected: duplicate name', /share the name/.test(await text(O, '#asErr')));
  await field(O, 'water', 'name').fill('<img src=x onerror=alert(1)>'); await save(O);
  await go(O, 'rent');
  ck('a name with HTML is shown as plain text', (await O.locator('#waterName img').count()) === 0 && (await text(O, '#waterName')).startsWith('<img'));

  console.log('== reset and persistence');
  await openSettings(O, 'fields');
  await O.click('[data-reset=rent]'); await O.click('[data-reset=water]'); await save(O);
  await go(O, 'rent');
  ck('reset restores name and amount', (await text(O, '#rentName')) === 'Rent' && /7,000\.00/.test(await text(O, '#rentAmount')));
  await O.reload(); await O.waitForSelector('#hhMembers', { state: 'attached' });
  ck('settings persist after reload', await until(O, () => document.querySelector('#colAfternoon').textContent === 'Lunch'));
  ck('no page errors', O.errs.length === 0 && R.errs.length === 0, [...O.errs, ...R.errs].join(' | '));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
