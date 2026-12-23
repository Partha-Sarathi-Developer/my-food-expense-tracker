// Owner settings: validation, effective-from amounts, and the Demo store's enforcement. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { MENU_IDS, menuOn, amountFor, parseRupees, cleanLabels, cleanAmounts, cleanMenu } from '../household/appsettings.js';
import { visibleScreens } from '../household/permissions.js';

const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = mem(); globalThis.sessionStorage = mem();
globalThis.window = { addEventListener() {}, removeEventListener() {} };
const { createDemoStore } = await import('../household/store-demo.js');

test('switching one menu off leaves every other menu alone', () => {
  const owner = { role: 'owner', status: 'active' };
  const all = visibleScreens(owner, true);
  for (const id of MENU_IDS) {
    const shown = visibleScreens(owner, true, { menus: { [id]: false } });
    assert.deepEqual(shown, all.filter(s => s !== id), id);
  }
  assert.ok(all.includes('settings'));
  assert.ok(!visibleScreens({ role: 'member', status: 'active' }, false).includes('settings'));
  assert.ok(menuOn(undefined, 'food') && menuOn({ menus: {} }, 'food'));
});
test('amounts apply from their month and never change earlier months', () => {
  const app = { rates: { '2026-03': { rent: 800000 }, '2026-06': { water: 40000 } } };
  assert.equal(amountFor(app, '2026-02', 'rent'), null);
  assert.equal(amountFor(app, '2026-03', 'rent'), 800000);
  assert.equal(amountFor(app, '2026-12', 'rent'), 800000);
  assert.equal(amountFor(app, '2026-12', 'water'), 40000);
  assert.equal(amountFor(app, '2026-05', 'water'), null);
});
test('type and range checks', () => {
  assert.equal(parseRupees('7000.50', 'rent'), 700050);
  assert.equal(parseRupees('0', 'afternoon'), 0);
  for (const [t, k] of [['', 'rent'], ['-1', 'rent'], ['abc', 'rent'], ['1.234', 'rent'], ['1000001', 'rent'], ['70.5', 'afternoon'], ['0', 'electricityRate'], ['101', 'electricityRate'], ['1e3', 'water']]) assert.throws(() => parseRupees(t, k), undefined, t + ' ' + k);
  assert.throws(() => cleanAmounts({ bogus: 1 }));
  assert.throws(() => cleanAmounts({ rent: 1.5 }));
  assert.throws(() => cleanMenu('settings', false));
  assert.throws(() => cleanMenu('food', 'no'));
  assert.deepEqual(cleanLabels({ rent: '  House rent ', water: 'Water charge', evening: '' }), { rent: 'House rent' });
  assert.throws(() => cleanLabels({ rent: 'x'.repeat(41) }));
  assert.throws(() => cleanLabels({ rent: 'Water charge' }), /share the name/);
});
test('demo store: owner only, version conflicts, and a switched-off menu refuses writes', async () => {
  const s = createDemoStore(); await s.signIn('Owner');
  const hid = await s.createHousehold('Home', 'Owner');
  const code = await s.createInvite(hid);
  const bill = { totalPaise: 100, paidBy: null, participants: [] };
  await s.saveFields(hid, '2026-12', { rent: 'House rent' }, { rent: 800000 }, 0);
  await assert.rejects(s.saveFields(hid, '2026-12', {}, {}, 0), e => e.code === 'conflict');
  await s.setMenuEnabled(hid, 'rent', false);
  let snap; s.subscribe(hid, ['2026-12'], x => { snap = x; });
  assert.equal(snap.app.menus.rent, false);
  assert.equal(snap.app.labels.rent, 'House rent');
  assert.equal(snap.app.rates['2026-12'].rent, 800000);
  const me = snap.members[0].uid;
  await assert.rejects(s.saveBill(hid, '2026-12', 'rent', { ...bill, paidBy: me, participants: [me] }, 0), /switched this menu off/);
  await assert.rejects(s.saveBill(hid, '2026-12', 'water', { ...bill, paidBy: me, participants: [me] }, 0), /switched this menu off/);
  await s.saveBill(hid, '2026-12', 'act', { quarterPaise: 100, cycleMonths: 3, paidBy: me, participants: [me] }, 0);

  globalThis.sessionStorage = mem();
  const t = createDemoStore(); await t.signIn('Tenant'); await t.joinHousehold(hid, code, 'Tenant');
  await assert.rejects(t.setMenuEnabled(hid, 'rent', true), /Only the owner/);
  await assert.rejects(t.saveFields(hid, '2026-12', {}, { rent: 1 }, 2), /Only the owner/);
});
