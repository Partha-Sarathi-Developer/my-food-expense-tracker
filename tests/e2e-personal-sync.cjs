// End-to-end test: your own bill columns and menu name are stored in Firebase (users/{uid}/billColumns, billAmounts,
// prefs), sync between your devices and stay private. Real app in Microsoft Edge against the LOCAL Firebase emulators,
// with the real firestore.rules. Nothing touches a real Firebase project.
//
// Needs: the site served at http://localhost:8765/, `npm i playwright-core`, Java 17+, and the emulators running.
// Run:  npm run test:personal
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

const RULES = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
// Rules from before these lists existed, as they are until version 9 is published.
const OLD_RULES = RULES.replace(/match \/(billColumns|billAmounts|prefs)\//g, 'match /unused_$1/');
async function loadRules(content) {
  const r = await fetch(`http://127.0.0.1:8181/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ content }] } }) });
  if (!r.ok) throw new Error('could not load rules: HTTP ' + r.status);
}
async function clearEmulators() {
  await fetch(`http://127.0.0.1:8181/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${P}/accounts`, { method: 'DELETE' });
}
const list = async (uid, name) => (await (await fetch(`${FS}/users/${uid}/${name}?pageSize=200`, { headers: ADMIN })).json()).documents || [];
const columnNames = async uid => (await list(uid, 'billColumns')).map(d => d.fields.name.stringValue).sort().join();
const amounts = async uid => (await list(uid, 'billAmounts')).map(d => Number(d.fields.paise.integerValue)).sort().join();
const storedName = async uid => { const d = (await list(uid, 'prefs'))[0]; return d ? d.fields.actName.stringValue : null; };
async function uidOf(email) {
  const r = await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${P}/accounts:batchGet?maxResults=100`, { headers: ADMIN });
  const j = await r.json(); const u = (j.users || []).find(x => x.email === email); return u ? u.localId : null;
}
const nextMonth = (() => { const d = new Date(), n = new Date(d.getFullYear(), d.getMonth() + 1, 1); return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0'); })();
const emulatorInit = () => { window.__HH_EMULATOR__ = { host: '127.0.0.1', firestorePort: 8181, authPort: 9099 }; };

async function device(b, errs, label) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 900 }, acceptDownloads: true }); await ctx.addInitScript(emulatorInit);
  const p = await ctx.newPage(); p.on('pageerror', e => errs.push(label + ': ' + e.message)); p.on('dialog', d => d.accept());
  await p.goto(URL + '?env=production'); await p.waitForSelector('.bt-table');
  return { ctx, p };
}
async function signIn(p, email, name) {
  await clickMenu(p, 'household'); await p.waitForSelector('#hhSignIn');
  const [pop] = await Promise.all([p.waitForEvent('popup'), p.click('#hhSignIn')]);
  await pop.waitForLoadState('domcontentloaded'); await pop.waitForTimeout(600);
  const existing = pop.getByText(email, { exact: false });
  if (await existing.count()) await existing.first().click();
  else { await pop.click('text=Add new account'); await pop.fill('#email-input', email); await pop.fill('#display-name-input', name); await pop.click('#sign-in'); }
  await p.waitForSelector('#hhHName, #hhMembers');
  await clickMenu(p, 'home');
}
async function addColumn(p, name, every = '') {
  await p.click('.bt-add'); await p.fill('.bt-dialog input[name=name]', name); await p.fill('.bt-dialog input[name=every]', every);
  await p.click('.bt-dialog button[type=submit]');
}
async function typeAmount(p, column, value) {
  await p.locator('.bt-table tbody tr:last-child .bt-cell[aria-label^="' + column + ',"]').click();
  await p.fill('.bt-dialog input[name=amount]', value); await p.click('.bt-dialog button[type=submit]');
}
const tableText = p => p.locator('.bt-table').textContent();
const shows = (p, text) => until(async () => (await tableText(p)).includes(text));
const actLink = p => p.locator('a.menu-link[href="#act"]').textContent();
async function rename(p, name) { await clickMenu(p, 'settings'); await p.fill('#psName', name); await p.click('#psForm button[type=submit]'); await clickMenu(p, 'home'); }

(async () => {
  await clearEmulators();
  await loadRules(RULES);
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const errs = [];

  console.log('== signed out, then sign in: what is on the device is uploaded');
  const { ctx: ctxA, p: A } = await device(b, errs, 'A');
  await addColumn(A, 'Maintenance', '500'); await rename(A, 'Airtel');
  await signIn(A, 'asha@example.com', 'Asha');
  const uid = await until(() => uidOf('asha@example.com'));
  ck('column stored in the account', !!(await until(async () => (await columnNames(uid)) === 'Maintenance')), await columnNames(uid));
  ck('menu name stored', !!(await until(async () => (await storedName(uid)) === 'Airtel')));

  console.log('== second device');
  const { p: B } = await device(b, errs, 'B');
  await signIn(B, 'asha@example.com', 'Asha');
  ck('column and amount arrive', !!(await shows(B, 'Maintenance')) && !!(await shows(B, '₹500.00')));
  ck('menu name arrives', !!(await until(async () => (await actLink(B)) === 'Airtel')), await actLink(B));
  await typeAmount(B, 'Maintenance', '625');
  ck('typed amount stored', !!(await until(async () => (await amounts(uid)) === '62500')), await amounts(uid));
  ck('LIVE: it reaches the first device', !!(await shows(A, '₹625.00')));
  await rename(A, 'Jio');
  ck('LIVE: a new menu name reaches the second', !!(await until(async () => (await actLink(B)) === 'Jio')), await actLink(B));

  console.log('== offline');
  await ctxA.setOffline(true); await sleep(500);
  await addColumn(A, 'Parking', '100');
  ck('shown on the device at once', (await tableText(A)).includes('Parking'));
  ck('not in the account yet', (await columnNames(uid)) === 'Maintenance');
  await ctxA.setOffline(false);
  ck('uploaded after reconnect', !!(await until(async () => (await columnNames(uid)) === 'Maintenance,Parking', 30000)), await columnNames(uid));
  ck('and reaches the second device', !!(await shows(B, 'Parking')));

  console.log('== a device that was away does not undo what another changed');
  const column = async () => (await list(uid, 'billColumns')).find(d => /Maintenance|Society/.test(d.fields.name.stringValue)).fields;
  const standing = async () => Object.values((await column()).every.mapValue.fields || {}).map(v => Number(v.integerValue)).sort((a, b) => a - b).join();
  await ctxA.setOffline(true); await sleep(500);
  await A.locator('.bt-table thead .bt-cell', { hasText: 'Maintenance' }).click();
  await A.fill('.bt-dialog input[name=name]', 'Society'); await A.click('.bt-dialog button[type=submit]');
  await B.selectOption('#month', nextMonth);
  await B.locator('.bt-table thead .bt-cell', { hasText: 'Maintenance' }).click();
  await B.fill('.bt-dialog input[name=every]', '700'); await B.click('.bt-dialog button[type=submit]');
  ck('the other device\'s new standing amount is stored', !!(await until(async () => (await standing()) === '50000,70000')), await standing());
  await ctxA.setOffline(false);
  ck('the rename arrives', !!(await until(async () => (await column()).name.stringValue === 'Society', 30000)));
  await sleep(1500);
  ck('and the amount set meanwhile is still there', (await standing()) === '50000,70000', await standing());
  ck('both devices show both', !!(await shows(B, 'Society')) && !!(await until(async () => { await A.selectOption('#month', nextMonth); return (await tableText(A)).includes('₹700.00'); })));

  console.log('== privacy');
  const { p: C } = await device(b, errs, 'C');
  await signIn(C, 'ravi@example.com', 'Ravi');
  await sleep(1500);
  ck('another account sees none of it', !/Maintenance|Parking/.test(await tableText(C)) && (await actLink(C)) === 'ACT Fibre');
  const { p: D } = await device(b, errs, 'D');
  await addColumn(D, 'Mine only', '10');
  await D.evaluate(() => localStorage.setItem('weekday_food_meals_sync_uid', 'someone-else'));
  await signIn(D, 'ravi@example.com', 'Ravi');
  const raviUid = await uidOf('ravi@example.com');
  ck('a device holding another account says it will not sync', !!(await until(async () => /not synced for this account/.test(await D.locator('#personalSync').textContent()))));
  await addColumn(D, 'Also mine', '10'); await sleep(1500);
  ck('and uploads nothing', (await list(raviUid, 'billColumns')).length === 0);

  console.log('== another account changes things while the page is still signing in');
  let open; const gate = new Promise(r => { open = r; });
  await D.context().route('**/firebase-auth.js', async route => { await gate; await route.continue(); });
  await D.reload({ waitUntil: 'commit' }); await D.waitForSelector('.bt-table');
  await addColumn(D, 'While loading', '10');
  open();
  await until(async () => /not synced for this account/.test(await D.locator('#personalSync').textContent()));
  const marks = await D.evaluate(() => [localStorage.getItem('tt_personal_dirty_v1') || '[]', localStorage.getItem('tt_personal_blocked_v1') || '[]']);
  const added = await D.evaluate(() => window.personal.columns().find(c => c.name === 'While loading').id);
  ck('it is held back, not left waiting for the device\'s owner', !marks[0].includes(added) && marks[1].includes(added), marks.join(' / '));

  console.log('== rules that are not published yet');
  await loadRules(OLD_RULES);
  const { p: E } = await device(b, errs, 'E');
  await signIn(E, 'dev@example.com', 'Dev');
  const devUid = await until(() => uidOf('dev@example.com'));
  ck('the page says the columns wait for the rules', !!(await until(async () => /database rules/.test(await E.locator('#personalSync').textContent()))), await E.locator('#personalSync').textContent());
  await addColumn(E, 'Gas', '300');
  ck('the column still works on the device', (await tableText(E)).includes('Gas'));
  await clickMenu(E, 'household'); await E.fill('#hhHName', 'Dev flat'); await E.click('#hhCreate'); await E.waitForSelector('#hhExport');
  const read = async () => { const [dl] = await Promise.all([E.waitForEvent('download'), E.click('#hhExport')]); return JSON.parse(fs.readFileSync(await dl.path(), 'utf8')); };
  ck('Download my data still works', Array.isArray((await read()).billColumns));
  await loadRules(RULES); await sleep(1000);
  await E.reload(); await E.waitForSelector('.menu-bar');
  ck('after publishing, the waiting column is uploaded', !!(await until(async () => (await columnNames(devUid)) === 'Gas', 30000)), await columnNames(devUid));

  console.log('== download and delete');
  await clickMenu(E, 'household'); await E.waitForSelector('#hhExport');
  const data = await read();
  ck('download includes your columns', data.billColumns.length === 1 && data.billColumns[0].name === 'Gas', JSON.stringify(data.billColumns));
  await E.click('#hhDeleteAcct'); await E.waitForSelector('#hhSignIn');
  ck('account and its columns are deleted', !!(await until(async () => !(await uidOf('dev@example.com')))) && (await list(devUid, 'billColumns')).length === 0);

  console.log('== sign up again on the same device and keep using a column');
  await signIn(E, 'dev@example.com', 'Dev');
  const newUid = await until(async () => { const id = await uidOf('dev@example.com'); return id && id !== devUid ? id : null; });
  await sleep(1500);
  ck('the deleted account\'s columns are not copied by themselves', (await list(newUid, 'billColumns')).length === 0);
  await typeAmount(E, 'Gas', '45');
  ck('using one takes it over, with its amounts', !!(await until(async () => (await columnNames(newUid)) === 'Gas' && (await amounts(newUid)) === '4500')), (await columnNames(newUid)) + ' / ' + await amounts(newUid));

  console.log('== health');
  ck('no JS errors', errs.length === 0, errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
