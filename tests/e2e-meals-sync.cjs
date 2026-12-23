// End-to-end test: personal meal ticks are stored in Firebase (users/{uid}/meals/{date}) and sync between devices.
// Runs the real app (household/store-firebase.js + meals-sync.js) in Microsoft Edge against the LOCAL Firebase emulators,
// with the real firestore.rules. Nothing touches a real Firebase project.
//
// Needs: the site served at http://localhost:8765/, `npm i playwright-core`, Java 17+, and the emulators running:
//   npx firebase emulators:start --only auth,firestore --project roomate-expenses-3f5b4
// Run:  node tests/e2e-meals-sync.cjs
const { chromium } = require('playwright-core');
const { clickMenu } = require('./menu-helper.cjs');

const URL = 'http://localhost:8765/';
const P = 'roomate-expenses-3f5b4';
const FS = `http://127.0.0.1:8181/v1/projects/${P}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };           // emulator-only admin bypass, for reading what was stored

let pass = 0, fail = 0;
const ck = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { /* retry */ } await sleep(250); } return false; }

async function clearEmulators() {
  await fetch(`http://127.0.0.1:8181/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${P}/accounts`, { method: 'DELETE' });
}
async function storedMeals(uid) {
  const r = await fetch(`${FS}/users/${uid}/meals?pageSize=200`, { headers: ADMIN }); const j = await r.json(); const out = {};
  (j.documents || []).forEach(d => { const f = d.fields; out[d.name.split('/').pop()] = { a: f.afternoon.booleanValue, e: f.evening.booleanValue, month: f.month.stringValue, date: f.date.stringValue, keys: Object.keys(f).sort().join(',') }; });
  return out;
}
async function uidOf(email) {
  const r = await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${P}/accounts:batchGet?maxResults=100`, { headers: ADMIN });
  const j = await r.json(); const u = (j.users || []).find(x => x.email === email); return u ? u.localId : null;
}
const key = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const monday = (() => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; })();
const dayKey = i => { const d = new Date(monday); d.setDate(d.getDate() + i); return key(d); };   // 0 = Mon .. 4 = Fri
// Week-view tick boxes in DOM order: Mon aft 0, Mon eve 1, Tue aft 2, Tue eve 3, Wed aft 4, Wed eve 5, Thu aft 6, Thu eve 7, Fri aft 8, Fri eve 9
const box = (p, i) => p.locator('#weekView .wk-row:not(.header) input').nth(i);
const chipText = p => p.locator('#mealSync').innerText();

async function newPage(ctx, errs, name) {
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(name + ': ' + e.message));
  await p.goto(URL + '?env=production#food'); await p.waitForSelector('#weekView .wk-row');
  return p;
}
async function signIn(p, email, name) {
  await clickMenu(p, 'household'); await p.waitForSelector('#hhSignIn');
  const [pop] = await Promise.all([p.waitForEvent('popup'), p.click('#hhSignIn')]);
  await pop.waitForLoadState('domcontentloaded');
  const existing = pop.getByText(email, { exact: false });
  await pop.waitForTimeout(600);
  if (await existing.count()) await existing.first().click();
  else { await pop.click('text=Add new account'); await pop.fill('#email-input', email); await pop.fill('#display-name-input', name); await pop.click('#sign-in'); }
  await clickMenu(p, 'food');
}
const emulatorInit = () => { window.__HH_EMULATOR__ = { host: '127.0.0.1', firestorePort: 8181, authPort: 9099 }; };

(async () => {
  await clearEmulators();
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const errs = [];

  console.log('== signed out: ticks stay on the device only');
  const ctxA = await b.newContext({ viewport: { width: 390, height: 900 } }); await ctxA.addInitScript(emulatorInit);
  const A = await newPage(ctxA, errs, 'A');
  ck('chip says saved on this device', /on this device/i.test(await chipText(A)), await chipText(A));
  await box(A, 1).check();                                                  // Monday evening, while signed out
  ck('tick saved locally', await A.evaluate(() => JSON.stringify(store).includes('"evening":true')));

  console.log('== sign in: existing local tick is uploaded, new ticks are stored in Firebase');
  await signIn(A, 'asha@example.com', 'Asha');
  ck('chip reaches "Synced to your account"', !!(await until(async () => /Synced to your account/.test(await chipText(A)))), await chipText(A));
  const uidA = await until(() => uidOf('asha@example.com'));
  ck('account exists in the auth emulator', !!uidA);
  const monDoc = await until(async () => (await storedMeals(uidA))[dayKey(0)]);
  ck('Monday evening tick made while signed out was uploaded', !!monDoc && monDoc.e === true && monDoc.a === false, JSON.stringify(monDoc));

  await box(A, 2).check();                                                  // Tuesday afternoon, while signed in
  const tue = await until(async () => { const m = (await storedMeals(uidA))[dayKey(1)]; return m && m.a === true ? m : null; });
  ck('Tuesday afternoon tick is stored in Firebase', !!tue, JSON.stringify(tue));
  ck('stored document has exactly date, month, afternoon, evening, updatedAt', !!tue && tue.keys === 'afternoon,date,evening,month,updatedAt', tue && tue.keys);
  ck('stored date and month are correct', !!tue && tue.date === dayKey(1) && tue.month === dayKey(1).slice(0, 7));

  await box(A, 2).uncheck();
  const tue2 = await until(async () => { const m = (await storedMeals(uidA))[dayKey(1)]; return m && m.a === false ? m : null; });
  ck('unticking writes false (document kept, not deleted)', !!tue2, JSON.stringify(tue2));
  ck('only days that were ticked exist (no junk documents)', Object.keys(await storedMeals(uidA)).sort().join() === [dayKey(0), dayKey(1)].join());

  console.log('== second device, same account: data arrives and stays in sync live');
  const ctxB = await b.newContext({ viewport: { width: 390, height: 900 } }); await ctxB.addInitScript(emulatorInit);
  const B = await newPage(ctxB, errs, 'B');
  ck('fresh device starts empty', !(await box(B, 1).isChecked()));
  await signIn(B, 'asha@example.com', 'Asha');
  ck('device B shows Monday evening from the account', !!(await until(() => box(B, 1).isChecked())));
  ck('device B chip says synced', !!(await until(async () => /Synced to your account/.test(await chipText(B)))), await chipText(B));
  await box(B, 5).check();                                                  // Wednesday evening on B
  ck('LIVE: tick on B appears on A without reload', !!(await until(() => box(A, 5).isChecked())));
  await box(A, 1).uncheck();                                                // untick Monday evening on A
  ck('LIVE: untick on A reaches B without reload', !!(await until(async () => !(await box(B, 1).isChecked()))));
  ck('monthly table on B matches the week view', await B.evaluate(k => { const m = store[k.slice(0, 7)] || {}; return !!(m[k] && m[k].evening === true); }, dayKey(2)));

  console.log('== offline: tick is queued and reaches Firebase after reconnect');
  await ctxB.setOffline(true); await sleep(500);
  await box(B, 6).check();                                                  // Thursday afternoon while offline
  ck('offline tick saved on the device', await B.evaluate(() => JSON.stringify(store).includes('"afternoon":true')));
  ck('not in Firebase yet', !((await storedMeals(uidA))[dayKey(3)]));
  await ctxB.setOffline(false);
  const thu = await until(async () => { const m = (await storedMeals(uidA))[dayKey(3)]; return m && m.a === true ? m : null; }, 30000);
  ck('after reconnect the offline tick is stored in Firebase', !!thu, JSON.stringify(thu));

  console.log('== a different account on the same browser never gets this device\'s ticks');
  const ctxC = await b.newContext({ viewport: { width: 390, height: 900 } }); await ctxC.addInitScript(emulatorInit);
  const C = await newPage(ctxC, errs, 'C');
  await box(C, 8).check();                                                  // Friday afternoon, signed out
  await C.evaluate(() => localStorage.setItem('weekday_food_meals_sync_uid', 'someone-else'));
  await signIn(C, 'ravi@example.com', 'Ravi');
  ck('sync is paused with a clear message', !!(await until(async () => /sync is paused/i.test(await chipText(C)))), await chipText(C));
  const uidC = await until(() => uidOf('ravi@example.com'));
  await sleep(1500);
  ck('nothing was uploaded for the other account', Object.keys(await storedMeals(uidC)).length === 0);
  ck('Asha\'s data is untouched by that', Object.keys(await storedMeals(uidA)).sort().join() === [dayKey(0), dayKey(1), dayKey(2), dayKey(3)].join());

  console.log('== health');
  ck('no JS errors', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
