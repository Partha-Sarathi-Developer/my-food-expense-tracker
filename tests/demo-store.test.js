// Phase 2 behaviour of the Demo store (same interface as the Firebase store): ownership transfer, leaving,
// export and delete-my-account. Run with: npm test
import test from 'node:test';
const FULL = { food: 'edit', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' };   // these tests are about food and bills, so the invited tenant gets full access
import assert from 'node:assert/strict';

// Minimal browser stand-ins; the demo store only needs storage and a window to listen on.
const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = mem();
globalThis.window = { addEventListener() {}, removeEventListener() {} };

const { createDemoStore } = await import('../household/store-demo.js');

// Each "person" is a separate store instance with its own sessionStorage, sharing one localStorage (like browser tabs).
async function person(name) {
  globalThis.sessionStorage = mem();
  const s = createDemoStore();
  await s.signIn(name);
  const own = globalThis.sessionStorage;
  const use = () => { globalThis.sessionStorage = own; return s; };
  return new Proxy(s, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { use(); return t[k](...a); } : t[k]) });
}

async function setup() {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const alice = await person('Alice');
  const hid = await owner.createHousehold('Flat');
  const code = await owner.createInvite(hid, FULL);
  await alice.joinHousehold(hid, code);
  return { owner, alice, hid };
}

test('transfer: owner hands over; roles flip; new owner gets owner powers', async () => {
  const { owner, alice, hid } = await setup();
  await owner.transferOwnership(hid, alice.getUser().uid);
  let snap; alice.subscribe(hid, ['2026-12'], s => { snap = s; })();
  assert.equal(snap.household.ownerUid, alice.getUser().uid);
  assert.equal(snap.members.find(m => m.uid === alice.getUser().uid).role, 'owner');
  assert.equal(snap.members.find(m => m.uid === owner.getUser().uid).role, 'member');
  await assert.doesNotReject(alice.createInvite(hid));
  await assert.rejects(owner.createInvite(hid, FULL), /owner/i);
});

test('transfer: only the owner, only to an active member, never to yourself', async () => {
  const { owner, alice, hid } = await setup();
  await assert.rejects(alice.transferOwnership(hid, owner.getUser().uid));
  await assert.rejects(owner.transferOwnership(hid, owner.getUser().uid), /already/i);
  await assert.rejects(owner.transferOwnership(hid, 'nobody'), /active member/i);
});

test('leave: members can leave, the owner cannot until they hand over', async () => {
  const { owner, alice, hid } = await setup();
  await assert.rejects(owner.leaveHousehold(hid), /hand the household/i);
  await alice.leaveHousehold(hid);
  let snap = 'unset'; alice.subscribe(hid, ['2026-12'], s => { snap = s; })();
  assert.equal(snap, null);                                           // access gone at once
});

test('export: contains the household membership and the food you added', async () => {
  const { owner, alice, hid } = await setup();
  await alice.addFood(hid, { date: '2026-12-08', amountPaise: 5000, paidBy: alice.getUser().uid, participants: [alice.getUser().uid], note: 'Tea' });
  await owner.addFood(hid, { date: '2026-12-08', amountPaise: 9000, paidBy: owner.getUser().uid, participants: [owner.getUser().uid], note: 'Rice' });
  const data = await alice.exportMyData();
  assert.equal(data.households.length, 1);
  assert.equal(data.households[0].foodEntriesYouAdded.length, 1);
  assert.equal(data.households[0].foodEntriesYouAdded[0].note, 'Tea');  // only your own entries
});

test('delete my account: members leave quietly, owners must hand over first, expenses stay', async () => {
  const { owner, alice, hid } = await setup();
  await alice.addFood(hid, { date: '2026-12-08', amountPaise: 5000, paidBy: alice.getUser().uid, participants: [alice.getUser().uid], note: 'Tea' });
  await assert.rejects(owner.deleteMyAccount(), /hand over/i);        // owner with a roommate cannot just vanish
  await alice.deleteMyAccount();
  assert.equal(alice.getUser(), null);                                 // signed out
  let snap; owner.subscribe(hid, ['2026-12'], s => { snap = s; })();
  assert.equal(snap.food.length, 1);                                   // the expense stays for the others
  assert.equal(snap.members.find(m => m.displayName === 'Alice').status, 'removed');   // and still carries her name
});

test('delete my account: a sole owner can delete', async () => {
  globalThis.localStorage = mem();
  const solo = await person('Sol'); await solo.createHousehold('Solo');
  await assert.doesNotReject(solo.deleteMyAccount());
});
