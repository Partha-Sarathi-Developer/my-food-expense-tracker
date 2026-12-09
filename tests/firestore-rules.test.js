// Tests ../firestore.rules against the Firestore emulator. Run with: npm run test:rules (needs Java 17+).
import test, { before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';

const RULES = fs.readFileSync(process.env.RULES_FILE || new URL('../firestore.rules', import.meta.url), 'utf8');
let env;
const H = 'h1';
const hourFromNow = h => Timestamp.fromMillis(Date.now() + h * 3600 * 1000);

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-household', firestore: { rules: RULES, host: '127.0.0.1', port: 8080 } });
});
after(async () => { await env.cleanup(); });

// Seed: household h1 owned by "owner"; alice is an active member; bob was removed; invites for joining.
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'households', H), { name: 'Flat', ownerUid: 'owner', schemaVersion: 1, settings: {} });
    await setDoc(doc(db, 'households', H, 'members', 'owner'), { displayName: 'Owner', role: 'owner', status: 'active', joinedMonth: '2026-12' });
    await setDoc(doc(db, 'households', H, 'members', 'alice'), { displayName: 'Alice', role: 'member', status: 'active', joinedMonth: '2026-12' });
    await setDoc(doc(db, 'households', H, 'members', 'bob'), { displayName: 'Bob', role: 'member', status: 'removed', joinedMonth: '2026-11' });
    await setDoc(doc(db, 'households', H, 'invites', 'goodcode'), { createdBy: 'owner', createdAt: Timestamp.now(), expiresAt: hourFromNow(24), used: false });
    await setDoc(doc(db, 'households', H, 'invites', 'goodcode2'), { createdBy: 'owner', createdAt: Timestamp.now(), expiresAt: hourFromNow(24), used: false });
    await setDoc(doc(db, 'households', H, 'invites', 'oldcode'), { createdBy: 'owner', createdAt: Timestamp.now(), expiresAt: Timestamp.fromMillis(Date.now() - 3600 * 1000), used: false });
    await setDoc(doc(db, 'households', H, 'invites', 'usedcode'), { createdBy: 'owner', createdAt: Timestamp.now(), expiresAt: hourFromNow(24), used: true, usedBy: 'someoneelse' });
    await setDoc(doc(db, 'households', 'h2'), { name: 'Other', ownerUid: 'zed', schemaVersion: 1, settings: {} });
    await setDoc(doc(db, 'households', 'h2', 'members', 'zed'), { displayName: 'Zed', role: 'owner', status: 'active', joinedMonth: '2026-12' });
  });
});

const as = uid => (uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore());
const food = (o = {}) => ({ date: '2026-12-08', month: '2026-12', amountPaise: 10000, paidBy: 'alice', participants: ['alice', 'owner'], note: 'Groceries', version: 1, deleted: false, createdBy: 'alice', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...o });
const bill = (cat, o = {}) => {
  const base = { category: cat, month: '2026-12', paidBy: 'alice', participants: ['alice', 'owner'], version: 1, updatedBy: 'alice', updatedAt: serverTimestamp() };
  const by = { rent: { totalPaise: 700000 }, water: { totalPaise: 30000 }, electricity: { totalPaise: 120000, prevReading: 100, currReading: 250, ratePaise: 800 }, act: { quarterPaise: 247446, cycleMonths: 3 } };
  return { ...base, ...by[cat], ...o };
};
const joinBatch = (db, uid, code, extra = {}, memberExtra = {}) => {
  const b = writeBatch(db);
  b.update(doc(db, 'households', H, 'invites', code), { used: true, usedBy: uid, ...extra });
  b.set(doc(db, 'households', H, 'members', uid), { displayName: 'New', role: 'member', status: 'active', joinedMonth: '2026-12', inviteCode: code, ...memberExtra });
  b.set(doc(db, 'users', uid), { householdId: H });
  return b.commit();
};

test('signed-out users can do nothing', async () => {
  const db = as(null);
  await assertFails(getDoc(doc(db, 'households', H)));
  await assertFails(setDoc(doc(db, 'households', 'x'), { name: 'x', ownerUid: 'x' }));
  await assertFails(getDoc(doc(db, 'users', 'alice')));
});

test('create a household: you must be its owner, with your owner member doc in the same batch', async () => {
  const db = as('newowner');
  const ok = writeBatch(db);
  ok.set(doc(db, 'households', 'hn'), { name: 'Mine', ownerUid: 'newowner', schemaVersion: 1, createdAt: serverTimestamp(), settings: {} });
  ok.set(doc(db, 'households', 'hn', 'members', 'newowner'), { displayName: 'N', role: 'owner', status: 'active', joinedMonth: '2026-12', joinedAt: serverTimestamp() });
  ok.set(doc(db, 'users', 'newowner'), { householdId: 'hn' });
  await assertSucceeds(ok.commit());
  // naming someone else as owner is refused
  await assertFails(setDoc(doc(db, 'households', 'hx'), { name: 'Steal', ownerUid: 'alice' }));
  // claiming to be owner of someone else's household as a new member is refused
  const mdb = as('mallory'); const sneaky = writeBatch(mdb);
  sneaky.set(doc(mdb, 'households', H, 'members', 'mallory'), { displayName: 'M', role: 'owner', status: 'active', joinedMonth: '2026-12' });
  await assertFails(sneaky.commit());
});

test('only active members can read household data; outsiders and removed members cannot', async () => {
  await assertSucceeds(getDoc(doc(as('alice'), 'households', H)));
  await assertSucceeds(getDocs(collection(as('alice'), 'households', H, 'members')));
  await assertFails(getDoc(doc(as('carol'), 'households', H)));
  await assertFails(getDocs(collection(as('carol'), 'households', H, 'members')));
  await assertFails(getDoc(doc(as('bob'), 'households', H)));            // removed
  await assertFails(getDoc(doc(as('alice'), 'households', 'h2')));       // a different household
});

test('joining: one valid invite, consumed in the same batch', async () => {
  await assertSucceeds(joinBatch(as('carol'), 'carol', 'goodcode'));
  await assertSucceeds(getDoc(doc(as('carol'), 'households', H)));        // now a member
  await assertFails(joinBatch(as('dave'), 'dave', 'goodcode'));           // already used
  await assertFails(joinBatch(as('dave'), 'dave', 'usedcode'));
  await assertFails(joinBatch(as('dave'), 'dave', 'oldcode'));            // expired
  await assertFails(joinBatch(as('dave'), 'dave', 'nope'));               // does not exist
});

test('joining cannot be abused', async () => {
  const db = as('eve');
  // member doc without consuming the invite
  await assertFails(setDoc(doc(db, 'households', H, 'members', 'eve'), { displayName: 'E', role: 'member', status: 'active', joinedMonth: '2026-12', inviteCode: 'goodcode2' }));
  // asking for the owner role through an invite
  await assertFails(joinBatch(db, 'eve', 'goodcode2', {}, { role: 'owner' }));
  // a member doc with a non-existent invite code
  await assertFails(joinBatch(db, 'eve', 'goodcode2', {}, { inviteCode: 'wrongcode' }));
});

test('invite for someone else cannot be marked used by a different uid', async () => {
  const db = as('eve');
  const b = writeBatch(db);
  b.update(doc(db, 'households', H, 'invites', 'goodcode2'), { used: true, usedBy: 'someone-else' });
  b.set(doc(db, 'households', H, 'members', 'eve'), { displayName: 'E', role: 'member', status: 'active', joinedMonth: '2026-12', inviteCode: 'goodcode2' });
  await assertFails(b.commit());
  // a member doc for another uid
  const c = writeBatch(db);
  c.update(doc(db, 'households', H, 'invites', 'goodcode2'), { used: true, usedBy: 'eve' });
  c.set(doc(db, 'households', H, 'members', 'victim'), { displayName: 'V', role: 'member', status: 'active', joinedMonth: '2026-12', inviteCode: 'goodcode2' });
  await assertFails(c.commit());
  // tampering with other invite fields
  await assertFails(updateDoc(doc(db, 'households', H, 'invites', 'goodcode2'), { used: true, usedBy: 'eve', expiresAt: hourFromNow(9999) }));
});

test('invites: only the owner creates them, with sane expiry', async () => {
  const mk = (o = {}) => ({ createdBy: 'owner', createdAt: serverTimestamp(), expiresAt: hourFromNow(48), used: false, ...o });
  await assertSucceeds(setDoc(doc(as('owner'), 'households', H, 'invites', 'new1'), mk()));
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'invites', 'new2'), mk({ createdBy: 'alice' })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'invites', 'new3'), mk({ expiresAt: hourFromNow(24 * 30) })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'invites', 'new4'), mk({ used: true })));
  await assertSucceeds(getDoc(doc(as('carol'), 'households', H, 'invites', 'goodcode')));   // needed to join
  await assertFails(getDocs(collection(as('alice'), 'households', H, 'invites')));            // members cannot list
  await assertSucceeds(getDocs(collection(as('owner'), 'households', H, 'invites')));
});

test('removing members: owner only, status only, never yourself', async () => {
  await assertSucceeds(updateDoc(doc(as('owner'), 'households', H, 'members', 'alice'), { status: 'removed', removedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H, 'members', 'owner'), { status: 'removed' }));
  await assertFails(updateDoc(doc(as('owner'), 'households', H, 'members', 'owner'), { status: 'removed' }));
  await assertFails(updateDoc(doc(as('owner'), 'households', H, 'members', 'alice'), { role: 'owner' }));
  await assertFails(deleteDoc(doc(as('owner'), 'households', H, 'members', 'alice')));
});

test('a removed member can come back only with a fresh invite', async () => {
  await assertFails(updateDoc(doc(as('bob'), 'households', H, 'members', 'bob'), { status: 'active', role: 'member', inviteCode: 'goodcode' }));
  const db = as('bob'); const b = writeBatch(db);
  b.update(doc(db, 'households', H, 'invites', 'goodcode'), { used: true, usedBy: 'bob' });
  b.update(doc(db, 'households', H, 'members', 'bob'), { status: 'active', role: 'member', inviteCode: 'goodcode' });
  await assertSucceeds(b.commit());
});

test('food entries: validation', async () => {
  const col = (uid, id) => doc(as(uid), 'households', H, 'foodEntries', id);
  await assertSucceeds(setDoc(col('alice', 'f1'), food()));
  await assertFails(setDoc(col('alice', 'f2'), food({ amountPaise: 0 })));
  await assertFails(setDoc(col('alice', 'f3'), food({ amountPaise: 12.5 })));
  await assertFails(setDoc(col('alice', 'f4'), food({ amountPaise: 2000000000 })));
  await assertFails(setDoc(col('alice', 'f5'), food({ amountPaise: -5 })));
  await assertFails(setDoc(col('alice', 'f6'), food({ createdBy: 'owner' })));          // spoofed author
  await assertFails(setDoc(col('alice', 'f7'), food({ version: 2 })));
  await assertFails(setDoc(col('alice', 'f8'), food({ month: '2026-11' })));            // month must match the date
  await assertFails(setDoc(col('alice', 'f9'), food({ date: '2026-13-40', month: '2026-13' })));
  await assertFails(setDoc(col('alice', 'f10'), food({ participants: [] })));
  await assertFails(setDoc(col('alice', 'f11'), food({ note: 'x'.repeat(121) })));
  await assertFails(setDoc(col('alice', 'f12'), food({ isAdmin: true })));              // unknown field
  await assertFails(setDoc(col('alice', 'f13'), food({ deleted: true })));
  await assertFails(setDoc(col('carol', 'f14'), food({ createdBy: 'carol' })));         // outsider
  await assertFails(setDoc(col('bob', 'f15'), food({ createdBy: 'bob' })));             // removed member
});

test('food entries: versioned updates, author or owner only, no hard delete', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'households', H, 'foodEntries', 'f1'), { ...food(), createdAt: Timestamp.now(), updatedAt: Timestamp.now() }); });
  const ref = uid => doc(as(uid), 'households', H, 'foodEntries', 'f1');
  const next = (o = {}) => ({ ...food({ version: 2, ...o }) });
  await assertFails(setDoc(ref('alice'), next({ version: 1 })));                         // no version bump
  await assertFails(setDoc(ref('alice'), next({ version: 3 })));                         // skipped a version
  await assertSucceeds(setDoc(ref('alice'), next({ amountPaise: 12000 })));              // author, +1
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'households', H, 'foodEntries', 'f1'), { ...food(), createdAt: Timestamp.now(), updatedAt: Timestamp.now() }); });
  await assertSucceeds(setDoc(ref('owner'), next({ createdBy: 'alice' })));             // owner may edit others'
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'households', H, 'members', 'dan'), { displayName: 'D', role: 'member', status: 'active', joinedMonth: '2026-12' }); await setDoc(doc(ctx.firestore(), 'households', H, 'foodEntries', 'f1'), { ...food(), createdAt: Timestamp.now(), updatedAt: Timestamp.now() }); });
  await assertFails(setDoc(ref('dan'), next({ createdBy: 'alice' })));                  // other member
  await assertFails(setDoc(ref('alice'), next({ createdBy: 'owner' })));                // cannot change author
  await assertFails(deleteDoc(ref('alice')));                                            // never hard-deleted
  await assertFails(deleteDoc(ref('owner')));
});

test('bills: each category validated; version must go up by exactly one', async () => {
  const ref = (uid, m, cat) => doc(as(uid), 'households', H, 'months', m, 'bills', cat);
  for (const cat of ['rent', 'water', 'electricity', 'act']) await assertSucceeds(setDoc(ref('alice', '2026-12', cat), bill(cat)));
  await assertFails(setDoc(ref('alice', '2026-12', 'rent'), bill('rent', { version: 1 })));       // update without bump
  await assertSucceeds(setDoc(ref('owner', '2026-12', 'rent'), bill('rent', { version: 2, updatedBy: 'owner', totalPaise: 720000 })));
  await assertFails(setDoc(ref('alice', '2026-12', 'rent'), bill('rent', { version: 4 })));
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-11', version: 2 })));  // create with version 2
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-11', totalPaise: -1 })));
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-11', totalPaise: 1.5 })));
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-11', updatedBy: 'owner' })));  // spoofed editor
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-10' })));                      // path/body mismatch
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-11', category: 'water' })));
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-11', hack: 1 })));
  await assertFails(setDoc(ref('alice', '2026-11', 'rent'), bill('rent', { month: '2026-11', participants: [] })));
  await assertFails(setDoc(ref('alice', 'not-a-month', 'rent'), bill('rent', { month: 'not-a-month' })));
  await assertFails(setDoc(ref('alice', '2026-11', 'gas'), bill('rent', { month: '2026-11', category: 'gas' })));
  await assertFails(setDoc(ref('alice', '2026-11', 'electricity'), bill('electricity', { month: '2026-11', prevReading: 300, currReading: 200 })));
  await assertFails(setDoc(ref('alice', '2026-11', 'electricity'), (() => { const b = bill('electricity', { month: '2026-11' }); delete b.currReading; return b; })()));
  await assertFails(setDoc(ref('alice', '2026-11', 'electricity'), bill('electricity', { month: '2026-11', ratePaise: 0 })));
  await assertFails(setDoc(ref('alice', '2026-11', 'act'), bill('act', { month: '2026-11', quarterPaise: 0 })));
  await assertFails(setDoc(ref('alice', '2026-11', 'act'), bill('act', { month: '2026-11', cycleMonths: 13 })));
  await assertFails(setDoc(ref('carol', '2026-11', 'rent'), bill('rent', { month: '2026-11', updatedBy: 'carol' })));   // outsider
  await assertFails(setDoc(ref('bob', '2026-11', 'rent'), bill('rent', { month: '2026-11', updatedBy: 'bob' })));       // removed
  await assertFails(deleteDoc(ref('alice', '2026-12', 'rent')));
  await assertSucceeds(getDoc(ref('alice', '2026-12', 'rent')));
  await assertFails(getDoc(ref('carol', '2026-12', 'rent')));
});

test('audit log: append-only, honest actor, owner-readable', async () => {
  const col = uid => doc(as(uid), 'households', H, 'audit', 'a-' + Math.random().toString(36).slice(2));
  await assertSucceeds(setDoc(col('alice'), { actor: 'alice', action: 'food.add', detail: 'f1', at: serverTimestamp() }));
  await assertFails(setDoc(col('alice'), { actor: 'owner', action: 'food.add', detail: 'f1', at: serverTimestamp() }));
  await assertFails(setDoc(col('carol'), { actor: 'carol', action: 'x', detail: '', at: serverTimestamp() }));
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'households', H, 'audit', 'fixed'), { actor: 'alice', action: 'x', detail: '', at: Timestamp.now() }); });
  await assertSucceeds(getDoc(doc(as('owner'), 'households', H, 'audit', 'fixed')));
  await assertFails(getDoc(doc(as('alice'), 'households', H, 'audit', 'fixed')));
  await assertFails(updateDoc(doc(as('owner'), 'households', H, 'audit', 'fixed'), { action: 'edited' }));
  await assertFails(deleteDoc(doc(as('owner'), 'households', H, 'audit', 'fixed')));
});

test('user pointer docs are private', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'users', 'alice'), { householdId: H }));
  await assertSucceeds(getDoc(doc(as('alice'), 'users', 'alice')));
  await assertFails(getDoc(doc(as('owner'), 'users', 'alice')));
  await assertFails(setDoc(doc(as('owner'), 'users', 'alice'), { householdId: 'h2' }));
  await assertFails(setDoc(doc(as('alice'), 'users', 'alice'), { householdId: H, extra: 1 }));
  await assertFails(deleteDoc(doc(as('alice'), 'users', 'alice')));
});

test('households: only the owner edits settings; nobody deletes', async () => {
  await assertSucceeds(updateDoc(doc(as('owner'), 'households', H), { settings: { electricityRatePaise: 900 } }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H), { settings: { electricityRatePaise: 1 } }));
  await assertFails(updateDoc(doc(as('owner'), 'households', H), { ownerUid: 'alice' }));
  await assertFails(deleteDoc(doc(as('owner'), 'households', H)));
});

// ---- the documents the app itself builds (validate.js + store-firebase.js shapes) must be accepted ----
import { cleanFood, cleanBill } from '../household/validate.js';

test('documents built by the app code are accepted by the rules', async () => {
  const db = as('alice'); const stamp = () => ({ createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  // food add (store-firebase addFood)
  const f = cleanFood({ date: '2026-12-08', amountPaise: 8550, paidBy: 'alice', participants: ['alice', 'owner'], note: 'Dinner' });
  await assertSucceeds(setDoc(doc(db, 'households', H, 'foodEntries', 'app1'), { ...f, version: 1, deleted: false, createdBy: 'alice', ...stamp() }));
  // food update/soft delete write the stored doc back with version + 1 (store-firebase updateFood/deleteFood)
  const snap = (await getDoc(doc(db, 'households', H, 'foodEntries', 'app1'))).data();
  const f2 = cleanFood({ ...snap, amountPaise: 9000 });
  await assertSucceeds(setDoc(doc(db, 'households', H, 'foodEntries', 'app1'), { ...snap, ...f2, version: snap.version + 1, updatedAt: serverTimestamp() }));
  const snap2 = (await getDoc(doc(db, 'households', H, 'foodEntries', 'app1'))).data();
  await assertSucceeds(setDoc(doc(db, 'households', H, 'foodEntries', 'app1'), { ...snap2, deleted: true, version: snap2.version + 1, updatedAt: serverTimestamp() }));
  // all four bill shapes (store-firebase saveBill)
  const people = { paidBy: 'alice', participants: ['alice', 'owner'] };
  const inputs = {
    rent: { ...people, totalPaise: 700000 }, water: { ...people, totalPaise: 30000 },
    electricity: { ...people, totalPaise: 120000, prevReading: 100, currReading: 250.5, ratePaise: 800 },
    act: { ...people, quarterPaise: 247446, cycleMonths: 3 },
  };
  for (const cat of Object.keys(inputs)) {
    const clean = cleanBill(cat, inputs[cat]);
    await assertSucceeds(setDoc(doc(db, 'households', H, 'months', '2026-12', 'bills', cat), { category: cat, month: '2026-12', ...clean, version: 1, updatedBy: 'alice', updatedAt: serverTimestamp() }));
  }
  // member join shape (store-firebase joinHousehold) and owner bootstrap shape (createHousehold)
  await assertSucceeds(joinBatch(as('carol'), 'carol', 'goodcode', {}, { joinedAt: serverTimestamp() }));
  const odb = as('newowner'); const b = writeBatch(odb);
  b.set(doc(odb, 'households', 'hn'), { name: 'Mine', ownerUid: 'newowner', schemaVersion: 1, createdAt: serverTimestamp(), settings: { electricityRatePaise: 800, actCycleMonths: 3 } });
  b.set(doc(odb, 'households', 'hn', 'members', 'newowner'), { displayName: 'N', role: 'owner', status: 'active', joinedMonth: '2026-12', joinedAt: serverTimestamp() });
  b.set(doc(odb, 'users', 'newowner'), { householdId: 'hn' });
  b.set(doc(collection(odb, 'households', 'hn', 'audit')), { actor: 'newowner', action: 'household.create', detail: 'Mine', at: serverTimestamp() });
  await assertSucceeds(b.commit());
});

// ---- Personal meal ticks: users/{uid}/meals/{YYYY-MM-DD} -------------------------------------------------
const meal = (day, o = {}) => ({ date: day, month: day.slice(0, 7), afternoon: true, evening: false, updatedAt: serverTimestamp(), ...o });
const mealRef = (uid, day) => ['users', uid, 'meals', day];

test('meals: a user can write, update (untick) and read their own day', async () => {
  const db = as('alice');
  await assertSucceeds(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09')));
  await assertSucceeds(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09', { afternoon: false, evening: true })));
  const s = await assertSucceeds(getDoc(doc(db, ...mealRef('alice', '2026-12-09'))));
  assert.equal(s.data().afternoon, false);
  assert.equal(s.data().evening, true);
  assert.equal(s.data().month, '2026-12');
  assert.ok(s.data().updatedAt, 'server timestamp stored');
  const all = await assertSucceeds(getDocs(collection(db, 'users', 'alice', 'meals')));
  assert.equal(all.size, 1);
});

test('meals: nobody else can read or write them, not even household members or the owner', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), ...mealRef('alice', '2026-12-09')), meal('2026-12-09')));
  for (const who of ['owner', 'bob', 'carol', null]) {
    await assertFails(getDoc(doc(as(who), ...mealRef('alice', '2026-12-09'))));
    await assertFails(getDocs(collection(as(who), 'users', 'alice', 'meals')));
    await assertFails(setDoc(doc(as(who), ...mealRef('alice', '2026-12-10')), meal('2026-12-10')));
  }
});

test('meals: malformed documents are refused', async () => {
  const db = as('alice');
  await assertFails(setDoc(doc(db, ...mealRef('alice', 'not-a-date')), meal('2026-12-09')));          // bad id
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-13-01')), meal('2026-13-01')));          // month 13
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-32')), meal('2026-12-32')));          // day 32
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-10')));          // date != id
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09', { month: '2026-11' })));
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09', { afternoon: 'yes' })));
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09', { evening: 1 })));
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09', { note: 'extra field' })));
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09', { updatedAt: Timestamp.fromMillis(1) })));  // client clock
  const { updatedAt, ...noStamp } = meal('2026-12-09');
  await assertFails(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), noStamp));                      // missing field
});

test('meals: a day can never be deleted (untick writes false instead)', async () => {
  const db = as('alice');
  await assertSucceeds(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09')));
  await assertFails(deleteDoc(doc(db, ...mealRef('alice', '2026-12-09'))));
});
