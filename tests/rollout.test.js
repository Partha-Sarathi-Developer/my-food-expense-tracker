// Phase 7 logic: pilot feedback (validation, Demo store, export and delete), the summary tool, and the rollout plan.
import test from 'node:test';
const FULL = { food: 'edit', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' };   // these tests are about food and bills, so the invited tenant gets full access
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = mem();
globalThis.window = { addEventListener() {}, removeEventListener() {} };

const { cleanFeedback, ValidationError } = await import('../household/validate.js');
const { createDemoStore } = await import('../household/store-demo.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { summarize, render, normalize } = createRequire(import.meta.url)('../tools/summarize-feedback.cjs');
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

// ---- validation ----
test('feedback: topic, rating 1 to 5 and a comment of at most 500 characters', () => {
  assert.deepEqual(cleanFeedback({ topic: 'roles', rating: 4, comment: '  fine  ' }), { topic: 'roles', rating: 4, comment: 'fine' });
  assert.deepEqual(cleanFeedback({ topic: 'splits', rating: '5' }), { topic: 'splits', rating: 5, comment: '' });
  assert.equal(cleanFeedback({ topic: 'other', rating: 1, comment: 'x'.repeat(500) }).comment.length, 500);
  for (const bad of [{ topic: 'salary', rating: 3 }, { rating: 3 }, { topic: 'roles', rating: 0 }, { topic: 'roles', rating: 6 }, { topic: 'roles', rating: 2.5 }, { topic: 'roles', rating: 'x' }, { topic: 'roles', rating: 3, comment: 'x'.repeat(501) }, null]) {
    assert.throws(() => cleanFeedback(bad), ValidationError, JSON.stringify(bad));
  }
});

// ---- Demo store ----
async function person(name) {
  globalThis.sessionStorage = mem();
  const s = createDemoStore(); await s.signIn(name);
  const own = globalThis.sessionStorage;
  return new Proxy(s, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { globalThis.sessionStorage = own; return t[k](...a); } : t[k]) });
}

test('demo: feedback is stored once per topic and month, only for a household you belong to', async () => {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const alice = await person('Alice'); const zed = await person('Zed');
  const hid = await owner.createHousehold('Flat'); const other = await zed.createHousehold('Office');
  await alice.joinHousehold(hid, await owner.createInvite(hid, FULL));
  await alice.sendFeedback(hid, { topic: 'roles', rating: 5, comment: 'clear' });
  await alice.sendFeedback(hid, { topic: 'roles', rating: 2, comment: 'changed my mind' });
  await alice.sendFeedback(hid, { topic: 'splits', rating: 4 });
  const mine = (await alice.exportMyData()).feedback;
  assert.equal(mine.length, 2);
  assert.equal(mine.find(f => f.topic === 'roles').rating, 2);                                       // the second note replaced the first
  await assert.rejects(alice.sendFeedback(other, { topic: 'roles', rating: 3 }), /member|household|allowed/i);   // not hers
  await assert.rejects(alice.sendFeedback(hid, { topic: 'roles', rating: 9 }), ValidationError);
  assert.equal((await owner.exportMyData()).feedback.length, 0);                                     // nobody else's notes appear in an export
});

test('demo: deleting your account deletes your feedback and nobody else\'s', async () => {
  globalThis.localStorage = mem();
  const owner = await person('Olive'); const alice = await person('Alice');
  const hid = await owner.createHousehold('Flat');
  await alice.joinHousehold(hid, await owner.createInvite(hid, FULL));
  await alice.sendFeedback(hid, { topic: 'roles', rating: 3, comment: 'ok' });
  await owner.sendFeedback(hid, { topic: 'roles', rating: 5, comment: 'owner note' });
  await alice.deleteMyAccount();
  const db = JSON.parse(localStorage.getItem('household_demo_db_v1'));
  const left = Object.values(db.feedback);
  assert.equal(left.length, 1);
  assert.equal(left[0].comment, 'owner note');
});

// ---- summary tool ----
const notes = [
  { householdId: 'h1', createdBy: 'a', topic: 'roles', rating: 5, comment: 'clear', month: '2026-12' },
  { householdId: 'h1', createdBy: 'b', topic: 'roles', rating: 2, comment: 'owner vs member confusing', month: '2026-12' },
  { householdId: 'h2', createdBy: 'c', topic: 'splits', rating: 4, comment: '', month: '2026-12' },
  { householdId: 'h2', createdBy: 'c', topic: 'other', rating: 3, comment: 'want reminders', month: '2026-12' },
  { householdId: 'h2', createdBy: 'd', topic: 'bogus', rating: 3 },          // ignored: not a real topic
  { householdId: 'h2', createdBy: 'd', topic: 'roles', rating: 9 },           // ignored: not a real rating
];

test('summary: counts, averages, low ratings and comments per topic', () => {
  const s = summarize(notes);
  assert.equal(s.total, 4); assert.equal(s.households, 2); assert.equal(s.people, 3);
  assert.equal(s.topics.roles.count, 2); assert.equal(s.topics.roles.average, 3.5); assert.equal(s.topics.roles.lowRatings, 1);
  assert.deepEqual(s.topics.roles.histogram, { 1: 0, 2: 1, 3: 0, 4: 0, 5: 1 });
  assert.equal(s.topics.splits.average, 4); assert.deepEqual(s.topics.splits.comments, []);       // empty comments are dropped
  assert.equal(s.topics.other.comments[0].comment, 'want reminders');
  assert.equal(summarize([]).topics.roles.average, null);
  const text = render(s);
  assert.match(text, /ROLES: 2 notes, average 3\.5\/5, 1 rated 1 or 2/);
  assert.ok(!/h1|h2|householdId|createdBy/.test(text), 'the printout must not show ids');
});

test('summary: reads the Firestore REST export format too', () => {
  const rest = { documents: notes.slice(0, 2).map(n => ({ name: 'projects/p/databases/(default)/documents/feedback/x', fields: {
    householdId: { stringValue: n.householdId }, createdBy: { stringValue: n.createdBy }, topic: { stringValue: n.topic },
    rating: { integerValue: String(n.rating) }, comment: { stringValue: n.comment }, month: { stringValue: n.month } } })) };
  assert.equal(normalize(rest).length, 2);
  assert.equal(summarize(rest).topics.roles.average, 3.5);
});

// ---- the plan and the app text ----
test('rollout plan: covers the pilot, the gate, feedback, go/no-go, widening and going back', () => {
  const t = read('ROLLOUT.md');
  for (const needle of ['config', 'rollout', 'pilotEmails', 'open', 'Send feedback', 'summarize-feedback', 'Go / no-go', 'Widening', 'Going back', 'two or three households']) {
    assert.ok(t.toLowerCase().includes(needle.toLowerCase()), 'ROLLOUT.md is missing: ' + needle);
  }
});

test('app: the household screen explains the roles and offers feedback', () => {
  const app = read('household/app.js');
  assert.match(app, /What can each role do\?/);
  assert.match(app, /<strong>Owner<\/strong>/); assert.match(app, /<strong>Member<\/strong>/);
  assert.match(app, /id="hhfSend"/);
});

test('hosting leaves the organiser tools out of the deployed site', () => {
  const fb = JSON.parse(read('firebase.json'));
  assert.ok(fb.hosting.ignore.some(p => p.startsWith('tools')), 'tools/ should not be published');
});
