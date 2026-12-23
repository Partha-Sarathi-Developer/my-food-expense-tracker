// End-to-end test: personal meal ticks are stored in Firebase (users/{uid}/meals/{date}) and sync between devices.
// Runs the real app (household/store-firebase.js + meals-sync.js) in Microsoft Edge against the LOCAL Firebase emulators,
// with the real firestore.rules. Nothing touches a real Firebase project.
//
// Needs: the site served at http://localhost:8765/, `npm i playwright-core`, Java 17+, and the emulators running:
//   npx firebase emulators:start --only auth,firestore --project roomate-expenses-3f5b4
// Run:  node tests/e2e-meals-sync.cjs
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const { clickMenu } = require('./menu-helper.cjs');

const URL = 'http://localhost:8765/';
const P = 'roomate-expenses-3f5b4';
const FS = `http://127.0.0.1:8181/v1/projects/${P}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };           // emulator-only admin bypass, for reading what was stored

let pass = 0, fail = 0;
const ck = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { /* retry */ } await sleep(250); } return false; }

// Set RULES_FILE to run against other rules, e.g. the ones still published while a new version waits to be.
const RULES = fs.readFileSync(process.env.RULES_FILE || path.join(__dirname, '..', 'firestore.rules'), 'utf8');
async function loadRules(content) {
  const r = await fetch(`http://127.0.0.1:8181/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ content }] } }) });
  if (!r.ok) throw new Error('could not load rules: HTTP ' + r.status);
}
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
const synced = p => until(async () => /Synced to your account/.test(await chipText(p)));
const dirtyDays = p => p.evaluate(() => JSON.parse(localStorage.getItem('tt_meals_dirty_v1') || '[]'));
const stored = async (uid, i) => (await storedMeals(uid))[dayKey(i)] || null;
const storedIs = (uid, i, meal, value) => until(async () => { const m = await stored(uid, i); return !!m && m[meal] === value; });
async function signOut(p) { await clickMenu(p, 'household'); await p.click('#hhSignOut'); await p.waitForSelector('#hhSignIn'); await clickMenu(p, 'food'); }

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
  await loadRules(RULES);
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

  console.log('== a second device that was closed does not bring back a meal unticked elsewhere');
  ck('both devices show Wednesday evening', (await box(A, 5).isChecked()) && (await box(B, 5).isChecked()));
  await B.close();
  await box(A, 5).uncheck();
  ck('untick on A is stored', !!(await storedIs(uidA, 2, 'e', false)));
  let B2 = await newPage(ctxB, errs, 'B');
  ck('reopened B shows it unticked', !!(await synced(B2)) && !!(await until(async () => !(await box(B2, 5).isChecked()))), await chipText(B2));
  await sleep(1500);
  ck('reopened B did not tick it again in the account', (await stored(uidA, 2)).e === false);
  await A.reload(); await A.waitForSelector('#weekView .wk-row');
  ck('A still shows it unticked after a reload', !!(await synced(A)) && !(await box(A, 5).isChecked()));

  console.log('== unticked while the account cannot be reached: the untick wins after reconnect');
  const unreachable = /127\.0\.0\.1:8181/;
  await ctxB.route(unreachable, r => r.abort());
  await B2.reload(); await B2.waitForSelector('#weekView .wk-row');
  ck('the device still shows Thursday afternoon ticked', await box(B2, 6).isChecked());
  await box(B2, 6).uncheck();
  await sleep(1500);
  ck('account not changed yet', (await stored(uidA, 3)).a === true);
  await ctxB.unroute(unreachable);
  ck('after reconnect the account has it unticked', !!(await until(async () => (await stored(uidA, 3)).a === false, 90000)));
  ck('and the box stays unticked', !!(await synced(B2)) && !(await box(B2, 6).isChecked()), await chipText(B2));
  ck('nothing is left waiting to be sent', !!(await until(async () => (await dirtyDays(B2)).length === 0)), JSON.stringify(await dirtyDays(B2)));

  console.log('== unticked while signed out: sent at the next sign-in');
  await box(A, 0).check();
  ck('Monday afternoon stored', !!(await storedIs(uidA, 0, 'a', true)));
  await signOut(A);
  await box(A, 0).uncheck();
  await signIn(A, 'asha@example.com', 'Asha');
  ck('the signed-out untick reaches the account', !!(await storedIs(uidA, 0, 'a', false)) && !(await box(A, 0).isChecked()));

  console.log('== the account refuses a change (for example rules that are not published yet)');
  await box(A, 7).check();                                                  // Thursday evening, accepted
  ck('Thursday evening stored', !!(await storedIs(uidA, 3, 'e', true)));
  ck('chip synced', !!(await synced(A)));
  await loadRules(RULES.replace('&& mealsAllowed(uid)', '&& false'));
  await sleep(1000);
  await box(A, 7).uncheck();                                                // a change to a stored day, which gets rolled back
  await box(A, 9).check();                                                  // and a day the account has never seen
  const refused = p => until(async () => /Could not sync your meals/.test(await chipText(p)));
  ck('chip reports the refusal', !!(await refused(A)), await chipText(A));
  await sleep(2000);
  ck('the local untick and tick both stay', !(await box(A, 7).isChecked()) && (await box(A, 9).isChecked()));
  ck('chip still does not claim to be synced', /Could not sync/.test(await chipText(A)), await chipText(A));
  ck('both days wait to be sent', (await dirtyDays(A)).sort().join() === [dayKey(3), dayKey(4)].join(), JSON.stringify(await dirtyDays(A)));
  await A.reload(); await A.waitForSelector('#weekView .wk-row');
  ck('a reload keeps them too', !!(await refused(A)) && !(await box(A, 7).isChecked()) && (await box(A, 9).isChecked()));
  await loadRules(RULES);
  await sleep(1000);
  await box(A, 2).check();                                                  // the next change that works retries the rest
  ck('after the account accepts changes again, all of them arrive', !!(await storedIs(uidA, 3, 'e', false)) && !!(await storedIs(uidA, 4, 'e', true)) && !!(await storedIs(uidA, 1, 'a', true)));
  ck('chip synced again, nothing waiting', !!(await synced(A)) && !!(await until(async () => (await dirtyDays(A)).length === 0)), await chipText(A));

  console.log('== ticks made by another account on the same browser never reach the first one');
  await signOut(A);
  await signIn(A, 'bala@example.com', 'Bala');
  ck('sync paused for the second account', !!(await until(async () => /sync is paused/i.test(await chipText(A)))));
  await box(A, 3).check();                                                  // Tuesday evening: the account has this day
  await A.click('#weekView [aria-label="Next week"]');
  await box(A, 0).check();                                                  // next Monday: the account has never seen it
  await signOut(A);
  await signIn(A, 'asha@example.com', 'Asha');
  ck('first account is synced again', !!(await synced(A)), await chipText(A));
  await sleep(2000);
  ck('the other person\'s ticks were not uploaded', (await stored(uidA, 1)).e === false && !(await stored(uidA, 7)), JSON.stringify([await stored(uidA, 1), await stored(uidA, 7)]));
  await box(A, 1).check();                                                  // the first account changes that day itself
  ck('a day the first account changes itself syncs again', !!(await storedIs(uidA, 7, 'e', true)));

  console.log('== delete the account, then sign up again on the same device');
  const ctxE = await b.newContext({ viewport: { width: 390, height: 900 } }); await ctxE.addInitScript(emulatorInit);
  const E = await newPage(ctxE, errs, 'E'); E.on('dialog', d => d.accept());
  await signIn(E, 'dev@example.com', 'Dev');
  await clickMenu(E, 'household'); await E.fill('#hhHName', 'Dev flat'); await E.click('#hhCreate'); await E.waitForSelector('#hhMembers');
  const oldUid = await until(() => uidOf('dev@example.com'));
  await clickMenu(E, 'food'); await box(E, 1).check();
  ck('tick stored for the first account', !!(await storedIs(oldUid, 0, 'e', true)));
  await clickMenu(E, 'household'); await E.click('#hhDeleteAcct'); await E.waitForSelector('#hhSignIn');
  ck('account and its ticks are deleted', !(await uidOf('dev@example.com')) && Object.keys(await storedMeals(oldUid)).length === 0);
  await signIn(E, 'dev@example.com', 'Dev');
  const newUid = await until(async () => { const id = await uidOf('dev@example.com'); return id && id !== oldUid ? id : null; });
  ck('sync is not paused for the new account', !!(await synced(E)), await chipText(E));
  await box(E, 3).check();
  ck('the new account stores new ticks', !!(await storedIs(newUid, 1, 'e', true)));
  ck('but not the ticks of the deleted account', !(await stored(newUid, 0)), JSON.stringify(await storedMeals(newUid)));

  console.log('== health');
  ck('no JS errors', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
