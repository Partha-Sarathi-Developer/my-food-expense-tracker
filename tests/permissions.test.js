// Unit tests for the access logic and for the Demo store's enforcement of it. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULES, LEVELS, DEFAULT_MODULES, PRESETS, isValidModules, normalizeModules, levelOf, can, visibleScreens, moduleOfBill } from '../household/permissions.js';

const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = mem();
globalThis.window = { addEventListener() {}, removeEventListener() {} };
const { createDemoStore } = await import('../household/store-demo.js');
const tenant = (modules, o = {}) => ({ role: 'member', status: 'active', ...(modules ? { modules } : {}), ...o });

test('defaults: a tenant with no settings sees the bills but not the owner food', () => {
  assert.equal(levelOf(tenant(), 'food'), 'off');
  for (const m of ['rent', 'water', 'electricity', 'internet']) assert.equal(levelOf(tenant(), m), 'edit');
  assert.deepEqual(visibleScreens(tenant()).sort(), ['act', 'electricity', 'home', 'household', 'other', 'rent'].sort());
});
test('owner: always full access, even with odd data', () => {
  const o = { role: 'owner', status: 'active', modules: { food: 'off' } };
  for (const m of MODULES) assert.equal(levelOf(o, m), 'edit');
  assert.ok(visibleScreens(o).includes('food'));
  assert.equal(levelOf(tenant(null, { role: 'member' }), 'food', true), 'edit');   // isOwner flag
});
test('levels: off hides, view reads, edit writes', () => {
  const t = tenant({ food: 'view', rent: 'off', water: 'edit' });
  assert.ok(can(t, 'food', 'view')); assert.ok(!can(t, 'food', 'edit'));
  assert.ok(!can(t, 'rent', 'view')); assert.ok(can(t, 'water', 'edit'));
});
test('removed, unknown or missing people have nothing', () => {
  assert.equal(levelOf(tenant(null, { status: 'removed' }), 'rent'), 'off');
  assert.equal(levelOf(null, 'rent'), 'off');
  assert.equal(levelOf(tenant(), 'secrets'), 'off');
});
test('garbage never widens access: bad levels and unknown keys fall back to defaults', () => {
  const n = normalizeModules({ food: 'admin', rent: 'EDIT', water: 5, electricity: null, internet: 'view', hack: 'edit' });
  assert.deepEqual(n, { ...DEFAULT_MODULES, internet: 'view' });
  assert.equal(levelOf(tenant({ food: 'root' }), 'food'), 'off');
});
test('validation mirrors the rules', () => {
  assert.ok(isValidModules({})); assert.ok(isValidModules(PRESETS.everything));
  assert.ok(!isValidModules(null)); assert.ok(!isValidModules('edit')); assert.ok(!isValidModules([]));
  assert.ok(!isValidModules({ food: 'all' })); assert.ok(!isValidModules({ admin: 'edit' }));
  LEVELS.forEach(l => assert.ok(isValidModules({ food: l })));
});
test('screens follow modules: rent screen needs rent or water; act follows internet', () => {
  const s = visibleScreens(tenant({ food: 'off', rent: 'off', water: 'view', electricity: 'off', internet: 'off' }));
  assert.ok(s.includes('rent') && !s.includes('electricity') && !s.includes('act') && !s.includes('food'));
  assert.equal(moduleOfBill('act'), 'internet'); assert.equal(moduleOfBill('rent'), 'rent');
});

// ---- Demo store enforcement (same behaviour as the rules)
const person = async name => {
  globalThis.sessionStorage = mem(); const s = createDemoStore(); await s.signIn(name); const own = globalThis.sessionStorage;
  return new Proxy(s, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { globalThis.sessionStorage = own; return t[k](...a); } : t[k]) });
};
const snapOf = (p, hid) => { let s; p.subscribe(hid, ['2026-12'], x => { s = x; })(); return s; };
async function house(mods) {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const ravi = await person('Ravi'); const hid = await owner.createHousehold('Flat');
  await ravi.joinHousehold(hid, await owner.createInvite(hid, mods));
  await owner.addFood(hid, { date: '2026-12-08', amountPaise: 9000, paidBy: owner.getUser().uid, participants: [owner.getUser().uid], note: 'Owner rice' });
  await owner.saveBill(hid, '2026-12', 'rent', { totalPaise: 700000, paidBy: owner.getUser().uid, participants: [owner.getUser().uid, ravi.getUser().uid] }, 0);
  await owner.saveBill(hid, '2026-12', 'electricity', { totalPaise: 120000, prevReading: 1, currReading: 151, ratePaise: 800, paidBy: owner.getUser().uid, participants: [owner.getUser().uid] }, 0);
  return { owner, ravi, hid };
}

test('demo: a tenant invited without modules sees no food and cannot add any, but sees and edits bills', async () => {
  const { owner, ravi, hid } = await house();
  const s = snapOf(ravi, hid);
  assert.equal(s.food.length, 0);
  assert.ok(s.bills['2026-12/rent']);
  await assert.rejects(ravi.addFood(hid, { date: '2026-12-09', amountPaise: 1000, paidBy: ravi.getUser().uid, participants: [ravi.getUser().uid] }), /access/i);
  await assert.doesNotReject(ravi.saveBill(hid, '2026-12', 'water', { totalPaise: 30000, paidBy: ravi.getUser().uid, participants: [ravi.getUser().uid] }, 0));
  assert.equal(snapOf(owner, hid).food.length, 1);                      // the owner still sees their food
});
test('demo: invite modules are copied to the tenant and cannot be changed by the tenant', async () => {
  const { owner, ravi, hid } = await house({ ...PRESETS['view-only'] });
  const mine = snapOf(ravi, hid).members.find(m => m.uid === ravi.getUser().uid);
  assert.deepEqual(mine.modules, PRESETS['view-only']);
  await assert.rejects(ravi.setMemberModules(hid, ravi.getUser().uid, PRESETS.everything), /owner/i);
  await assert.rejects(ravi.createInvite(hid, PRESETS.everything), /owner/i);
  await assert.rejects(ravi.saveBill(hid, '2026-12', 'rent', { totalPaise: 1, paidBy: ravi.getUser().uid, participants: [ravi.getUser().uid] }, 1), /view|access/i);
});
test('demo: the owner changes access live; electricity off hides only that bill', async () => {
  const { owner, ravi, hid } = await house(PRESETS['bills-only']);
  assert.ok(snapOf(ravi, hid).bills['2026-12/electricity']);
  await owner.setMemberModules(hid, ravi.getUser().uid, { ...PRESETS['bills-only'], electricity: 'off' });
  const s = snapOf(ravi, hid);
  assert.ok(!s.bills['2026-12/electricity'] && s.bills['2026-12/rent']);
  await assert.rejects(ravi.saveBill(hid, '2026-12', 'electricity', { totalPaise: 1, prevReading: 1, currReading: 2, ratePaise: 1, paidBy: ravi.getUser().uid, participants: [ravi.getUser().uid] }, 1), /access/i);
  await owner.setMemberModules(hid, ravi.getUser().uid, { ...PRESETS['bills-only'], food: 'view' });
  assert.equal(snapOf(ravi, hid).food.length, 1);                         // view: can read the owner food
  await assert.rejects(ravi.addFood(hid, { date: '2026-12-09', amountPaise: 1000, paidBy: ravi.getUser().uid, participants: [ravi.getUser().uid] }), /view|access/i);
});
test('demo: owner cannot set own access or an invalid map, and cannot touch removed members', async () => {
  const { owner, ravi, hid } = await house();
  await assert.rejects(owner.setMemberModules(hid, owner.getUser().uid, PRESETS.everything), /always has full/i);
  await assert.rejects(owner.setMemberModules(hid, ravi.getUser().uid, { food: 'admin' }), /invalid/i);
  await assert.rejects(owner.createInvite(hid, { nope: 'edit' }), /invalid/i);
  await owner.removeMember(hid, ravi.getUser().uid);
  await assert.rejects(owner.setMemberModules(hid, ravi.getUser().uid, PRESETS.everything), /active tenant/i);
});
test('demo: ownership transfer gives the new owner full access', async () => {
  const { owner, ravi, hid } = await house();
  await owner.transferOwnership(hid, ravi.getUser().uid);
  assert.equal(snapOf(ravi, hid).food.length, 1);
  assert.equal(snapOf(owner, hid).food.length, 0);                        // the old owner is now a tenant with defaults
});
