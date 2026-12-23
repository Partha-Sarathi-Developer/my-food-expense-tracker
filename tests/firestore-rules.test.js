// Tests ../firestore.rules against the Firestore emulator. Run with: npm run test:rules (needs Java 17+).
import test, { before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, query, where, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';

const RULES = fs.readFileSync(process.env.RULES_FILE || new URL('../firestore.rules', import.meta.url), 'utf8');
let env;
const H = 'h1';
const hourFromNow = h => Timestamp.fromMillis(Date.now() + h * 3600 * 1000);

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-household', firestore: { rules: RULES, host: '127.0.0.1', port: 8181 } });
});
after(async () => { await env.cleanup(); });

// Seed: household h1 owned by "owner"; alice is an active member; bob was removed; invites for joining.
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'households', H), { name: 'Flat', ownerUid: 'owner', schemaVersion: 1, settings: {} });
    await setDoc(doc(db, 'households', H, 'members', 'owner'), { displayName: 'Owner', role: 'owner', status: 'active', joinedMonth: '2026-12' });
    await setDoc(doc(db, 'households', H, 'members', 'alice'), { displayName: 'Alice', role: 'member', status: 'active', joinedMonth: '2026-12', modules: { food: 'edit', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' } });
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
const food = (o = {}) => ({ householdId: H, date: '2026-12-08', month: '2026-12', amountPaise: 10000, paidBy: 'alice', participants: ['alice', 'owner'], note: 'Groceries', version: 1, deleted: false, createdBy: 'alice', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...o });
const bill = (cat, o = {}) => {
  const base = { householdId: H, category: cat, month: '2026-12', paidBy: 'alice', participants: ['alice', 'owner'], version: 1, updatedBy: 'alice', updatedAt: serverTimestamp() };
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
  await assertFails(deleteDoc(doc(as('owner'), 'users', 'alice')));     // never someone else's
  await assertSucceeds(deleteDoc(doc(as('alice'), 'users', 'alice')));  // your own: part of "delete my account"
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
  await assertSucceeds(setDoc(doc(db, 'households', H, 'foodEntries', 'app1'), { ...f, householdId: H, version: 1, deleted: false, createdBy: 'alice', ...stamp() }));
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
    await assertSucceeds(setDoc(doc(db, 'households', H, 'months', '2026-12', 'bills', cat), { householdId: H, category: cat, month: '2026-12', ...clean, version: 1, updatedBy: 'alice', updatedAt: serverTimestamp() }));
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

test('meals: only their owner can delete a day (delete my account); nobody else, ever', async () => {
  const db = as('alice');
  await assertSucceeds(setDoc(doc(db, ...mealRef('alice', '2026-12-09')), meal('2026-12-09')));
  await assertFails(deleteDoc(doc(as('owner'), ...mealRef('alice', '2026-12-09'))));
  await assertFails(deleteDoc(doc(as(null), ...mealRef('alice', '2026-12-09'))));
  await assertSucceeds(deleteDoc(doc(db, ...mealRef('alice', '2026-12-09'))));
});

// ---- Phase 1: tenant isolation, roles, invites bound to a household, schema upgrade ----

test('tenant isolation: a member of one household cannot touch another household in any way', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'households', 'h2', 'foodEntries', 'z1'), food({ householdId: 'h2', paidBy: 'zed', participants: ['zed'], createdBy: 'zed' }));
    await setDoc(doc(db, 'households', 'h2', 'months', '2026-12', 'bills', 'rent'), bill('rent', { householdId: 'h2', paidBy: 'zed', participants: ['zed'], updatedBy: 'zed', updatedAt: Timestamp.now() }));
    await setDoc(doc(db, 'households', 'h2', 'audit', 'a1'), { actor: 'zed', action: 'x', detail: '', at: Timestamp.now() });
  });
  const a = as('alice');
  await assertFails(getDoc(doc(a, 'households', 'h2', 'foodEntries', 'z1')));
  await assertFails(getDocs(collection(a, 'households', 'h2', 'foodEntries')));
  await assertFails(getDoc(doc(a, 'households', 'h2', 'months', '2026-12', 'bills', 'rent')));
  await assertFails(getDocs(collection(a, 'households', 'h2', 'members')));
  await assertFails(getDoc(doc(a, 'households', 'h2', 'audit', 'a1')));
  await assertFails(setDoc(doc(a, 'households', 'h2', 'foodEntries', 'evil'), food({ householdId: 'h2' })));
  await assertFails(setDoc(doc(a, 'households', 'h2', 'months', '2026-12', 'bills', 'water'), bill('water', { householdId: 'h2' })));
  await assertFails(updateDoc(doc(a, 'households', 'h2', 'foodEntries', 'z1'), { amountPaise: 1 }));
  await assertFails(updateDoc(doc(a, 'households', 'h2'), { name: 'Hijacked' }));
  await assertFails(setDoc(doc(a, 'households', 'h2', 'invites', 'mine'), { createdBy: 'alice', createdAt: serverTimestamp(), expiresAt: hourFromNow(24), used: false }));
  // the owner of one household has no power in another either
  await assertFails(getDoc(doc(as('owner'), 'households', 'h2')));
  await assertFails(updateDoc(doc(as('owner'), 'households', 'h2', 'members', 'zed'), { status: 'removed', removedAt: serverTimestamp() }));
});

test('tenant isolation: a document must name the household it is stored in', async () => {
  const a = as('alice');
  await assertFails(setDoc(doc(a, 'households', H, 'foodEntries', 'wrong1'), food({ householdId: 'h2' })));
  const noId = food(); delete noId.householdId;
  await assertFails(setDoc(doc(a, 'households', H, 'foodEntries', 'wrong2'), noId));
  await assertFails(setDoc(doc(a, 'households', H, 'months', '2026-12', 'bills', 'rent'), bill('rent', { householdId: 'h2' })));
  const noBill = bill('rent'); delete noBill.householdId;
  await assertFails(setDoc(doc(a, 'households', H, 'months', '2026-12', 'bills', 'rent'), noBill));
  await assertSucceeds(setDoc(doc(a, 'households', H, 'foodEntries', 'right'), food()));
});

test('roles: members cannot change roles, settings or other members; the owner cannot be demoted or removed', async () => {
  await assertFails(updateDoc(doc(as('alice'), 'households', H, 'members', 'alice'), { role: 'owner' }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H, 'members', 'owner'), { role: 'member' }));
  await assertFails(updateDoc(doc(as('owner'), 'households', H, 'members', 'owner'), { role: 'member' }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H), { name: 'Mine now' }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H, 'members', 'alice'), { status: 'active', displayName: 'Boss' }));
  await assertFails(getDocs(collection(as('alice'), 'households', H, 'audit')));
});

test('former members: no read, no write, no invite listing', async () => {
  const b = as('bob');
  await assertFails(getDocs(collection(b, 'households', H, 'members')));
  await assertFails(getDocs(collection(b, 'households', H, 'foodEntries')));
  await assertFails(setDoc(doc(b, 'households', H, 'foodEntries', 'late'), food({ createdBy: 'bob', paidBy: 'bob', participants: ['bob'] })));
  await assertFails(setDoc(doc(b, 'households', H, 'months', '2026-12', 'bills', 'rent'), bill('rent', { updatedBy: 'bob', paidBy: 'bob', participants: ['bob'] })));
  await assertFails(getDocs(collection(b, 'households', H, 'invites')));
});

test('removal takes effect at once: a removed member loses read and write immediately', async () => {
  await assertSucceeds(getDocs(collection(as('alice'), 'households', H, 'foodEntries')));
  await assertSucceeds(updateDoc(doc(as('owner'), 'households', H, 'members', 'alice'), { status: 'removed', removedAt: serverTimestamp() }));
  await assertFails(getDocs(collection(as('alice'), 'households', H, 'foodEntries')));
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'after'), food()));
});

test('invites: bound to their household, short-lived, guess-resistant, never usable twice', async () => {
  const mk = (o = {}) => ({ householdId: H, createdBy: 'owner', createdAt: serverTimestamp(), expiresAt: hourFromNow(48), used: false, ...o });
  await assertSucceeds(setDoc(doc(as('owner'), 'households', H, 'invites', 'bound1'), mk()));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'invites', 'bound2'), mk({ householdId: 'h2' })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'invites', 'bound3'), mk({ expiresAt: hourFromNow(24 * 5) })));
  // an invite for household h2 cannot be used to join h1 (it is not found under h1)
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'households', 'h2', 'invites', 'h2code'), { householdId: 'h2', createdBy: 'zed', createdAt: Timestamp.now(), expiresAt: hourFromNow(24), used: false });
  });
  await assertFails(joinBatch(as('eve'), 'eve', 'h2code'));
  // an invite that claims another household is refused even if it sits under this one
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'households', H, 'invites', 'stray'), { householdId: 'h2', createdBy: 'owner', createdAt: Timestamp.now(), expiresAt: hourFromNow(24), used: false });
  });
  await assertFails(joinBatch(as('eve'), 'eve', 'stray'));
  // codes cannot be enumerated: only a direct get of a known code is allowed, and never by a signed-out user
  await assertFails(getDocs(collection(as('eve'), 'households', H, 'invites')));
  await assertFails(getDoc(doc(as(null), 'households', H, 'invites', 'goodcode')));
  // a used invite stays used
  await assertSucceeds(joinBatch(as('carol'), 'carol', 'goodcode'));
  await assertFails(updateDoc(doc(as('carol'), 'households', H, 'invites', 'goodcode'), { used: false }));
});

test('users: one person may belong to several households, but only a well-formed list', async () => {
  const db = as('alice');
  await assertSucceeds(setDoc(doc(db, 'users', 'alice'), { householdId: 'h2', householdIds: [H, 'h2'] }));
  await assertFails(setDoc(doc(db, 'users', 'alice'), { householdId: 'h3', householdIds: [H, 'h2'] }));   // active must be in the list
  await assertFails(setDoc(doc(db, 'users', 'alice'), { householdId: H, householdIds: 'nope' }));
  await assertFails(setDoc(doc(db, 'users', 'alice'), { householdId: H, householdIds: Array.from({ length: 21 }, (_, i) => 'h' + i).concat([H]) }));
  await assertFails(setDoc(doc(as('owner'), 'users', 'alice'), { householdId: H, householdIds: [H] }));      // never someone else's
});

test('schema upgrade: the owner may add only householdId to an old document; others may not', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore(); const old = food(); delete old.householdId;
    await setDoc(doc(db, 'households', H, 'foodEntries', 'oldfood'), old);
    const ob = bill('rent'); delete ob.householdId;
    await setDoc(doc(db, 'households', H, 'months', '2026-12', 'bills', 'rent'), ob);
  });
  const fRef = u => doc(as(u), 'households', H, 'foodEntries', 'oldfood');
  const bRef = u => doc(as(u), 'households', H, 'months', '2026-12', 'bills', 'rent');
  await assertFails(updateDoc(fRef('alice'), { householdId: H }));                                // members cannot
  await assertFails(updateDoc(fRef('owner'), { householdId: 'h2' }));                             // wrong household
  await assertFails(updateDoc(fRef('owner'), { householdId: H, amountPaise: 1 }));                // only that one field
  await assertSucceeds(updateDoc(fRef('owner'), { householdId: H }));
  await assertSucceeds(updateDoc(bRef('owner'), { householdId: H }));
  await assertSucceeds(getDoc(fRef('alice')));
  // the schema version can go up but never back down
  await assertSucceeds(updateDoc(doc(as('owner'), 'households', H), { schemaVersion: 2 }));
  await assertFails(updateDoc(doc(as('owner'), 'households', H), { schemaVersion: 1 }));
});

test('privacy: personal meal ticks stay unreadable even to the household owner and to a removed member', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'users', 'alice', 'meals', '2026-12-08'), { date: '2026-12-08', month: '2026-12', afternoon: true, evening: false, updatedAt: serverTimestamp() }));
  await assertFails(getDoc(doc(as('owner'), 'users', 'alice', 'meals', '2026-12-08')));
  await assertFails(getDocs(collection(as('owner'), 'users', 'alice', 'meals')));
  await assertFails(getDoc(doc(as('bob'), 'users', 'alice', 'meals', '2026-12-08')));
});

// ---- Phase 2: ownership transfer, leaving, delete my account, removal keeps names ----

const transfer = (db, to, o = {}) => {
  const b = writeBatch(db);
  b.update(doc(db, 'households', H), { ownerUid: to, ...(o.hh || {}) });
  b.update(doc(db, 'households', H, 'members', to), { role: 'owner', ...(o.newOwner || {}) });
  b.update(doc(db, 'households', H, 'members', 'owner'), { role: o.oldRole || 'member' });
  return b.commit();
};

test('ownership transfer: the owner hands over to an active member, both roles flip together', async () => {
  await assertSucceeds(transfer(as('owner'), 'alice'));
  const hh = (await getDoc(doc(as('alice'), 'households', H))).data();
  assert.equal(hh.ownerUid, 'alice');
  assert.equal((await getDoc(doc(as('alice'), 'households', H, 'members', 'alice'))).data().role, 'owner');
  assert.equal((await getDoc(doc(as('alice'), 'households', H, 'members', 'owner'))).data().role, 'member');
  // the new owner now has owner powers, the old owner does not
  await assertSucceeds(setDoc(doc(as('alice'), 'households', H, 'invites', 'afterswap'), { householdId: H, createdBy: 'alice', createdAt: serverTimestamp(), expiresAt: hourFromNow(24), used: false }));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'invites', 'oldowner'), { householdId: H, createdBy: 'owner', createdAt: serverTimestamp(), expiresAt: hourFromNow(24), used: false }));
});

test('ownership transfer: cannot be faked, half-done or aimed at the wrong person', async () => {
  // not the owner
  const a = as('alice'); const b1 = writeBatch(a);
  b1.update(doc(a, 'households', H), { ownerUid: 'alice' });
  b1.update(doc(a, 'households', H, 'members', 'alice'), { role: 'owner' });
  await assertFails(b1.commit());
  // to a removed member, to a stranger
  await assertFails(transfer(as('owner'), 'bob'));
  await assertFails(transfer(as('owner'), 'nobody'));
  // owner stays owner in the member doc (two owners) or household changed without the role flip (zero owners)
  await assertFails(transfer(as('owner'), 'alice', { oldRole: 'owner' }));
  const o = as('owner'); const half = writeBatch(o);
  half.update(doc(o, 'households', H), { ownerUid: 'alice' });
  await assertFails(half.commit());
  const roles = writeBatch(o);
  roles.update(doc(o, 'households', H, 'members', 'alice'), { role: 'owner' });
  roles.update(doc(o, 'households', H, 'members', 'owner'), { role: 'member' });
  await assertFails(roles.commit());                                   // roles flipped but ownerUid not
  // extra fields cannot ride along
  await assertFails(transfer(as('owner'), 'alice', { hh: { name: 'Hijacked' } }));
  await assertFails(transfer(as('owner'), 'alice', { newOwner: { displayName: 'Boss' } }));
});

test('leaving: a member can leave; the owner cannot leave without handing over', async () => {
  await assertSucceeds(updateDoc(doc(as('alice'), 'households', H, 'members', 'alice'), { status: 'removed', removedAt: serverTimestamp() }));
  await assertFails(getDocs(collection(as('alice'), 'households', H, 'foodEntries')));        // access gone at once
  await assertFails(updateDoc(doc(as('owner'), 'households', H, 'members', 'owner'), { status: 'removed', removedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H, 'members', 'alice'), { status: 'removed', role: 'owner' }));  // no extras
  await assertFails(updateDoc(doc(as('alice'), 'households', H, 'members', 'owner'), { status: 'removed', removedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as('carol'), 'households', H, 'members', 'alice'), { status: 'removed', removedAt: serverTimestamp() }));
});

test('removal keeps names: removed people stay listed for old expenses and cannot touch anything', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'keep1'), food()));
  await assertSucceeds(updateDoc(doc(as('owner'), 'households', H, 'members', 'alice'), { status: 'removed', removedAt: serverTimestamp() }));
  const m = (await getDoc(doc(as('owner'), 'households', H, 'members', 'alice'))).data();
  assert.equal(m.displayName, 'Alice');                                 // name kept
  const f = (await getDoc(doc(as('owner'), 'households', H, 'foodEntries', 'keep1'))).data();
  assert.equal(f.paidBy, 'alice');                                      // old expense still names her
  await assertFails(getDoc(doc(as('alice'), 'households', H, 'foodEntries', 'keep1')));
  await assertFails(updateDoc(doc(as('alice'), 'households', H, 'foodEntries', 'keep1'), { amountPaise: 5, version: 2, updatedAt: serverTimestamp() }));
});

test('delete my account: own meals and pointer can go, other people and households cannot', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), ...mealRef('alice', '2026-12-10')), meal('2026-12-10')));
  await assertSucceeds(setDoc(doc(as('alice'), 'users', 'alice'), { householdId: H }));
  await assertSucceeds(deleteDoc(doc(as('alice'), ...mealRef('alice', '2026-12-10'))));
  await assertSucceeds(deleteDoc(doc(as('alice'), 'users', 'alice')));
  await assertFails(deleteDoc(doc(as('alice'), 'households', H)));
  await assertFails(deleteDoc(doc(as('alice'), 'households', H, 'members', 'alice')));
  await assertFails(deleteDoc(doc(as('alice'), 'households', H, 'foodEntries', 'x')));
});

test('export my data: a member can read exactly what the export needs, and not other households', async () => {
  const a = as('alice');
  await assertSucceeds(setDoc(doc(a, 'households', H, 'foodEntries', 'mine1'), food()));
  await assertSucceeds(getDoc(doc(a, 'households', H, 'members', 'alice')));
  await assertSucceeds(getDocs(query(collection(a, 'households', H, 'foodEntries'), where('createdBy', '==', 'alice'))));
  await assertSucceeds(getDocs(collection(a, 'users', 'alice', 'meals')));
  await assertFails(getDocs(query(collection(a, 'households', 'h2', 'foodEntries'), where('createdBy', '==', 'alice'))));
  await assertFails(getDocs(collection(as('owner'), 'users', 'alice', 'meals')));
});

// ---- Phase 3: month lock, unequal split weights, household settings ----

const lockDoc = (o = {}) => ({ householdId: H, locked: true, lockedBy: 'owner', lockedAt: serverTimestamp(), ...o });

test('month lock: only the owner locks; everyone in the household can see it', async () => {
  await assertSucceeds(setDoc(doc(as('owner'), 'households', H, 'months', '2026-12'), lockDoc()));
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'months', '2026-11'), lockDoc({ lockedBy: 'alice' })));
  await assertFails(setDoc(doc(as('owner'), 'households', 'h2', 'months', '2026-12'), lockDoc({ householdId: 'h2' })));   // not their household
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'months', '2026-12'), lockDoc({ householdId: 'h2' })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'months', '2026-12'), lockDoc({ lockedBy: 'alice' })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'months', '2026-12'), lockDoc({ extra: 1 })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'months', 'december'), lockDoc()));
  await assertSucceeds(getDoc(doc(as('alice'), 'households', H, 'months', '2026-12')));
  await assertFails(getDoc(doc(as('carol'), 'households', H, 'months', '2026-12')));
  await assertFails(deleteDoc(doc(as('owner'), 'households', H, 'months', '2026-12')));
});

test('month lock: a locked month takes no new, changed or deleted food entries or bills', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'before'), food()));
  await assertSucceeds(setDoc(doc(as('alice'), 'households', H, 'months', '2026-12', 'bills', 'rent'), bill('rent')));
  await assertSucceeds(setDoc(doc(as('owner'), 'households', H, 'months', '2026-12'), lockDoc()));
  // new entries and bills in the locked month
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'late'), food()));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'foodEntries', 'late2'), food({ createdBy: 'owner' })));
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'months', '2026-12', 'bills', 'water'), bill('water')));
  // changes and soft deletes
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'before'), food({ amountPaise: 99, version: 2 })));
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'before'), food({ deleted: true, version: 2 })));
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'months', '2026-12', 'bills', 'rent'), bill('rent', { version: 2, totalPaise: 1 })));
  // moving an entry OUT of the locked month is also refused
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'before'), food({ date: '2026-11-30', month: '2026-11', version: 2 })));
  // other months stay open
  await assertSucceeds(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'nov'), food({ date: '2026-11-20', month: '2026-11' })));
  await assertSucceeds(setDoc(doc(as('alice'), 'households', H, 'months', '2026-11', 'bills', 'rent'), bill('rent', { month: '2026-11' })));
  // unlocking reopens the month
  await assertSucceeds(setDoc(doc(as('owner'), 'households', H, 'months', '2026-12'), lockDoc({ locked: false })));
  await assertSucceeds(setDoc(doc(as('alice'), 'households', H, 'foodEntries', 'after'), food()));
});

test('weights: optional, only for the people in the split, size-limited', async () => {
  const a = as('alice');
  await assertSucceeds(setDoc(doc(a, 'households', H, 'foodEntries', 'w1'), food({ weights: { alice: 2, owner: 1 } })));
  await assertFails(setDoc(doc(a, 'households', H, 'foodEntries', 'w2'), food({ weights: { alice: 2, stranger: 3 } })));    // not in the split
  await assertFails(setDoc(doc(a, 'households', H, 'foodEntries', 'w3'), food({ weights: 'heavy' })));
  await assertFails(setDoc(doc(a, 'households', H, 'foodEntries', 'w4'), food({ weights: [1, 2] })));
  await assertSucceeds(setDoc(doc(a, 'households', H, 'months', '2026-12', 'bills', 'rent'), bill('rent', { weights: { alice: 3, owner: 1 } })));
  await assertFails(setDoc(doc(a, 'households', H, 'months', '2026-12', 'bills', 'water'), bill('water', { weights: { zed: 5 } })));
});

test('settings: owner only; name must be sane; provider label is short text', async () => {
  const o = as('owner');
  await assertSucceeds(updateDoc(doc(o, 'households', H), { name: 'Flat 4B', 'settings.internetProvider': 'Airtel Xstream', 'settings.electricityRatePaise': 850, 'settings.actCycleMonths': 1 }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H), { 'settings.internetProvider': 'Mine' }));
  await assertFails(updateDoc(doc(o, 'households', H), { name: '' }));
  await assertFails(updateDoc(doc(o, 'households', H), { name: 'x'.repeat(61) }));
  await assertFails(updateDoc(doc(o, 'households', H), { 'settings.internetProvider': '' }));
  await assertFails(updateDoc(doc(o, 'households', H), { 'settings.internetProvider': 'y'.repeat(41) }));
  await assertFails(updateDoc(doc(o, 'households', H), { 'settings.internetProvider': 42 }));
});

// ---- Phase 4: currency, locale and default split settings ----

test('settings: only supported currency, number format and split rule', async () => {
  const o = as('owner'); const ref = doc(o, 'households', H);
  await assertSucceeds(updateDoc(ref, { 'settings.currency': 'USD', 'settings.locale': 'en-US', 'settings.defaultSplit': 'payer' }));
  await assertFails(updateDoc(ref, { 'settings.currency': 'JPY' }));
  await assertFails(updateDoc(ref, { 'settings.currency': 5 }));
  await assertFails(updateDoc(ref, { 'settings.locale': 'ar-EG' }));
  await assertFails(updateDoc(ref, { 'settings.defaultSplit': 'random' }));
  await assertFails(updateDoc(doc(as('alice'), 'households', H), { 'settings.currency': 'EUR' }));         // members cannot
  await assertFails(updateDoc(doc(as('stranger'), 'households', H), { 'settings.currency': 'EUR' }));
});

test('settings: a new household cannot be created with an unsupported currency', async () => {
  const c = as('carol');
  await assertFails(setDoc(doc(c, 'households', 'new1'), { name: 'X', ownerUid: 'carol', schemaVersion: 2, settings: { currency: 'JPY' } }));
  await assertFails(setDoc(doc(c, 'households', 'new1'), { name: 'X', ownerUid: 'carol', schemaVersion: 2, settings: 'nope' }));
});

// ---- Phase 5: two members editing the same bill or entry ----

test('concurrency: of two edits made from the same version only the first is accepted', async () => {
  const bref = u => doc(as(u), 'households', H, 'months', '2026-12', 'bills', 'rent');
  await assertSucceeds(setDoc(bref('alice'), bill('rent')));                                                   // v1
  // Alice and Owner both opened v1 and both save v2
  await assertSucceeds(setDoc(bref('alice'), bill('rent', { version: 2, totalPaise: 710000 })));
  await assertFails(setDoc(bref('owner'), bill('rent', { version: 2, totalPaise: 720000, updatedBy: 'owner' })));  // stale: v2 already exists
  await assertFails(setDoc(bref('owner'), bill('rent', { version: 4, totalPaise: 720000, updatedBy: 'owner' })));  // cannot skip ahead either
  await assertSucceeds(setDoc(bref('owner'), bill('rent', { version: 3, totalPaise: 720000, updatedBy: 'owner' })));  // after refreshing
  const fref = u => doc(as(u), 'households', H, 'foodEntries', 'tea');
  await assertSucceeds(setDoc(fref('alice'), food()));
  await assertSucceeds(setDoc(fref('alice'), food({ version: 2, note: 'one' })));
  await assertFails(setDoc(fref('owner'), food({ version: 2, note: 'two', createdBy: 'alice' })));                  // same stale version
  await assertFails(setDoc(fref('owner'), food({ version: 2, deleted: true, createdBy: 'alice' })));                // stale delete
});

// ---- Phase 7: rollout gate and pilot feedback ----

const asEmail = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
const newHh = owner => ({ name: 'New place', ownerUid: owner, schemaVersion: 2, settings: {} });
const setRollout = open => env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'config', 'rollout'), { open }); });
const addPilot = email => env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'pilotEmails', email), { note: 'pilot' }); });

test('rollout: with no gate configured anyone signed in can create a household (the default)', async () => {
  await assertSucceeds(setDoc(doc(as('carol'), 'households', 'c1'), newHh('carol')));
});

test('rollout: when the pilot gate is closed only listed, verified emails can create households', async () => {
  await setRollout(false); await addPilot('pilot@example.com');
  await assertFails(setDoc(doc(as('carol'), 'households', 'c1'), newHh('carol')));                                          // no email
  await assertFails(setDoc(doc(asEmail('carol', 'carol@example.com'), 'households', 'c1'), newHh('carol')));                // not on the list
  await assertFails(setDoc(doc(asEmail('pat', 'pilot@example.com', false), 'households', 'p1'), newHh('pat')));            // email not verified
  await assertSucceeds(setDoc(doc(asEmail('pat', 'pilot@example.com'), 'households', 'p1'), newHh('pat')));
  await assertSucceeds(setDoc(doc(asEmail('pat2', 'Pilot@Example.com'), 'households', 'p2'), newHh('pat2')));              // matching ignores case
});

test('rollout: opening the gate lets everyone create again', async () => {
  await setRollout(false);
  await assertFails(setDoc(doc(as('carol'), 'households', 'c1'), newHh('carol')));
  await setRollout(true);
  await assertSucceeds(setDoc(doc(as('carol'), 'households', 'c1'), newHh('carol')));
});

test('rollout: a closed gate does not stop an existing household or a valid invite', async () => {
  await setRollout(false);
  await assertSucceeds(updateDoc(doc(as('owner'), 'households', H), { name: 'Flat renamed' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'households', H)));
  await assertSucceeds(joinBatch(as('dave'), 'dave', 'goodcode'));
});

test('rollout: the gate and the pilot list cannot be read or changed from the app', async () => {
  await setRollout(false); await addPilot('pilot@example.com');
  for (const who of [as('owner'), asEmail('pat', 'pilot@example.com'), as(null)]) {
    await assertFails(getDoc(doc(who, 'config', 'rollout')));
    await assertFails(setDoc(doc(who, 'config', 'rollout'), { open: true }));
    await assertFails(getDoc(doc(who, 'pilotEmails', 'pilot@example.com')));
    await assertFails(setDoc(doc(who, 'pilotEmails', 'me@example.com'), { note: 'let me in' }));
  }
});

const fb = (o = {}) => ({ householdId: H, topic: 'roles', rating: 4, comment: 'Clear enough', month: '2026-12', createdBy: 'alice', createdAt: serverTimestamp(), ...o });

test('feedback: an active member can send one note per topic and month, and edit it', async () => {
  const a = as('alice');
  await assertSucceeds(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb()));
  await assertSucceeds(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ rating: 2, comment: 'Changed my mind' })));
  await assertSucceeds(setDoc(doc(a, 'feedback', 'alice_splits_2026-12'), fb({ topic: 'splits' })));
  await assertSucceeds(setDoc(doc(a, 'feedback', 'alice_other_2026-11'), fb({ topic: 'other', month: '2026-11', comment: '' })));
});

test('feedback: wrong person, household, shape, size or id is refused', async () => {
  const a = as('alice');
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ createdBy: 'owner' })));                         // not you
  await assertFails(setDoc(doc(as('owner'), 'feedback', 'alice_roles_2026-12'), fb({ createdBy: 'owner' })));               // id must start with your uid
  await assertFails(setDoc(doc(as('bob'), 'feedback', 'bob_roles_2026-12'), fb({ createdBy: 'bob' })));                     // removed member
  await assertFails(setDoc(doc(as('carol'), 'feedback', 'carol_roles_2026-12'), fb({ createdBy: 'carol' })));               // not in the household
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ householdId: 'h2' })));                          // a household she is not in
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ topic: 'salary' })));
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ rating: 6 })));
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ rating: 0 })));
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ rating: 3.5 })));
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ comment: 'x'.repeat(501) })));
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ extra: 'field' })));
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ month: '2026-13' })));
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-11'), fb()));                                                // id month does not match
  await assertFails(setDoc(doc(a, 'feedback', 'alice_roles_2026-12'), fb({ createdAt: Timestamp.fromMillis(0) })));          // must be server time
  await assertFails(setDoc(doc(as(null), 'feedback', 'x'), fb()));
});

test('feedback: people read and delete only their own notes; nobody reads anyone else\'s', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'feedback', 'alice_roles_2026-12'), fb()));
  await assertSucceeds(setDoc(doc(as('owner'), 'feedback', 'owner_roles_2026-12'), fb({ createdBy: 'owner', comment: 'owner note' })));
  await assertSucceeds(getDoc(doc(as('alice'), 'feedback', 'alice_roles_2026-12')));
  await assertFails(getDoc(doc(as('owner'), 'feedback', 'alice_roles_2026-12')));                                            // even the household owner
  await assertFails(getDocs(collection(as('alice'), 'feedback')));                                                           // no blanket listing
  const mine = await assertSucceeds(getDocs(query(collection(as('alice'), 'feedback'), where('createdBy', '==', 'alice'))));
  assert.equal(mine.size, 1);
  await assertFails(deleteDoc(doc(as('owner'), 'feedback', 'alice_roles_2026-12')));
  await assertSucceeds(deleteDoc(doc(as('alice'), 'feedback', 'alice_roles_2026-12')));
});

// ---------- owner-based access control (rules v6) ----------
const MODS = (o = {}) => ({ food: 'off', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit', ...o });
async function seedMember(uid, modules, extra = {}) {
  await env.withSecurityRulesDisabled(async ctx => {
    const m = { displayName: uid, role: 'member', status: 'active', joinedMonth: '2026-12', ...extra };
    if (modules !== undefined) m.modules = modules;
    await setDoc(doc(ctx.firestore(), 'households', H, 'members', uid), m);
  });
}
async function seedData() {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'households', H, 'foodEntries', 'fo1'), food({ createdBy: 'owner', paidBy: 'owner', participants: ['owner'] }));
    for (const c of ['rent', 'water', 'electricity', 'act']) await setDoc(doc(db, 'households', H, 'months', '2026-12', 'bills', c), bill(c, { updatedBy: 'owner' }));
  });
}
const mref = (db, uid) => doc(db, 'households', H, 'members', uid);
const foodCol = db => collection(db, 'households', H, 'foodEntries');
const billRef = (db, c) => doc(db, 'households', H, 'months', '2026-12', 'bills', c);

test('access: a tenant with no settings gets the bills but not the owner food (defaults)', async () => {
  await seedMember('ravi'); await seedData();
  const db = as('ravi');
  await assertFails(getDocs(foodCol(db)));
  await assertFails(getDoc(doc(db, 'households', H, 'foodEntries', 'fo1')));
  await assertFails(setDoc(doc(db, 'households', H, 'foodEntries', 'x1'), food({ createdBy: 'ravi', paidBy: 'ravi', participants: ['ravi'] })));
  for (const c of ['rent', 'water', 'electricity', 'act']) await assertSucceeds(getDoc(billRef(db, c)));
});

test('access: the owner always has full access, including food', async () => {
  await seedData();
  const db = as('owner');
  await assertSucceeds(getDocs(foodCol(db)));
  await assertSucceeds(getDoc(billRef(db, 'electricity')));
  await assertSucceeds(setDoc(doc(db, 'households', H, 'foodEntries', 'o2'), food({ createdBy: 'owner', paidBy: 'owner', participants: ['owner'] })));
});

test('access: per module levels (off, view, edit) are enforced on reads and writes', async () => {
  await seedMember('mia', MODS({ food: 'view', electricity: 'off', rent: 'view' })); await seedData();
  const db = as('mia');
  await assertSucceeds(getDocs(foodCol(db)));                                     // food view: can read
  await assertFails(setDoc(doc(db, 'households', H, 'foodEntries', 'm1'), food({ createdBy: 'mia', paidBy: 'mia', participants: ['mia'] })));   // but not write
  await assertFails(getDoc(billRef(db, 'electricity')));                           // off: cannot read
  await assertSucceeds(getDoc(billRef(db, 'rent')));                               // view: can read
  await assertFails(updateDoc(billRef(db, 'rent'), { ...bill('rent', { version: 2, updatedBy: 'mia' }) }));   // view: cannot write
  await assertSucceeds(getDoc(billRef(db, 'water')));                              // edit
  await assertSucceeds(updateDoc(billRef(db, 'water'), { ...bill('water', { version: 2, updatedBy: 'mia' }) }));
  await assertSucceeds(getDoc(billRef(db, 'act')));                                // internet maps to the act bill
});

test('access: the act bill follows the internet module', async () => {
  await seedMember('ivy', MODS({ internet: 'off' })); await seedData();
  await assertFails(getDoc(billRef(as('ivy'), 'act')));
  await assertSucceeds(getDoc(billRef(as('ivy'), 'rent')));
  await seedMember('ivy', MODS({ internet: 'view' }));
  await assertSucceeds(getDoc(billRef(as('ivy'), 'act')));
  await assertFails(updateDoc(billRef(as('ivy'), 'act'), bill('act', { version: 2, updatedBy: 'ivy' })));
});

test('access: only the owner changes modules, only for another active member, only that field', async () => {
  await seedMember('ravi');
  const set = (uid, mods, extra = {}) => updateDoc(mref(as(uid.by), uid.to), { modules: mods, ...extra });
  await assertSucceeds(set({ by: 'owner', to: 'ravi' }, MODS({ food: 'view' })));
  await assertFails(set({ by: 'ravi', to: 'ravi' }, MODS({ food: 'edit' })));              // self-grant
  await assertFails(set({ by: 'alice', to: 'ravi' }, MODS({ food: 'edit' })));             // another tenant
  await assertFails(set({ by: 'owner', to: 'owner' }, MODS()));                            // owner never edits own
  await assertFails(set({ by: 'owner', to: 'bob' }, MODS()));                              // removed member
  await assertFails(set({ by: 'owner', to: 'ravi' }, MODS({ food: 'admin' })));            // bad level
  await assertFails(set({ by: 'owner', to: 'ravi' }, { ...MODS(), secrets: 'edit' }));     // unknown module
  await assertFails(set({ by: 'owner', to: 'ravi' }, 'edit'));                             // not a map
  await assertFails(set({ by: 'owner', to: 'ravi' }, MODS(), { role: 'owner' }));          // modules + role together
  await assertFails(set({ by: 'owner', to: 'ravi' }, MODS(), { status: 'removed' }));      // modules + status together
  await assertFails(set({ by: 'outsider', to: 'ravi' }, MODS()));
  await assertFails(updateDoc(mref(as(null), 'ravi'), { modules: MODS() }));
});

test('access: a joining tenant gets exactly the modules on the invite, and cannot choose their own', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'households', H, 'invites', 'preset1'), { createdBy: 'owner', createdAt: Timestamp.now(), expiresAt: hourFromNow(24), used: false, modules: MODS({ rent: 'view' }) });
  });
  await assertFails(joinBatch(as('eve'), 'eve', 'preset1', {}, { modules: MODS({ food: 'edit' }) }));      // grants self food
  await assertFails(joinBatch(as('eve'), 'eve', 'preset1', {}, {}));                                      // drops the preset (tries for defaults)
  await assertSucceeds(joinBatch(as('eve'), 'eve', 'preset1', {}, { modules: MODS({ rent: 'view' }) }));  // exactly the preset
  await assertFails(getDocs(foodCol(as('eve'))));
  // an invite without modules cannot be used to join with modules
  await assertFails(joinBatch(as('fay'), 'fay', 'goodcode', {}, { modules: MODS({ food: 'edit' }) }));
  await assertSucceeds(joinBatch(as('fay'), 'fay', 'goodcode', {}, {}));
});

test('access: invites accept only well-formed modules', async () => {
  const mk = o => ({ createdBy: 'owner', createdAt: serverTimestamp(), expiresAt: hourFromNow(24), used: false, ...o });
  await assertSucceeds(setDoc(doc(as('owner'), 'households', H, 'invites', 'p1'), mk({ modules: MODS() })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'invites', 'p2'), mk({ modules: MODS({ food: 'all' }) })));
  await assertFails(setDoc(doc(as('owner'), 'households', H, 'invites', 'p3'), mk({ modules: { admin: 'edit' } })));
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'invites', 'p4'), mk({ createdBy: 'alice', modules: MODS() })));
});

test('access: a removed member rejoins with the new invite modules, not their old ones', async () => {
  await seedMember('bob', MODS({ food: 'edit' }), { status: 'removed' });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'households', H, 'invites', 'rej'), { createdBy: 'owner', createdAt: Timestamp.now(), expiresAt: hourFromNow(24), used: false, modules: MODS() });
  });
  const rejoin = mods => { const db = as('bob'); const b = writeBatch(db);
    b.update(doc(db, 'households', H, 'invites', 'rej'), { used: true, usedBy: 'bob' });
    b.update(mref(db, 'bob'), { status: 'active', role: 'member', inviteCode: 'rej', modules: mods }); return b.commit(); };
  await assertFails(rejoin(MODS({ food: 'edit' })));      // keeps the old food access
  await assertSucceeds(rejoin(MODS()));
});

test('access: revoking takes effect on the next request; removed members have nothing', async () => {
  await seedMember('ravi', MODS({ food: 'edit' })); await seedData();
  await assertSucceeds(getDocs(foodCol(as('ravi'))));
  await updateDoc(mref(as('owner'), 'ravi'), { modules: MODS({ food: 'off' }) });
  await assertFails(getDocs(foodCol(as('ravi'))));
  await assertFails(setDoc(doc(as('ravi'), 'households', H, 'foodEntries', 'late'), food({ createdBy: 'ravi', paidBy: 'ravi', participants: ['ravi'] })));
});

test('access: modules in one household never grant anything in another', async () => {
  await seedMember('ravi', MODS({ food: 'edit' }));
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'households', 'h2', 'foodEntries', 'z1'), { ...food({ householdId: 'h2', createdBy: 'zed', paidBy: 'zed', participants: ['zed'] }) }); });
  await assertFails(getDoc(doc(as('ravi'), 'households', 'h2', 'foodEntries', 'z1')));
  await assertFails(getDocs(collection(as('ravi'), 'households', 'h2', 'foodEntries')));
});

test('access: ownership transfer gives the new owner full access at once', async () => {
  await seedMember('ravi', MODS()); await seedData();
  await assertFails(getDocs(foodCol(as('ravi'))));
  const db = as('owner'); const b = writeBatch(db);
  b.update(doc(db, 'households', H), { ownerUid: 'ravi' });
  b.update(mref(db, 'ravi'), { role: 'owner' }); b.update(mref(db, 'owner'), { role: 'member' });
  await assertSucceeds(b.commit());
  await assertSucceeds(getDocs(foodCol(as('ravi'))));
  await assertFails(getDocs(foodCol(as('owner'))));   // the old owner is now a tenant with the default (no food)
});

test('access: personal meal ticks are refused when the owner turned food off for that person', async () => {
  const meal = d => ({ date: d, month: d.slice(0, 7), afternoon: true, evening: false, updatedAt: serverTimestamp() });
  await seedMember('ravi', MODS());
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'users', 'ravi'), { householdId: H }); await setDoc(doc(ctx.firestore(), 'users', 'owner'), { householdId: H }); });
  await assertFails(setDoc(doc(as('ravi'), 'users', 'ravi', 'meals', '2026-12-08'), meal('2026-12-08')));
  await assertSucceeds(setDoc(doc(as('owner'), 'users', 'owner', 'meals', '2026-12-08'), meal('2026-12-08')));
  await updateDoc(mref(as('owner'), 'ravi'), { modules: MODS({ food: 'edit' }) });
  await assertSucceeds(setDoc(doc(as('ravi'), 'users', 'ravi', 'meals', '2026-12-08'), meal('2026-12-08')));
  // a person with no household pointer is unaffected
  await assertSucceeds(setDoc(doc(as('solo'), 'users', 'solo', 'meals', '2026-12-08'), meal('2026-12-08')));
});

test('access: month lock still wins over edit access', async () => {
  await seedMember('ravi', MODS({ food: 'edit' }));
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'households', H, 'months', '2026-12'), { householdId: H, locked: true, lockedBy: 'owner', lockedAt: Timestamp.now() }); });
  await assertFails(setDoc(doc(as('ravi'), 'households', H, 'foodEntries', 'lk'), food({ createdBy: 'ravi', paidBy: 'ravi', participants: ['ravi'] })));
  await assertFails(setDoc(billRef(as('ravi'), 'rent'), bill('rent', { updatedBy: 'ravi' })));
});

test('access: audit stays owner-only and members still see the roster', async () => {
  await seedMember('ravi');
  await assertFails(getDocs(collection(as('ravi'), 'households', H, 'audit')));
  await assertSucceeds(getDocs(collection(as('ravi'), 'households', H, 'members')));
});

test('access: creating a brand-new bill needs edit access to that bill (view and hidden are refused)', async () => {
  await seedMember('vic', MODS({ rent: 'view', water: 'off', electricity: 'edit' }));
  const fresh = (db, c) => setDoc(doc(db, 'households', H, 'months', '2027-01', 'bills', c), bill(c, { month: '2027-01', updatedBy: 'vic' }));
  await assertFails(fresh(as('vic'), 'rent'));          // view only
  await assertFails(fresh(as('vic'), 'water'));         // hidden
  await assertSucceeds(fresh(as('vic'), 'electricity'));// edit
  await seedMember('vic', MODS({ internet: 'view' }));
  await assertFails(fresh(as('vic'), 'act'));          // internet view only: the act bill follows it
});

// ---------- owner Settings screen ----------
const appDoc = (o = {}) => ({ householdId: H, version: 1, menus: {}, labels: {}, updatedBy: 'owner', updatedAt: serverTimestamp(), ...o });
const appRef = db => doc(db, 'households', H, 'settings', 'app');
const rateRef = (db, m = '2026-12') => doc(db, 'households', H, 'rates', m);
const rates = (o = {}) => ({ householdId: H, rent: 700000, updatedBy: 'owner', updatedAt: serverTimestamp(), ...o });
const setMenus = menus => env.withSecurityRulesDisabled(ctx => setDoc(appRef(ctx.firestore()), { householdId: H, version: 1, menus, labels: {} }));

test('settings: only the owner writes; members read; outsiders get nothing', async () => {
  await assertFails(setDoc(appRef(as('alice')), appDoc({ updatedBy: 'alice' })));
  await assertFails(setDoc(rateRef(as('alice')), rates({ updatedBy: 'alice' })));
  await assertSucceeds(setDoc(appRef(as('owner')), appDoc({ menus: { food: false }, labels: { rent: 'House rent' } })));
  await assertSucceeds(setDoc(rateRef(as('owner')), rates()));
  await assertSucceeds(getDoc(appRef(as('alice'))));
  await assertSucceeds(getDocs(collection(as('alice'), 'households', H, 'rates')));
  await assertFails(getDoc(appRef(as('carol'))));
  await assertFails(getDoc(rateRef(as('bob'))));
  await assertFails(deleteDoc(appRef(as('owner'))));
});

test('settings: types, ranges, unknown keys and stale versions are refused', async () => {
  const o = as('owner');
  for (const bad of [{ version: 2 }, { menus: { settings: false } }, { menus: { food: 'no' } }, { labels: { rent: '' } }, { labels: { rent: 'x'.repeat(41) } }, { labels: { other: 'x' } }, { extra: 1 }])
    await assertFails(setDoc(appRef(o), appDoc(bad)));
  await assertSucceeds(setDoc(appRef(o), appDoc()));
  await assertFails(setDoc(appRef(o), appDoc()));                        // version did not go up
  await assertSucceeds(setDoc(appRef(o), appDoc({ version: 2 })));
  for (const bad of [{ rent: -1 }, { rent: 100000001 }, { rent: 1.5 }, { rent: '7000' }, { electricityRate: 0 }, { electricityRate: 10001 }, { afternoon: 7050 }, { bogus: 1 }])
    await assertFails(setDoc(rateRef(o), rates(bad)));
  await assertFails(setDoc(rateRef(o, '2026-13'), rates()));
  await assertSucceeds(setDoc(rateRef(o), rates({ water: 0, electricityRate: 800, actQuarter: 247446, afternoon: 7000, evening: 8000 })));
});

test('settings: a switched-off menu refuses new entries from everyone and leaves the other menus alone', async () => {
  const rentBill = (db, c, who) => setDoc(doc(db, 'households', H, 'months', '2027-02', 'bills', c), bill(c, { month: '2027-02', updatedBy: who }));
  await setMenus({ rent: false, food: false });
  for (const who of ['owner', 'alice']) {
    await assertFails(rentBill(as(who), 'rent', who));
    await assertFails(rentBill(as(who), 'water', who));
    await assertFails(setDoc(doc(as(who), 'households', H, 'foodEntries', 'off-' + who), food({ createdBy: who, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), version: 1, deleted: false })));
  }
  await assertSucceeds(rentBill(as('alice'), 'electricity', 'alice'));
  await assertSucceeds(rentBill(as('alice'), 'act', 'alice'));
  await setMenus({ act: false });
  await assertFails(setDoc(doc(as('alice'), 'households', H, 'months', '2027-03', 'bills', 'act'), bill('act', { month: '2027-03', updatedBy: 'alice' })));
  await assertSucceeds(rentBill(as('alice'), 'rent', 'alice'));
});

// ---------- rules v8 ----------
test('access: view-only food still lets a person save their own meal ticks; hidden or switched off does not', async () => {
  const tick = () => ({ date: '2026-12-08', month: '2026-12', afternoon: true, evening: false, updatedAt: serverTimestamp() });
  await seedMember('ravi', MODS({ food: 'view' }));
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'users', 'ravi'), { householdId: H }); });
  const ref = () => doc(as('ravi'), 'users', 'ravi', 'meals', '2026-12-08');
  await assertSucceeds(setDoc(ref(), tick()));
  await assertSucceeds(setDoc(ref(), { ...tick(), afternoon: false }));
  await assertFails(setDoc(doc(as('ravi'), 'households', H, 'foodEntries', 'v1'), food({ createdBy: 'ravi', paidBy: 'ravi', participants: ['ravi'] })));   // shared food stays view only
  await setMenus({ food: false });
  await assertFails(setDoc(ref(), tick()));
  await setMenus({});
  await updateDoc(mref(as('owner'), 'ravi'), { modules: MODS({ food: 'off' }) });
  await assertFails(setDoc(ref(), tick()));
});

test('members: a returning person needs a text display name of 1 to 60 characters', async () => {
  const rejoin = displayName => { const db = as('bob'); const b = writeBatch(db);
    b.update(doc(db, 'households', H, 'invites', 'goodcode'), { used: true, usedBy: 'bob' });
    b.update(mref(db, 'bob'), { status: 'active', role: 'member', inviteCode: 'goodcode', displayName }); return b.commit(); };
  for (const bad of [12345, { first: 'B' }, ['Bob'], true, null, '', 'x'.repeat(61)]) await assertFails(rejoin(bad));
  await assertSucceeds(rejoin('Bob again'));
});

test('members: the owner can remove people but cannot put anyone back without their invite', async () => {
  const bob = () => mref(as('owner'), 'bob');
  await assertFails(updateDoc(bob(), { status: 'active' }));
  await assertFails(updateDoc(bob(), { status: 'active', removedAt: serverTimestamp() }));
  await assertFails(updateDoc(bob(), { status: 'banana' }));
  await assertFails(getDoc(doc(as('bob'), 'households', H)));
  await assertSucceeds(updateDoc(mref(as('owner'), 'alice'), { status: 'removed', removedAt: serverTimestamp() }));
});

test('weights: only whole numbers from 1 to 20, on food and bills', async () => {
  const a = as('alice');
  const entry = (id, w) => setDoc(doc(a, 'households', H, 'foodEntries', id), food({ weights: { alice: 1, owner: w } }));
  let i = 0;
  for (const bad of [0, -1, 21, 1000000, 1.5, 'x', true, null]) await assertFails(entry('bad' + i++, bad));
  await assertSucceeds(entry('low', 1));
  await assertSucceeds(entry('high', 20));
  await assertFails(setDoc(doc(a, 'households', H, 'months', '2026-12', 'bills', 'rent'), bill('rent', { weights: { owner: 1000000 } })));
  await assertSucceeds(setDoc(doc(a, 'households', H, 'months', '2026-12', 'bills', 'rent'), bill('rent', { weights: { owner: 20 } })));
});

test('weights: an entry that already holds bad weights can still be deleted by dropping them', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'households', H, 'foodEntries', 'junk'), { ...food({ weights: { owner: 1000000 } }), createdAt: Timestamp.now(), updatedAt: Timestamp.now() }); });
  const ref = doc(as('owner'), 'households', H, 'foodEntries', 'junk');
  const cur = (await getDoc(ref)).data();
  const gone = { ...cur, deleted: true, version: 2, updatedAt: serverTimestamp() };
  await assertFails(setDoc(ref, gone));
  const { weights, ...clean } = gone;          // what store-firebase deleteFood writes
  await assertSucceeds(setDoc(ref, clean));
});

// ---- Your own bill columns and menu name: users/{uid}/billColumns, billAmounts, prefs ---------------------
const COL = 'cabc123defg';
const column = (o = {}) => ({ name: 'Maintenance', order: 1, hidden: false, every: { '2026-12': 50000 }, updatedAt: serverTimestamp(), ...o });
const mine = (uid, list, id) => doc(as(uid), 'users', uid, list, id);

test('own columns: you can write, change and read your own', async () => {
  await assertSucceeds(setDoc(mine('alice', 'billColumns', COL), column()));
  await assertSucceeds(setDoc(mine('alice', 'billColumns', COL), column({ hidden: true, every: { '2026-12': null } })));
  await assertSucceeds(setDoc(mine('alice', 'billAmounts', '2026-12_' + COL), { paise: 1250, updatedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(mine('alice', 'billAmounts', '2026-12_' + COL), { paise: null, updatedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(mine('alice', 'prefs', 'app'), { actName: 'Airtel', updatedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(mine('alice', 'prefs', 'app'), { actName: '', updatedAt: serverTimestamp() }));
  await assertSucceeds(getDocs(collection(as('alice'), 'users', 'alice', 'billColumns')));
});

test('own columns: nobody else can read or write them, not even the household owner', async () => {
  await assertSucceeds(setDoc(mine('alice', 'billColumns', COL), column()));
  for (const who of ['owner', 'zed', null]) {
    for (const list of ['billColumns', 'billAmounts', 'prefs']) await assertFails(getDocs(collection(as(who), 'users', 'alice', list)));
    await assertFails(setDoc(doc(as(who), 'users', 'alice', 'billColumns', COL), column()));
    await assertFails(setDoc(doc(as(who), 'users', 'alice', 'prefs', 'app'), { actName: 'x', updatedAt: serverTimestamp() }));
    await assertFails(deleteDoc(doc(as(who), 'users', 'alice', 'billColumns', COL)));
  }
});

test('own columns: malformed documents are refused', async () => {
  for (const bad of [{ name: '' }, { name: 'x'.repeat(31) }, { name: 5 }, { order: -1 }, { order: 1.5 }, { hidden: 'no' }, { every: 5 }, { extra: 1 }, { updatedAt: Timestamp.fromMillis(0) }]) {
    await assertFails(setDoc(mine('alice', 'billColumns', COL), column(bad)));
  }
  await assertFails(setDoc(mine('alice', 'billColumns', 'Bad id'), column()));
  for (const paise of [-1, 1.5, '5', 1000000001]) await assertFails(setDoc(mine('alice', 'billAmounts', '2026-12_' + COL), { paise, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(mine('alice', 'billAmounts', '2026-13_' + COL), { paise: 1, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(mine('alice', 'prefs', 'other'), { actName: 'x', updatedAt: serverTimestamp() }));
  await assertFails(setDoc(mine('alice', 'prefs', 'app'), { actName: 'x'.repeat(31), updatedAt: serverTimestamp() }));
});

test('own columns: one part can be changed without touching the rest; a column that is not there cannot be made from a part', async () => {
  await assertSucceeds(setDoc(mine('alice', 'billColumns', COL), column()));
  await assertSucceeds(setDoc(mine('alice', 'billColumns', COL), { every: { '2027-01': 700 }, updatedAt: serverTimestamp() }, { merge: true }));
  await assertSucceeds(setDoc(mine('alice', 'billColumns', COL), { name: 'Society', updatedAt: serverTimestamp() }, { merge: true }));
  const d = (await getDoc(mine('alice', 'billColumns', COL))).data();
  assert.deepEqual([d.name, d.every['2026-12'], d.every['2027-01']], ['Society', 50000, 700]);
  await assertFails(setDoc(mine('alice', 'billColumns', 'cabsent0000'), { name: 'Part', updatedAt: serverTimestamp() }, { merge: true }));
});

test('own columns: their owner can delete them (delete my account)', async () => {
  await assertSucceeds(setDoc(mine('alice', 'billColumns', COL), column()));
  await assertSucceeds(deleteDoc(mine('alice', 'billColumns', COL)));
});
