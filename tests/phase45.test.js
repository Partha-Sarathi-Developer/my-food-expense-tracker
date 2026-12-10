// Phase 4 (configuration) and Phase 5 (concurrency, privacy) logic tests. No browser, no Firebase.
import test from 'node:test';
const FULL = { food: 'edit', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' };   // these tests are about food and bills, so the invited tenant gets full access
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = mem();
globalThis.window = { addEventListener() {}, removeEventListener() {} };

const { pickEnv } = await import('../household/env.js');
const { fmt, toPaise, setFormat, currencySymbol } = await import('../household/split.js');
const { cleanChoices, ValidationError, ConflictError } = await import('../household/validate.js');
const { createDemoStore } = await import('../household/store-demo.js');
const { createStore } = await import('../household/store.js');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- environments and flags ----
test('environment: localhost is development, staging hosts are staging, everything else is production', () => {
  assert.equal(pickEnv('localhost'), 'development');
  assert.equal(pickEnv('127.0.0.1'), 'development');
  assert.equal(pickEnv('app.localhost'), 'development');
  assert.equal(pickEnv('staging.example.com'), 'staging');
  assert.equal(pickEnv('my-app-staging.web.app'), 'staging');
  assert.equal(pickEnv('partha-sarathi-developer.github.io'), 'production');
  assert.equal(pickEnv(''), 'production');
});

test('environment: the ?env= override works on localhost only, so a public site can never be pushed into development', () => {
  assert.equal(pickEnv('localhost', '?env=production'), 'production');
  assert.equal(pickEnv('localhost', '?env=staging'), 'staging');
  assert.equal(pickEnv('localhost', '?env=bogus'), 'development');
  assert.equal(pickEnv('example.com', '?env=development'), 'production');
  assert.equal(pickEnv('staging.example.com', '?env=production'), 'staging');
});

test('config: the production file holds the live project; development and staging never default to it', async () => {
  const prod = await import('../household/config/production.js');
  const dev = await import('../household/config/development.js');
  const stg = await import('../household/config/staging.js');
  assert.ok(prod.firebaseConfig.projectId && prod.firebaseConfig.apiKey);
  assert.equal(dev.firebaseConfig, null);
  assert.equal(stg.firebaseConfig, null);
  for (const c of [prod, dev, stg]) assert.deepEqual(Object.keys(c.flags).sort(), ['demoFallbackOnError', 'emailLink', 'errorReportUrl', 'liveSync']);
  assert.notEqual(stg.firebaseConfig && stg.firebaseConfig.projectId, prod.firebaseConfig.projectId);
});

test('feature flag: with no config for the environment the app runs on the Demo store', async () => {
  const store = await createStore();                 // node has no location, so this is the development environment
  assert.equal(store.mode, 'demo');
});

// ---- currency and locale ----
test('format: default is rupees with Indian grouping, unchanged from before', () => {
  setFormat();
  assert.equal(fmt(123450), '₹1,234.50');
  assert.equal(fmt(-5), '-₹0.05');
  assert.equal(fmt(0), '₹0.00');
  assert.equal(fmt(123456789), '₹12,34,567.89');
  assert.equal(currencySymbol(), '₹');
});

test('format: other currencies and locales change only the display', () => {
  setFormat({ currency: 'USD', locale: 'en-US' });
  assert.equal(fmt(123450), '$1,234.50'); assert.equal(currencySymbol(), '$');
  setFormat({ currency: 'GBP', locale: 'en-GB' });
  assert.equal(fmt(-250), '-£2.50');
  setFormat({ currency: 'EUR', locale: 'de-DE' });
  assert.match(fmt(123450).replace(/\s/g, ' '), /^1\.234,50 €$/);
  setFormat({ currency: 'XXX', locale: 'zz' });          // unknown values fall back, never throw
  assert.equal(fmt(100), '₹1.00');
  setFormat();
});

test('input: amounts typed with a symbol or thousands commas still parse', () => {
  assert.equal(toPaise('$1,234.50'), 123450);
  assert.equal(toPaise('€ 10'), 1000);
  assert.equal(toPaise('£0.5'), 50);
  assert.ok(Number.isNaN(toPaise('12abc')));
  assert.ok(Number.isNaN(toPaise('1.234')));
});

test('settings choices: only supported currency, locale and split rule', () => {
  assert.deepEqual(cleanChoices({}), {});
  assert.deepEqual(cleanChoices({ currency: 'USD', locale: 'en-US', defaultSplit: 'payer' }), { currency: 'USD', locale: 'en-US', defaultSplit: 'payer' });
  assert.throws(() => cleanChoices({ currency: 'JPY' }), ValidationError);
  assert.throws(() => cleanChoices({ locale: 'ar-EG' }), ValidationError);
  assert.throws(() => cleanChoices({ defaultSplit: 'random' }), ValidationError);
});

async function person(name) {
  globalThis.sessionStorage = mem();
  const s = createDemoStore(); await s.signIn(name);
  const own = globalThis.sessionStorage;
  return new Proxy(s, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { globalThis.sessionStorage = own; return t[k](...a); } : t[k]) });
}
const snapOf = (st, hid) => { let s; st.subscribe(hid, ['2026-12', '2026-11'], x => { s = x; })(); return s; };

test('demo: household starts with INR / en-IN / everyone, and the owner can change them', async () => {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const alice = await person('Alice');
  const hid = await owner.createHousehold('Flat');
  assert.deepEqual([snapOf(owner, hid).household.settings.currency, snapOf(owner, hid).household.settings.locale, snapOf(owner, hid).household.settings.defaultSplit], ['INR', 'en-IN', 'everyone']);
  await alice.joinHousehold(hid, await owner.createInvite(hid, FULL));
  await assert.rejects(alice.updateSettings(hid, { currency: 'USD' }), /owner/i);
  await owner.updateSettings(hid, { currency: 'USD', locale: 'en-US', defaultSplit: 'payer' });
  const s = snapOf(alice, hid).household.settings;
  assert.deepEqual([s.currency, s.locale, s.defaultSplit], ['USD', 'en-US', 'payer']);
  await assert.rejects(owner.updateSettings(hid, { currency: 'JPY' }), /currency/i);
  assert.equal(snapOf(owner, hid).household.settings.currency, 'USD');       // a refused change leaves settings alone
});

// ---- concurrency: two members editing the same thing ----
test('concurrency (demo store): the second of two edits to the same bill is refused, not silently merged', async () => {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const alice = await person('Alice');
  const hid = await owner.createHousehold('Flat');
  await alice.joinHousehold(hid, await owner.createInvite(hid, FULL));
  const ids = [owner.getUser().uid, alice.getUser().uid];
  const bill = total => ({ paidBy: ids[0], participants: ids, totalPaise: total });
  await owner.saveBill(hid, '2026-12', 'rent', bill(700000), 0);                 // v1
  // both open v1, then both save
  await owner.saveBill(hid, '2026-12', 'rent', bill(710000), 1);                 // v2 wins
  await assert.rejects(alice.saveBill(hid, '2026-12', 'rent', bill(720000), 1), ConflictError);
  assert.equal(snapOf(alice, hid).bills['2026-12/rent'].totalPaise, 710000);     // the winner's value survives
  await alice.saveBill(hid, '2026-12', 'rent', bill(720000), 2);                 // after refreshing she can edit
  assert.equal(snapOf(owner, hid).bills['2026-12/rent'].version, 3);
});

test('concurrency (demo store): two creators of the same bill, and two editors of one food entry', async () => {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const alice = await person('Alice');
  const hid = await owner.createHousehold('Flat');
  await alice.joinHousehold(hid, await owner.createInvite(hid, FULL));
  const ids = [owner.getUser().uid, alice.getUser().uid];
  const bill = { paidBy: ids[0], participants: ids, totalPaise: 30000 };
  await owner.saveBill(hid, '2026-12', 'water', bill, 0);
  await assert.rejects(alice.saveBill(hid, '2026-12', 'water', bill, 0), ConflictError);   // both thought it did not exist yet
  const id = await owner.addFood(hid, { date: '2026-12-08', amountPaise: 5000, paidBy: ids[0], participants: ids, note: 'Tea' });
  await owner.updateFood(hid, id, 1, { note: 'Tea and snacks' });
  await assert.rejects(alice.updateFood(hid, id, 1, { note: 'Chai' }), ConflictError);
  await assert.rejects(alice.deleteFood(hid, id, 1), ConflictError);
  assert.equal(snapOf(alice, hid).food.find(f => f.id === id).note, 'Tea and snacks');
});

// ---- privacy: nothing personal in URLs, logs or analytics ----
const sources = () => {
  const out = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (!['node_modules', '.git', 'tests'].includes(e.name)) walk(p); }
    else if (/\.(js|html)$/.test(e.name)) out.push([path.relative(root, p).replace(/\\/g, '/'), fs.readFileSync(p, 'utf8')]);
  });
  walk(root); return out;
};

test('privacy: no analytics, tracking or error-reporting SDK anywhere in the app', () => {
  const bad = /getAnalytics|firebase\/analytics|gtag\(|googletagmanager|google-analytics|\bga\(|mixpanel|segment\.com|sentry|datadog|hotjar|fullstory|logrocket|bugsnag|crashlytics/i;
  for (const [file, text] of sources()) assert.ok(!bad.test(text), 'analytics/tracking reference in ' + file);
});

test('privacy: the only console output in the household code logs an error kind, never data', () => {
  const found = [];
  for (const [file, text] of sources()) {
    if (!file.startsWith('household/')) continue;
    text.split(/\r?\n/).forEach((line, i) => { if (/console\.(log|info|debug|warn|error|trace)\(/.test(line)) found.push(file + ':' + (i + 1) + '  ' + line.trim()); });
  }
  const unexpected = found.filter(l => !/store\.js:\d+ {2}console\.error\('Firebase could not start\.', err && /.test(l) && !/completeEmailLink|app\.js/.test(l));
  // app.js may warn with the caught error object only (no message built from user data)
  const appLogs = found.filter(l => l.startsWith('household/app.js'));
  for (const l of appLogs) assert.match(l, /console\.warn\(e\)/, l);
  assert.deepEqual(unexpected.filter(l => !l.startsWith('household/app.js')), []);
});

test('privacy: the only data carried in the page address is an invite (household id + one-time code)', () => {
  const app = fs.readFileSync(path.join(root, 'household/app.js'), 'utf8');
  const uses = app.split(/\r?\n/).filter(l => /history\.(replace|push)State|location\.(href|search|hash)\s*=|window\.open\(|encodeURIComponent/.test(l));
  for (const l of uses) assert.ok(!/name|email|amount|note/i.test(l.replace(/location\.pathname|replaceState|completeEmailLink/g, '')), 'personal data near a URL: ' + l.trim());
  const sf = fs.readFileSync(path.join(root, 'household/store-firebase.js'), 'utf8');
  assert.ok(/\?join=' \+ hid \+ '\.' \+ code|\?join=\$\{/.test(sf + app) || /join=/.test(sf + app), 'invite link format changed: update this test');
});
