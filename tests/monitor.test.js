// The error monitor must never carry personal data and must stay silent unless an https endpoint is configured.
import test from 'node:test';
import assert from 'node:assert/strict';

const { describeError, whereFrom, report, installMonitor, _reset } = await import('../household/monitor.js');

const PERSONAL = ['Olive', 'olive@example.com', 'Groceries', '123.45', 'u_abc123', 'h_xyz789'];
const nastyError = () => {
  const e = new TypeError('Cannot read Olive olive@example.com owes 123.45 for Groceries in h_xyz789');
  e.stack = 'TypeError: Olive olive@example.com 123.45\n    at https://site.example/?join=h_xyz789.code#u_abc123';
  return e;
};

test('a report holds kind, code, file:line, env and versions, and nothing else', () => {
  const e = nastyError(); e.code = 'permission-denied';
  const r = describeError(e, 'https://site.example/household/app.js?join=h_xyz789.secret#u_abc123', 412, { env: 'production' });
  assert.deepEqual(Object.keys(r).sort(), ['code', 'env', 'kind', 'rules', 'schema', 'where']);
  assert.equal(r.kind, 'TypeError'); assert.equal(r.code, 'permission-denied'); assert.equal(r.where, 'app.js:412'); assert.equal(r.env, 'production');
  const text = JSON.stringify(r);
  for (const p of PERSONAL) assert.ok(!text.includes(p), 'report leaks ' + p);
  assert.ok(!/join=|https?:|secret|stack|message/i.test(text));
});

test('odd inputs are dropped, not passed through', () => {
  assert.equal(whereFrom('https://x/y/<script>.js', 5), 'unknown');
  assert.equal(whereFrom('', 5), 'unknown');
  assert.equal(whereFrom('app.js?user=Olive', 0), 'app.js');
  const weird = { name: 'Olive owes 12.50', code: 'a b@c.com' };           // a name or code with spaces or symbols is not a kind
  const r = describeError(weird, 'app.js', 1, { env: 'prod uction' });
  assert.equal(r.kind, 'Error'); assert.equal(r.code, undefined); assert.equal(r.env, 'unknown');
  assert.equal(describeError(undefined, undefined, undefined).kind, 'Error');
  assert.equal(describeError('Olive failed', 'app.js', 1).kind, 'Error');   // a thrown string is ignored entirely
});

test('nothing is sent without an https endpoint', () => {
  _reset();
  const beacons = []; const nav = { sendBeacon: (u, b) => { beacons.push([u, b]); return true; } };
  const rep = describeError(nastyError(), 'app.js', 1, { env: 'production' });
  assert.equal(report(null, rep, nav), false);
  assert.equal(report('', rep, nav), false);
  assert.equal(report('http://insecure.example/log', rep, nav), false);
  assert.equal(beacons.length, 0);
  assert.equal(report('https://logs.example/e', rep, nav), true);
  assert.equal(beacons.length, 1);
  for (const p of PERSONAL) assert.ok(!beacons[0][1].includes(p));
});

test('duplicates are dropped and at most five distinct reports go out per page load', () => {
  _reset();
  const sent = []; const nav = { sendBeacon: (u, b) => { sent.push(b); return true; } };
  const one = describeError(new Error('x'), 'app.js', 10);
  assert.equal(report('https://logs.example/e', one, nav), true);
  assert.equal(report('https://logs.example/e', one, nav), false);          // same error again
  for (let i = 1; i <= 8; i++) report('https://logs.example/e', describeError(new Error('x'), 'app.js', 10 + i), nav);
  assert.equal(sent.length, 5);
});

test('installMonitor does nothing at all when no endpoint is configured', () => {
  const listeners = []; const target = { addEventListener: (t, f) => listeners.push([t, f]) };
  assert.equal(installMonitor({ url: null, env: 'production' }, target), false);
  assert.equal(listeners.length, 0);
  assert.equal(installMonitor({ url: 'https://logs.example/e', env: 'production' }, target), true);
  assert.deepEqual(listeners.map(l => l[0]).sort(), ['error', 'unhandledrejection']);
});

test('window handlers report only the safe fields', () => {
  _reset();
  const sent = []; Object.defineProperty(globalThis, 'navigator', { value: { sendBeacon: (u, b) => { sent.push(b); return true; } }, configurable: true, writable: true });
  const handlers = {}; const target = { addEventListener: (t, f) => { handlers[t] = f; } };
  installMonitor({ url: 'https://logs.example/e', env: 'staging' }, target);
  handlers.error({ error: nastyError(), filename: 'https://site.example/household/app.js?x=Olive', lineno: 77, message: 'Olive 123.45' });
  handlers.unhandledrejection({ reason: Object.assign(new Error('Olive 123.45'), { code: 'unavailable' }) });
  assert.equal(sent.length, 2);
  for (const b of sent) for (const p of PERSONAL) assert.ok(!b.includes(p), 'leak: ' + p);
  assert.equal(JSON.parse(sent[0]).where, 'app.js:77');
  assert.equal(JSON.parse(sent[1]).code, 'unavailable');
  delete globalThis.navigator;
});
