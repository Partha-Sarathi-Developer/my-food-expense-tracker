// Regression tests for the household bug fixes, in Demo mode (the Firebase config is intercepted, so no live project is touched).
// Each section uses its own browser context, so its own Demo database. Slow or unanswered server writes are imitated by
// patching store-demo.js on its way to the page. Needs Edge + playwright-core and the site at http://localhost:8765/.
// Run: node tests/e2e-fixes-household.cjs [section ...]   (BASE=http://127.0.0.1:PORT/ to point at another server)
const { chromium } = require('playwright-core');
const { clickMenu } = require('./menu-helper.cjs');
const URL = process.env.BASE || 'http://localhost:8765/';
const only = process.argv.slice(2);
let pass = 0, fail = 0;
const ck = (n, ok, x = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + String(x).replace(/\s+/g, ' ').slice(0, 200) : '')); ok ? pass++ : fail++; };
const NOCFG = r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' });
const until = async (p, fn, arg, ms = 4000) => { try { await p.waitForFunction(fn, arg, { timeout: ms }); return true; } catch (e) { return false; } };
const text = (p, sel) => p.locator(sel).first().textContent();
const value = (p, sel) => p.inputValue(sel);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const db = p => p.evaluate(() => JSON.parse(localStorage.getItem('household_demo_db_v1')));
const house = async p => Object.values((await db(p)).households)[0];
const liveFood = async p => Object.values((await house(p)).food).filter(f => !f.deleted);
const uidOf = async (p, name) => Object.values((await house(p)).members).find(m => m.displayName === name).uid;

// Imitations of a slow or offline server, switched on per page through window.__hh. The write is applied locally first
// (as Firestore does) and only the promise is held back.
const HOOKS = [
  ['audit(h, \'food.add\', id); save(db); notify(); return id;',
    'audit(h, \'food.add\', id); save(db); notify(); if (window.__hh && window.__hh.addFood) await window.__hh.addFood; return id;'],
  ['audit(h, \'bill.save\', key); save(db); notify();',
    'audit(h, \'bill.save\', key); save(db); notify(); if (window.__hh && window.__hh.saveBill) await window.__hh.saveBill;'],
  ['async createHousehold(name) {', 'async createHousehold(name) { if (window.__hh && window.__hh.create) await window.__hh.create;'],
  ['async getMyHouseholdId() {', 'async getMyHouseholdId() { if (localStorage.getItem(\'__hhReadFails\')) throw new Error(\'You appear to be offline. Try again when connected.\');'],
];
async function patchStore(route, extra = []) {
  const res = await route.fetch(); let body = await res.text();
  for (const [from, to] of [...HOOKS, ...extra]) {
    if (!body.includes(from)) throw new Error('store-demo.js changed, update the test hook: ' + from);
    body = body.replace(from, to);
  }
  await route.fulfill({ response: res, body });
}

let browser;
async function context(o = {}) {
  const ctx = await browser.newContext({ viewport: o.viewport || { width: 420, height: 900 } });
  ctx.errs = [];
  await ctx.route('**/household/firebase-config.js', NOCFG);
  await ctx.route('**/household/store-demo.js', r => patchStore(r, o.patch));
  return ctx;
}
async function page(ctx) {
  const p = await ctx.newPage(); p.on('pageerror', e => ctx.errs.push(e.message)); p.on('dialog', d => d.accept());
  p.setDefaultTimeout(5000);
  return p;
}
async function signIn(ctx, name, link) {
  const p = await page(ctx); await p.goto(link || URL + '#household');
  await p.fill('#hhName', name); await p.click('#hhSignIn'); return p;
}
async function owner(ctx, name = 'Olive', hname = 'Flat 4B') {
  const p = await signIn(ctx, name);
  await p.fill('#hhHName', hname); await p.click('#hhCreate'); await p.waitForSelector('#hhMembers');
  return p;
}
async function invite(o, preset = 'everything') {
  const before = await o.locator('#hhInviteLink').count() ? await o.inputValue('#hhInviteLink') : '';
  await o.selectOption('#hhInvitePreset', preset); await o.click('#hhAddRoommate');
  await o.waitForFunction(b => { const i = document.querySelector('#hhInviteLink'); return i && i.value !== b; }, before);
  return o.inputValue('#hhInviteLink');
}
async function tenant(ctx, o, name, preset) {
  const p = await signIn(ctx, name, await invite(o, preset));
  await p.click('#hhAcceptJoin'); await p.waitForSelector('#hhMembers');
  await o.waitForFunction(n => document.querySelector('#hhMembers').textContent.includes(n), name);
  return p;
}
async function addFood(p, amount, note) {
  await p.fill('#fAmount', amount); await p.fill('#fNote', note || ''); await p.click('#fSave');
}
const foodRow = (p, note) => p.locator('#foodList li', { hasText: note });
const toastText = p => p.evaluate(() => { const t = document.querySelector('#hhToast'); return t && !t.hidden ? t.textContent : ''; });
const clearToast = p => p.evaluate(() => { const t = document.querySelector('#hhToast'); if (t) { t.textContent = ''; t.hidden = true; } });
const openSummary = async (p, id) => { if (!(await p.locator(id + '[open]').count())) await p.click(id + ' summary'); };
const rent = '.hh-bill[data-cat=rent]';
const elec = n => `.hh-bill[data-cat=electricity] [data-f=${n}]`;

const SECTIONS = {
  async xss() {
    console.log('== owner-set names are text, never HTML');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    await openSummary(o, '#hhSettings'); await o.fill('#hhsProvider', '<img src=x onerror=window.__pwn=1>'); await o.click('#hhsSave');
    await sleep(300); await r.goto(URL + '#household'); await o.reload(); await r.reload();
    await o.waitForSelector('#hhMembers'); await r.waitForSelector('#hhMembers'); await sleep(400);
    ck('provider name does not run on the owner page', (await o.evaluate(() => window.__pwn)) === undefined);
    ck('provider name does not run on the roommate page', (await r.evaluate(() => window.__pwn)) === undefined);
    ck('it is shown as plain text', (await r.locator('#bh-act img').count()) === 0 && (await text(r, '#bh-act')).startsWith('<img'));
  },

  async commas() {
    console.log('== comma decimals');
    const ctx = await context(); const o = await owner(ctx);
    await openSummary(o, '#hhSettings'); await o.selectOption('#hhsCurrency', 'EUR'); await o.selectOption('#hhsLocale', 'de-DE'); await o.click('#hhsSave');
    await until(o, () => document.querySelector('#foodTotal').textContent.includes('€'));
    await addFood(o, '12,50', 'Bread'); await sleep(200);
    ck('12,50 is saved as twelve and a half', (await liveFood(o))[0].amountPaise === 1250, (await liveFood(o))[0].amountPaise);
    await o.click('#tab-bills'); await o.fill('.hh-bill[data-cat=water] [data-f=total]', '300,75');
    ck('water bill 300,75 previews 300,75', /^300,75\s*€$/.test(await text(o, '.hh-bill[data-cat=water] [data-f=amount]')), await text(o, '.hh-bill[data-cat=water] [data-f=amount]'));
  },

  async editState() {
    console.log('== an edit never survives the form being rebuilt');
    const ctx = await context(); const o = await owner(ctx);
    await addFood(o, '500', 'gas cylinder');
    await foodRow(o, 'gas cylinder').locator('[data-edit]').click();
    await o.click('#hhNewHH'); await o.click('#hhBack'); await o.waitForSelector('#fAmount');
    ck('after Back the form offers Add', (await text(o, '#fSave')) === 'Add food expense');
    await addFood(o, '20', 'coffee'); await sleep(200);
    const notes = (await liveFood(o)).map(f => f.note).sort();
    ck('the old entry is not overwritten', notes.join() === 'coffee,gas cylinder', notes);
    const r = await tenant(ctx, o, 'Ravi');
    await foodRow(o, 'coffee').locator('[data-edit]').click(); await o.fill('#fDate', '');
    await addFood(r, '30', 'fuel'); await until(o, () => document.querySelector('#foodList').textContent.includes('fuel'));
    ck('a remote change keeps the edit in progress', (await text(o, '#fSave')) === 'Update food expense' && (await value(o, '#fNote')) === 'coffee');
    await o.click('#fCancel'); await addFood(o, '40', 'salt'); await sleep(200);
    ck('cancel then add creates a new entry', (await liveFood(o)).length === 4, (await liveFood(o)).map(f => f.note));
  },

  async conflict() {
    console.log('== a conflicting edit cannot turn into a duplicate');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    await addFood(r, '50', 'Milk'); await until(o, () => document.querySelector('#foodList').textContent.includes('Milk'));
    await foodRow(o, 'Milk').locator('[data-edit]').click(); await o.fill('#fAmount', '55');
    await foodRow(r, 'Milk').locator('[data-edit]').click(); await r.fill('#fAmount', '60'); await r.click('#fSave'); await sleep(200);
    await o.click('#fSave');
    ck('the owner is told about the conflict', /changed by someone else/.test(await text(o, '#fErr')), await text(o, '#fErr'));
    ck('the form goes back to Add', (await text(o, '#fSave')) === 'Add food expense' && (await o.locator('#fCancel').isHidden()));
    await o.click('#fSave'); await sleep(200);
    ck('pressing again adds nothing', (await liveFood(o)).length === 1, (await liveFood(o)).map(f => f.amountPaise));
  },

  async defaultSplit() {
    console.log('== people who cannot see Food are not ticked by default');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi', 'bills-only');
    const ravi = await uidOf(o, 'Ravi'); const box = `#fPeople input[type=checkbox][value="${ravi}"]`;
    ck('Ravi is listed but unticked', (await o.locator(box).count()) === 1 && !(await o.isChecked(box)));
    ck('and labelled', /cannot see Food/.test(await text(o, '#fPeople')));
    await addFood(o, '100', 'private lunch'); await sleep(200);
    ck('a new expense is split 1 way', (await liveFood(o))[0].participants.length === 1);
    await openSummary(o, '#hhAccess');
    const food = 'fieldset.hh-access select[data-mod=food]';
    await o.selectOption(food, 'view');
    ck('giving Food access ticks Ravi', await until(o, s => document.querySelector(s).checked, box));
    await o.selectOption(food, 'off');
    ck('taking it away unticks Ravi', await until(o, s => !document.querySelector(s).checked, box));
    await o.check(box); await addFood(r, '1', 'x').catch(() => {});
    await o.fill('#fNote', 'manual'); await o.fill('#fAmount', '10'); await o.click('#fSave'); await sleep(200);
    ck('ticking him by hand still works', (await liveFood(o)).find(f => f.note === 'manual').participants.length === 2);
  },

  async formerPayer() {
    console.log('== a payer who left stays the payer of saved records');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    const olive = await uidOf(o, 'Olive'), ravi = await uidOf(o, 'Ravi');
    await o.selectOption('#fPaidBy', ravi); await o.uncheck(`#fPeople input[type=checkbox][value="${ravi}"]`); await addFood(o, '300', 'shared');
    await o.click('#tab-bills'); await o.selectOption(rent + ' [data-f=paid]', ravi); await o.click(rent + ' [data-f=save]');
    await o.click('#tab-food'); await o.selectOption('#fPaidBy', ravi); await o.fill('#fAmount', '5');
    await o.locator('[data-remove]').click();
    await until(o, () => document.querySelectorAll('#hhMembers li').length === 1);
    ck('an unsaved new entry moves to the current person', (await value(o, '#fPaidBy')) === olive);
    await foodRow(o, 'shared').locator('[data-edit]').click();
    ck('editing keeps the former payer selected', (await value(o, '#fPaidBy')) === ravi);
    await o.fill('#fNote', 'shared, note only'); await o.click('#fSave'); await sleep(200);
    ck('a note-only update leaves the payer alone', (await liveFood(o)).find(f => f.amountPaise === 30000).paidBy === ravi);
    ck('the saved rent card still shows the former payer', (await value(o, rent + ' [data-f=paid]')) === ravi);
  },

  async weights() {
    console.log('== share weights outside 1 to 20 are refused, not replaced by 1');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    const ravi = await uidOf(o, 'Ravi');
    for (const bad of ['0', '25', '1.5']) {
      await o.fill(`#fPeople input[data-w="${ravi}"]`, bad); await addFood(o, '100', 'w' + bad); await sleep(150);
      ck('food with weight ' + bad + ' is refused with a message', /whole numbers from 1 to 20/.test(await text(o, '#fErr')) && (await liveFood(o)).length === 0, await text(o, '#fErr'));
      await o.fill('#fAmount', '');
    }
    await o.click('#tab-bills'); await o.fill(`${rent} input[data-w="${ravi}"]`, '0');
    ck('the bill preview does not show an equal split', /whole numbers from 1 to 20/.test(await text(o, rent + ' [data-f=shares]')), await text(o, rent + ' [data-f=shares]'));
    await o.click(rent + ' [data-f=save]'); await sleep(200);
    ck('the bill is not saved', Object.keys((await house(o)).bills).length === 0);
    await o.click('#tab-food'); await o.fill(`#fPeople input[data-w="${ravi}"]`, '3'); await addFood(o, '100', 'ok'); await sleep(200);
    ck('a valid weight still saves', (await liveFood(o))[0].weights[ravi] === 3);
  },

  async setupScreen() {
    console.log('== "Add another household" is not thrown away by live updates');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    await o.click('#hhNewHH'); await o.fill('#hhHName', 'Half typed'); await o.fill('#hhCode', 'abc.def');
    await addFood(r, '30', 'fuel'); await sleep(400);
    ck('a roommate adding food leaves the form alone', (await o.locator('#hhHName').count()) === 1 && (await value(o, '#hhHName')) === 'Half typed');
    const next = await o.evaluate(() => { const s = document.querySelector('#month'); const i = s.selectedIndex; s.selectedIndex = i + 1; s.onchange(); return i; });
    await sleep(400);
    ck('changing the month leaves the form alone', (await o.locator('#hhHName').count()) === 1 && (await value(o, '#hhCode')) === 'abc.def');
    await o.evaluate(i => { const s = document.querySelector('#month'); s.selectedIndex = i; s.onchange(); }, next); await sleep(200);
    await o.click('#hhBack'); await o.waitForSelector('#hhMembers');
    await openSummary(o, '#hhAccess');
    ck('the Access panel is filled again after Back', (await o.locator('fieldset.hh-access').count()) === 1);
    ck('people are ticked after Back', (await o.locator('#fPeople input[type=checkbox]:checked').count()) === 2);
    await o.click('#hhNewHH'); await o.fill('#hhHName', 'Office'); await o.click('#hhCreate');
    ck('creating from that screen opens the new household', await until(o, () => { const h = document.querySelector('#hhName2'); return h && h.textContent === 'Office'; }));
  },

  async pendingWrite() {
    console.log('== a write the server has not answered does not freeze the form');
    const ctx = await context(); const o = await owner(ctx);
    await o.evaluate(() => { window.__hh = { addFood: new Promise((res, rej) => { window.__ack = res; window.__nack = rej; }) }; });
    await addFood(o, '40', 'eggs');
    ck('the form is handed back within a few seconds', await until(o, () => document.querySelector('#fAmount').value === '', null, 5000));
    ck('and says the entry is waiting to sync', /will sync/.test(await toastText(o)), await toastText(o));
    await addFood(o, '90', 'rice'); await sleep(3200);
    ck('the next entry is accepted too', (await liveFood(o)).length === 2, (await liveFood(o)).map(f => f.note));
    await o.evaluate(() => window.__nack(new Error('This month is locked.'))); await sleep(200);
    const notice = await o.evaluate(() => { const n = document.querySelector('#accessNotice'); return n && !n.hidden ? n.textContent : ''; });
    ck('a later refusal is reported with the amount', /40\.00|90\.00/.test(notice) && /locked/.test(notice), notice);
    await o.evaluate(() => { window.__hh = { saveBill: new Promise(res => { window.__billAck = res; }) }; });
    await o.click('#tab-bills'); await o.click(rent + ' [data-f=save]');
    ck('the button being saved is disabled', await o.isDisabled(rent + ' [data-f=save]'));
    ck('other bill buttons stay usable', !(await o.isDisabled('.hh-bill[data-cat=water] [data-f=save]')));
    await o.click('.hh-bill[data-cat=water] [data-f=save]'); await sleep(200);
    ck('a second card saves while the first is in flight', Object.keys((await house(o)).bills).length === 2, Object.keys((await house(o)).bills));
    await o.evaluate(() => window.__billAck()); await sleep(200);
    ck('the button comes back', !(await o.isDisabled(rent + ' [data-f=save]')));
  },

  async doubleClick() {
    console.log('== one household per Create');
    const ctx = await context(); const o = await signIn(ctx, 'Olive'); await o.waitForSelector('#hhHName');
    await o.evaluate(() => { window.__hh = { create: new Promise(res => setTimeout(res, 800)) }; });
    await o.fill('#hhHName', 'Flat 4B'); await o.click('#hhCreate'); await sleep(150);
    ck('the button is disabled while the request runs', await o.isDisabled('#hhCreate'));
    await o.click('#hhCreate', { force: true }); await sleep(1600);
    ck('exactly one household exists', Object.keys((await db(o)).households).length === 1, Object.keys((await db(o)).households).length);
  },

  async staleSettings() {
    console.log('== an old settings form does not undo newer values');
    const ctx = await context(); const a = await owner(ctx);
    const b = await signIn(ctx, 'Olive'); await b.waitForSelector('#hhMembers');
    await openSummary(a, '#hhSettings'); await openSummary(b, '#hhSettings');
    await b.fill('#hhsProvider', 'Typed, not saved');
    await a.fill('#hhsRate', '11'); await a.fill('#hhsName', 'Flat 9'); await a.click('#hhsSave'); await sleep(300);
    ck('untouched boxes follow the other device', (await value(b, '#hhsRate')) === '11' && (await value(b, '#hhsName')) === 'Flat 9');
    ck('a box being edited keeps what was typed', (await value(b, '#hhsProvider')) === 'Typed, not saved');
    await b.selectOption('#hhsSplit', 'payer'); await b.click('#hhsSave'); await sleep(300);
    const h = await house(a);
    ck('saving one choice leaves the rest', h.name === 'Flat 9' && h.settings.electricityRatePaise === 1100 && h.settings.defaultSplit === 'payer', JSON.stringify(h.settings) + h.name);
    await a.click('#hhsSave'); await sleep(200);
    ck('pressing Save with nothing changed changes nothing', (await house(a)).settings.defaultSplit === 'payer');
  },

  async formerOwner() {
    console.log('== the former owner loses the invite controls');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    ck('invite link is there before', (await o.locator('#hhInviteLink').count()) === 1);
    await o.locator('[data-owner]').click();
    await until(o, () => document.querySelector('#hhRole').textContent === 'Member'); await sleep(200);
    ck('Add roommate and the old link are gone', (await o.locator('#hhAddRoommate').count()) === 0 && (await o.locator('#hhInviteLink').count()) === 0);
    ck('the new owner has them', await until(r, () => !!document.querySelector('#hhAddRoommate')));
    await r.locator('[data-owner]').click();
    ck('they come back with ownership', await until(o, () => !!document.querySelector('#hhAddRoommate')));
  },

  async billSettings() {
    console.log('== unsaved bill cards follow the household settings');
    const ctx = await context(); const o = await owner(ctx);
    await addFood(o, '10', 'seed'); await o.click('#tab-bills'); await o.click(rent + ' [data-f=save]'); await sleep(200);
    await openSummary(o, '#hhSettings');
    await o.fill('#hhsRate', '10'); await o.fill('#hhsCycle', '6'); await o.selectOption('#hhsCurrency', 'USD'); await o.click('#hhsSave'); await sleep(300);
    ck('electricity card uses the new rate', (await value(o, elec('rate'))) === '10', await value(o, elec('rate')));
    ck('internet card uses the new cycle', (await value(o, '.hh-bill[data-cat=act] [data-f=cycle]')) === '6');
    ck('shares of the saved rent use the new currency', (await text(o, rent + ' [data-f=shares]')).includes('$'), await text(o, rent + ' [data-f=shares]'));
    await clickMenu(o, 'settings'); await o.click('[data-as=fields]');
    await o.fill('fieldset[data-key=electricityRate] [data-part=amount]', '9'); await o.click('#asFields button[type=submit]'); await sleep(300);
    await clickMenu(o, 'household'); await openSummary(o, '#hhSettings');
    ck('Household settings say which rate is in force', /\$9\.00/.test(await o.locator('#hhSettings').textContent()));
  },

  async previousReading() {
    console.log('== last month\'s reading fills in when it arrives late');
    const ctx = await context(); const a = await owner(ctx);
    const b = await signIn(ctx, 'Olive'); await b.waitForSelector('#hhMembers');
    await a.click('#tab-bills'); await b.click('#tab-bills');
    const cur = await a.inputValue('#month');
    const [y, m] = cur.split('-').map(Number); const d = new Date(y, m - 2, 1);
    const prev = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const month = (p, v) => p.evaluate(v => { const s = document.querySelector('#month'); if (![...s.options].some(o => o.value === v)) s.add(new Option(v, v), 0); s.value = v; s.onchange(); }, v);
    await month(b, prev); await sleep(300);
    await b.fill(elec('prev'), '100'); await b.fill(elec('curr'), '250'); await b.click(elec('save')); await sleep(300);
    ck('previous reading appears on the untouched card', (await value(a, elec('prev'))) === '250', await value(a, elec('prev')));
    await a.fill(elec('curr'), '400');
    await b.fill(elec('curr'), '260'); await b.click(elec('save')); await sleep(300);
    ck('a card being typed in is left alone', (await value(a, elec('curr'))) === '400');
    const c = await signIn(await context(), 'Olive'); await c.waitForSelector('#hhHName'); await c.fill('#hhHName', 'x'); await c.click('#hhCreate'); await c.waitForSelector('#hhMembers');
    const c2 = await signIn(c.context(), 'Olive'); await c2.waitForSelector('#hhMembers');
    await c.click('#tab-bills'); await c2.click('#tab-bills'); await c.fill(elec('curr'), '90');
    await month(c2, prev); await sleep(300); await c2.fill(elec('prev'), '10'); await c2.fill(elec('curr'), '55'); await c2.click(elec('save')); await sleep(300);
    ck('only the empty previous box is filled on a card with typing', (await value(c, elec('prev'))) === '55' && (await value(c, elec('curr'))) === '90', await value(c, elec('prev')));
  },

  async ownerSettings() {
    console.log('== Settings keeps typed values across tabs and months');
    const ctx = await context(); const o = await owner(ctx);
    await clickMenu(o, 'settings'); await o.click('[data-as=fields]');
    const amt = 'fieldset[data-key=rent] [data-part=amount]', name = 'fieldset[data-key=rent] [data-part=name]';
    await o.fill(amt, '9500'); await o.fill(name, 'House Rent');
    await o.click('[data-as=menus]'); await o.click('[data-as=fields]');
    ck('kept across a tab round trip', (await value(o, amt)) === '9500' && (await value(o, name)) === 'House Rent');
    const next = await o.evaluate(() => { const [y, m] = document.querySelector('#asMonth').value.split('-').map(Number); const d = new Date(y, m, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); });
    await o.fill('#asMonth', next); await sleep(200);
    ck('kept across a month change', (await value(o, amt)) === '9500' && (await value(o, name)) === 'House Rent', await value(o, amt));
    await o.click('[data-as=menus]'); await o.locator('[data-menu=other]').click(); await sleep(300);
    ck('a switch is usable again after saving', !(await o.isDisabled('[data-menu=other]')) && !(await o.isChecked('[data-menu=other]')));
    ck('the confirmation is visible on Settings', await o.locator('#hhToast').isVisible() && /switched off/.test(await toastText(o)));
    await o.click('[data-as=fields]'); await o.click('#asFields button[type=submit]'); await sleep(400);
    const h = await house(o);
    ck('one Save stores the typed values (no false conflict)', h.rates && h.rates[next] && h.rates[next].rent === 950000 && h.app.labels.rent === 'House Rent', (await text(o, '#asErr')) + JSON.stringify(h.rates));
  },

  async settle() {
    console.log('== switching a menu off does not change who owes whom');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    await addFood(o, '300', 'shared food');
    await o.click('#tab-bills'); await o.click('.hh-bill[data-cat=act] [data-f=save]'); await sleep(200);
    const who = () => o.locator('#panel-settle .hh-card').first().textContent();
    await o.click('#tab-settle'); const before = await who(); const total = await text(o, '#billsTotal');
    await clickMenu(o, 'settings'); await o.locator('[data-menu=food]').uncheck(); await sleep(200); await o.locator('[data-menu=act]').uncheck(); await sleep(200);
    await clickMenu(o, 'household'); await o.click('#tab-settle');
    ck('the same payments are shown', (await who()) === before, before + ' -> ' + (await who()));
    ck('and the switched-off sections are named', /switched off/.test(await text(o, '#panel-settle')) && /Food/.test(await text(o, '#panel-settle')), await text(o, '#panel-settle'));
    ck('the Home Bills total counts only the cards shown', (await text(o, '#billsTotal')) !== total && /₹0\.00/.test(await text(o, '#billsTotal')), await text(o, '#billsTotal'));
  },

  async toasts() {
    console.log('== notices are visible above everything, and only for real changes');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    await addFood(r, '30', 'fuel');
    await r.click('#tab-bills'); await r.click(rent + ' [data-f=save]');
    await until(o, () => /Room Rent/.test(document.querySelector('#hhToast').textContent));
    await clearToast(o);
    const move = d => o.evaluate(d => { const s = document.querySelector('#month'); s.selectedIndex += d; s.onchange(); }, d);
    await move(1); await sleep(300); await move(-1); await sleep(300);
    ck('switching months announces nothing', (await toastText(o)) === '', await toastText(o));
    await addFood(o, '10', 'mine'); await o.click('#menuButton'); await sleep(300);
    ck('the toast sits above the open menu', await o.evaluate(() => { const t = document.querySelector('#hhToast'); const b = t.getBoundingClientRect(); t.style.pointerEvents = 'auto'; const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); t.style.pointerEvents = ''; return !t.hidden && b.width > 0 && top === t; }));
    ck('and never takes a tap meant for the button under it', await o.evaluate(() => getComputedStyle(document.querySelector('#hhToast')).pointerEvents === 'none'));
  },

  async partialSnapshots() {
    console.log('== the first partial snapshots of a live store announce nothing');
    for (const marked of [true, false]) {
      // A store that, like Firestore, delivers the household first and the entries a moment later.
      const patch = [['const sub = { run }; subs.add(sub); run();',
        'const sub = { run }; subs.add(sub); let first = true; const real = cb; cb = s => { if (!s || !first) return real(s); first = false; real({ ...s, food: [], bills: {}, ' + (marked ? 'ready: false' : '') + ' }); setTimeout(() => real(' + (marked ? '{ ...s, ready: true }' : 's') + '), 300); }; run();']];
      if (!marked) patch.push(['mode: \'demo\',', 'mode: \'firebase\',']);
      const ctx = await context(); const o = await owner(ctx); await addFood(o, '120', 'old entry'); await sleep(200);
      const ctx2 = await context({ patch });
      const state = await o.evaluate(() => ({ db: localStorage.getItem('household_demo_db_v1'), user: sessionStorage.getItem('household_demo_user_v1') }));
      const other = JSON.parse(state.db); const hh = Object.values(other.households)[0];
      Object.values(hh.food)[0].createdBy = 'u_someone'; hh.members.u_someone = { uid: 'u_someone', displayName: 'Ravi', role: 'member', status: 'active' };
      await ctx2.addInitScript(s => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('household_demo_db_v1', s.db); sessionStorage.setItem('household_demo_user_v1', s.user); sessionStorage.setItem('seeded', '1'); } }, { db: JSON.stringify(other), user: state.user });
      const p = await page(ctx2); await p.goto(URL + '#household');
      await until(p, () => /old entry/.test((document.querySelector('#foodList') || {}).textContent || '')); await sleep(200);
      ck((marked ? 'store marks readiness' : 'live store without a marker') + ': nothing announced on load', (await toastText(p)) === '', await toastText(p));
      if (!marked) await sleep(3500);
      await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('household_demo_db_v1')); const h = Object.values(d.households)[0]; h.food.f_new = { ...Object.values(h.food)[0], amountPaise: 700, createdBy: 'u_someone' }; localStorage.setItem('household_demo_db_v1', JSON.stringify(d)); window.dispatchEvent(new StorageEvent('storage', { key: 'household_demo_db_v1' })); });
      await sleep(200);
      ck((marked ? 'store marks readiness' : 'live store without a marker') + ': a later addition is announced', /Ravi added food/.test(await toastText(p)), await toastText(p));
    }
  },

  async payerRule() {
    console.log('== "only the payer": the tick follows Paid by');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    const olive = await uidOf(o, 'Olive'), ravi = await uidOf(o, 'Ravi');
    await openSummary(o, '#hhSettings'); await o.selectOption('#hhsSplit', 'payer'); await o.click('#hhsSave'); await sleep(200);
    await addFood(o, '1', 'reset the form'); await sleep(200);
    const ticked = sel => o.locator(sel + ' input[type=checkbox]:checked').evaluateAll(els => els.map(e => e.value).join());
    await o.selectOption('#fPaidBy', ravi);
    ck('food: ticked person follows the payer', (await ticked('#fPeople')) === ravi, await ticked('#fPeople'));
    await o.check(`#fPeople input[type=checkbox][value="${olive}"]`); await o.selectOption('#fPaidBy', olive);
    ck('food: hand-made ticks are not changed', (await ticked('#fPeople')).split(',').length === 2);
    await o.click('#tab-bills'); await o.selectOption(rent + ' [data-f=paid]', ravi);
    ck('unsaved bill card follows the payer', (await ticked(rent)) === ravi);
    await o.click(rent + ' [data-f=save]'); await sleep(200);
    await o.selectOption(rent + ' [data-f=paid]', olive);
    ck('a saved bill keeps its split', (await ticked(rent)) === ravi);
  },

  async phone() {
    console.log('== phone widths');
    for (const width of [320, 360, 390]) {
      const ctx = await context({ viewport: { width, height: 800 } });
      const o = await owner(ctx, 'Asha', 'Flat'); const r = await tenant(ctx, o, 'Balasubramanian'); const k = await tenant(ctx, o, 'Kiran Kumar');
      await o.click('#tab-bills'); await o.fill(rent + ' [data-f=total]', '999999'); await o.click(rent + ' [data-f=save]');
      await o.click('#tab-food'); await addFood(o, '850', 'food'); await sleep(200);
      const overflow = () => o.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const names = await o.locator('#hhMembers .grow').evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().width)));
      ck(width + 'px: roommate names get room', names.every(w => w >= 110), names);
      const w = await o.locator('#fPeople input[data-w]').first().evaluate(e => ({ w: e.clientWidth, h: e.clientHeight }));
      ck(width + 'px: the weight number is visible', w.w >= 40 && w.h >= 30, JSON.stringify(w));
      for (const tab of ['food', 'bills', 'settle']) {
        await o.click('#tab-' + tab); await sleep(100);
        const cut = await o.locator('#panel-' + tab + ' .hh-table td').evaluateAll(tds => tds.filter(td => { const c = td.closest('.hh-card, .hh-panel').getBoundingClientRect(); return td.getBoundingClientRect().right > c.right + 1; }).length);
        ck(width + 'px: ' + tab + ' tab fits, no table cell cut off', (await overflow()) <= 0 && cut === 0, 'overflow=' + (await overflow()) + ' cut=' + cut);
        if (tab === 'bills') ck(width + 'px: bill cards stay inside the panel', await o.locator('.hh-bill').evaluateAll(els => els.every(e => e.getBoundingClientRect().right <= e.closest('.hh-panel').getBoundingClientRect().right + 0.5)));
      }
    }
    const ctx = await context({ viewport: { width: 390, height: 800 } });
    const o = await owner(ctx, 'A', 'W'.repeat(60)); await sleep(200);
    ck('a long unbroken household name does not widen the page', (await o.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, await o.evaluate(() => document.documentElement.scrollWidth));
  },

  async focus() {
    console.log('== keyboard focus stays put');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    const active = () => o.evaluate(() => { const a = document.activeElement; return a.tagName + ' ' + (a.id || [...a.attributes].filter(x => x.name.startsWith('data-')).map(x => x.name + '=' + x.value).join(' ')); });
    await openSummary(o, '#hhAccess');
    const food = o.locator('fieldset.hh-access select[data-mod=food]');
    await food.focus(); await food.selectOption('view'); await sleep(200);
    ck('access select keeps focus after saving', /SELECT data-mod=food/.test(await active()), await active());
    await o.locator('[data-remove]').focus(); await addFood(r, '1', 'x').catch(() => {});
    await r.click('#tab-bills'); await r.click(rent + ' [data-f=save]'); await sleep(300);
    ck('a remote update does not drop focus on a member button', /data-remove/.test(await active()), await active());
    await o.locator('#hhNewHH').focus(); await r.click('.hh-bill[data-cat=water] [data-f=save]'); await sleep(300);
    ck('nor on the household switcher row', /hhNewHH/.test(await active()), await active());
    await o.locator('#hhLockBtn').focus(); await o.keyboard.press('Enter'); await sleep(300);
    ck('lock button keeps focus', /hhLockBtn/.test(await active()), await active());
    await clickMenu(o, 'settings');
    await o.locator('[data-menu=other]').focus(); await o.keyboard.press('Space'); await sleep(300);
    ck('menu switch keeps focus', /data-menu=other/.test(await active()), await active());
    await o.locator('[data-as=fields]').focus(); await o.keyboard.press('Enter'); await sleep(100);
    ck('settings tab keeps focus', /data-as=fields/.test(await active()), await active());
  },

  async removed() {
    console.log('== after being removed or leaving');
    let ctx = await context(); let o = await owner(ctx); let r = await tenant(ctx, o, 'Ravi');
    await r.goto('about:blank'); await o.locator('[data-remove]').click(); await sleep(200);
    await r.goto(URL + '#household');
    ck('opening the app later shows setup with the reason, not Loading', await until(r, () => !!document.querySelector('#hhHName') && /no longer a member/.test(document.querySelector('#hhErr').textContent)));

    const link = await invite(o);
    await r.goto(link);
    ck('a fresh invite link shows the join screen', await until(r, () => !!document.querySelector('#hhAcceptJoin')), await text(r, '#household'));
    await r.click('#hhAcceptJoin'); await r.waitForSelector('#hhMembers');
    ck('and joining works again', (await text(r, '#hhName2')) === 'Flat 4B');

    ctx = await context(); o = await owner(ctx); r = await tenant(ctx, o, 'Ravi');
    await r.click('#hhNewHH'); await r.fill('#hhHName', 'Ravi home'); await r.click('#hhCreate');
    await until(r, () => !!document.querySelector('#hhSwitch')); await r.selectOption('#hhSwitch', { label: 'Flat 4B' });
    await until(r, () => document.querySelector('#hhName2') && document.querySelector('#hhName2').textContent === 'Flat 4B');
    await o.locator('[data-remove]').click();
    ck('a person with another household is moved to it', await until(r, () => document.querySelector('#hhName2') && document.querySelector('#hhName2').textContent === 'Ravi home'), await text(r, '#household'));

    ctx = await context(); o = await owner(ctx); r = await tenant(ctx, o, 'Ravi');
    await r.click('#hhNewHH'); await r.fill('#hhHName', 'typing'); await o.locator('[data-remove]').click(); await sleep(400);
    ck('removal while adding a household keeps the typed form and says why', (await value(r, '#hhHName')) === 'typing' && /no longer a member/.test(await text(r, '#hhErr')) && (await r.locator('#hhBack').count()) === 0);

    ctx = await context(); o = await owner(ctx); r = await tenant(ctx, o, 'Ravi');
    await r.click('#hhLeave');
    ck('leaving shows setup with the reason', await until(r, () => !!document.querySelector('#hhHName') && /no longer a member/.test(document.querySelector('#hhErr').textContent)), await text(r, '#household'));
    await r.reload();
    ck('and reopening the app does not stick on Loading', await until(r, () => !!document.querySelector('#hhHName')), await text(r, '#household'));
  },

  async readFailure() {
    console.log('== a failed account read is not "you have no household"');
    const ctx = await context(); const o = await owner(ctx);
    await o.evaluate(() => localStorage.setItem('__hhReadFails', '1')); await o.reload();
    ck('shows the error with Retry and Sign out', await until(o, () => !!document.querySelector('#hhRetry') && !!document.querySelector('#hhSignOut') && !document.querySelector('#hhCreate')), await text(o, '#household'));
    await o.evaluate(() => localStorage.removeItem('__hhReadFails')); await o.click('#hhRetry');
    ck('Retry opens the household', await until(o, () => !!document.querySelector('#hhMembers')));
  },

  async signedOutBadge() {
    console.log('== the status badge when signed out');
    const ctx = await context({ patch: [['mode: \'demo\',', 'mode: \'live-stub\',']] });
    const p = await page(ctx); await p.goto(URL + '#household'); await p.waitForSelector('#hhSignIn'); await sleep(300);
    ck('does not claim to be connecting', (await text(p, '#hhStatus')) === 'Signed out', await text(p, '#hhStatus'));
  },

  async oddNames() {
    console.log('== a display name that is not text does not break the member list');
    const ctx = await context(); const o = await owner(ctx); const r = await tenant(ctx, o, 'Ravi');
    await o.evaluate(() => { const d = JSON.parse(localStorage.getItem('household_demo_db_v1')); Object.values(Object.values(d.households)[0].members).find(m => m.displayName === 'Ravi').displayName = 12345; localStorage.setItem('household_demo_db_v1', JSON.stringify(d)); });
    await o.reload(); await o.waitForSelector('#hhMembers'); await sleep(300);
    ck('members and Remove buttons are shown', (await o.locator('#hhMembers li').count()) === 2 && (await o.locator('[data-remove]').count()) === 1);
  },

  async wording() {
    console.log('== the Access panel does not promise that standard amounts are secret');
    const ctx = await context(); const o = await owner(ctx);
    const t = await o.locator('#hhAccess .hh-note').first().textContent();
    ck('says standard amounts can be read by every member', /every member/i.test(t) && /amounts/i.test(t), t);
  },
};

(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const [name, run] of Object.entries(SECTIONS)) {
    if (only.length && !only.includes(name)) continue;
    const before = browser.contexts().length;
    try { await run(); }
    catch (e) { ck(name + ' ran to the end', false); console.log(e.message.split('\n').slice(0, 8).join('\n')); }
    const opened = browser.contexts().slice(before);
    const errs = opened.flatMap(c => c.errs || []);
    ck(name + ': no page errors', errs.length === 0, errs.join(' | '));
    for (const c of opened) await c.close();
  }
  await browser.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
