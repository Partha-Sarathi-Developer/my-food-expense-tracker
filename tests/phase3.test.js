// Phase 3 logic: unequal split weights, month lock, household settings, household switcher (Demo store).
import test from 'node:test';
const FULL = { food: 'edit', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' };   // these tests are about food and bills, so the invited tenant gets full access
import assert from 'node:assert/strict';

const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = mem();
globalThis.window = { addEventListener() {}, removeEventListener() {} };

const { cleanFood, cleanBill, cleanWeights, ValidationError } = await import('../household/validate.js');
const { splitPaise, ledger } = await import('../household/split.js');
const { createDemoStore } = await import('../household/store-demo.js');

// ---- weights ----
test('weights: equal weights are dropped, uneven ones kept', () => {
  assert.equal(cleanWeights(undefined, ['a', 'b']), undefined);
  assert.equal(cleanWeights({ a: 1, b: 1 }, ['a', 'b']), undefined);
  assert.deepEqual(cleanWeights({ a: 2 }, ['a', 'b']), { a: 2, b: 1 });
  assert.deepEqual(cleanWeights({ a: 2, zz: 9 }, ['a', 'b']), { a: 2, b: 1 });      // people outside the split are ignored
});

test('weights: only whole numbers from 1 to 20', () => {
  for (const bad of [0, -1, 21, 1.5, '2', NaN, null]) {
    if (bad === null) continue;
    assert.throws(() => cleanWeights({ a: bad }, ['a']), ValidationError, String(bad));
  }
  assert.throws(() => cleanWeights('heavy', ['a']), ValidationError);
  assert.throws(() => cleanWeights([1, 2], ['a']), ValidationError);
});

test('weights flow through cleanFood and cleanBill, and stay off when equal', () => {
  const base = { date: '2026-12-08', amountPaise: 10000, paidBy: 'a', participants: ['a', 'b'], note: '' };
  assert.deepEqual(cleanFood({ ...base, weights: { a: 3, b: 1 } }).weights, { a: 3, b: 1 });
  assert.equal('weights' in cleanFood({ ...base, weights: { a: 1, b: 1 } }), false);
  assert.equal('weights' in cleanFood(base), false);
  const bill = cleanBill('rent', { paidBy: 'a', participants: ['a', 'b'], totalPaise: 700000, weights: { a: 2, b: 1 } });
  assert.deepEqual(bill.weights, { a: 2, b: 1 });
});

test('weighted split still adds up exactly (3:1 and 2:1:1)', () => {
  assert.deepEqual(splitPaise(10000, ['a', 'b'], { a: 3, b: 1 }), { a: 7500, b: 2500 });
  const s = splitPaise(10001, ['a', 'b', 'c'], { a: 2, b: 1, c: 1 });
  assert.equal(s.a + s.b + s.c, 10001);
  assert.ok(s.a > s.b && s.a > s.c);
  const l = ledger([{ amountPaise: 10000, paidBy: 'a', participants: ['a', 'b'], weights: { a: 3, b: 1 } }]);
  assert.equal(l.a.balance, 2500); assert.equal(l.b.balance, -2500);
});

// ---- Demo store ----
async function person(name) {
  globalThis.sessionStorage = mem();
  const s = createDemoStore(); await s.signIn(name);
  const own = globalThis.sessionStorage;
  return new Proxy(s, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { globalThis.sessionStorage = own; return t[k](...a); } : t[k]) });
}
async function setup() {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const alice = await person('Alice');
  const hid = await owner.createHousehold('Flat');
  await alice.joinHousehold(hid, await owner.createInvite(hid, FULL));
  return { owner, alice, hid };
}
const snapOf = (st, hid) => { let s; st.subscribe(hid, ['2026-12', '2026-11'], x => { s = x; })(); return s; };
const food = (st, o = {}) => ({ date: '2026-12-08', amountPaise: 6000, paidBy: st.getUser().uid, participants: [st.getUser().uid], note: 'Tea', ...o });

test('demo: weighted food entry keeps its weights; editing back to equal removes them', async () => {
  const { owner, alice, hid } = await setup();
  const ids = [owner.getUser().uid, alice.getUser().uid];
  const id = await owner.addFood(hid, food(owner, { participants: ids, weights: { [ids[0]]: 3, [ids[1]]: 1 } }));
  assert.deepEqual(snapOf(owner, hid).food.find(f => f.id === id).weights, { [ids[0]]: 3, [ids[1]]: 1 });
  await owner.updateFood(hid, id, 1, { weights: undefined });
  assert.equal('weights' in snapOf(owner, hid).food.find(f => f.id === id), false);
});

test('demo: month lock blocks add, edit, delete and bills; unlock reopens; only the owner locks', async () => {
  const { owner, alice, hid } = await setup();
  const id = await alice.addFood(hid, food(alice));
  await assert.rejects(alice.setMonthLocked(hid, '2026-12', true), /owner/i);
  await owner.setMonthLocked(hid, '2026-12', true);
  assert.equal(snapOf(alice, hid).locks['2026-12'], true);                 // visible to everyone
  await assert.rejects(alice.addFood(hid, food(alice)), /locked/i);
  await assert.rejects(alice.updateFood(hid, id, 1, { note: 'x' }), /locked/i);
  await assert.rejects(alice.deleteFood(hid, id, 1), /locked/i);
  await assert.rejects(owner.saveBill(hid, '2026-12', 'rent', { paidBy: owner.getUser().uid, participants: [owner.getUser().uid], totalPaise: 700000 }, 0), /locked/i);
  await assert.doesNotReject(alice.addFood(hid, food(alice, { date: '2026-11-20' })));    // other months stay open
  await owner.setMonthLocked(hid, '2026-12', false);
  await assert.doesNotReject(alice.addFood(hid, food(alice)));
});

test('demo: settings are owner-only and validated; provider name shows up in the snapshot', async () => {
  const { owner, alice, hid } = await setup();
  await assert.rejects(alice.updateSettings(hid, { internetProvider: 'Mine' }), /owner/i);
  await owner.updateSettings(hid, { name: 'Flat 4B', internetProvider: 'Airtel', electricityRatePaise: 900, actCycleMonths: 1 });
  const h = snapOf(alice, hid).household;
  assert.equal(h.name, 'Flat 4B'); assert.equal(h.settings.internetProvider, 'Airtel');
  assert.equal(h.settings.electricityRatePaise, 900); assert.equal(h.settings.actCycleMonths, 1);
  await assert.rejects(owner.updateSettings(hid, { actCycleMonths: 13 }), /1 to 12/);
  await assert.rejects(owner.updateSettings(hid, { electricityRatePaise: 0 }), /rate/i);
  await assert.rejects(owner.updateSettings(hid, { name: '' }), /1 to 60/);
});

test('demo: a person in two households can list and switch between them', async () => {
  globalThis.localStorage = mem();
  const olive = await person('Olive'); const zed = await person('Zed');
  const h1 = await olive.createHousehold('Flat');
  const h2 = await zed.createHousehold('Office');
  await olive.joinHousehold(h2, await zed.createInvite(h2, FULL));      // Olive joins a second household (now active)
  const list = await olive.getMyHouseholdsDetailed();
  assert.deepEqual(list.map(h => h.name).sort(), ['Flat', 'Office']);
  assert.equal(await olive.getMyHouseholdId(), h2);
  await olive.setActiveHousehold(h1);
  assert.equal(await olive.getMyHouseholdId(), h1);
  await assert.rejects(olive.setActiveHousehold('h_nope'), /not in that household/i);
});
