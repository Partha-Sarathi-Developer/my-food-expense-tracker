// Phase 6 consistency checks: versions, hosting headers, project aliases, deploy workflow, error monitor.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const { SCHEMA_VERSION, RULES_VERSION } = await import('../household/version.js');

test('versions: firestore.rules, version.js and the changelog agree', () => {
  const m = /Rules version: (\d+) \(data schema (\d+)\)/.exec(read('firestore.rules'));
  assert.ok(m, 'firestore.rules needs a "Rules version: N (data schema M)" line');
  assert.equal(Number(m[1]), RULES_VERSION);
  assert.equal(Number(m[2]), SCHEMA_VERSION);
  const row = new RegExp('^\\| ' + RULES_VERSION + ' \\| ' + SCHEMA_VERSION + ' \\| .+ \\|$', 'm');
  assert.match(read('OPERATIONS.md'), row, 'OPERATIONS.md changelog has no row for rules ' + RULES_VERSION + ' / schema ' + SCHEMA_VERSION);
});

test('versions: stores stamp new households with SCHEMA_VERSION, never a hard-coded number', () => {
  for (const f of ['household/store-firebase.js', 'household/store-demo.js']) {
    const t = read(f);
    assert.match(t, /SCHEMA_VERSION/, f);
    assert.ok(!/schemaVersion: \d/.test(t) && !/schemaVersion = \d/.test(t), f + ' hard-codes a schema number');
  }
});

test('hosting: security headers are present and the deploy leaves out tests, dependencies and rules', () => {
  const fb = JSON.parse(read('firebase.json'));
  const h = Object.fromEntries(fb.hosting.headers.find(x => x.source === '**').headers.map(x => [x.key, x.value]));
  assert.match(h['Strict-Transport-Security'], /max-age=\d{7,}/);
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['X-Frame-Options'], 'DENY');
  assert.equal(h['Referrer-Policy'], 'no-referrer');
  assert.ok(h['Permissions-Policy']);
  const csp = h['Content-Security-Policy'] || h['Content-Security-Policy-Report-Only'];
  assert.ok(csp, 'a CSP (or report-only CSP) is required');
  assert.ok(!/unsafe-eval/.test(csp) && /object-src 'none'/.test(csp) && /frame-ancestors 'none'/.test(csp));
  assert.ok(!/\bhttp:\/\//.test(csp), 'CSP must not allow plain http sources');
  const ignore = fb.hosting.ignore.join(' ');
  for (const needle of ['node_modules', 'tests', '.github', 'firestore.rules', '*.md']) assert.ok(ignore.includes(needle), 'hosting.ignore should skip ' + needle);
  assert.ok(fb.emulators.firestore.port && fb.firestore.rules === 'firestore.rules', 'emulator and rules settings must survive');
});

test('hosting: a deploy uploads only the site, never the repository history or the CI credential file', () => {
  // The real file lister firebase deploy uses, over a folder shaped like the CI workspace after checkout and auth.
  const { listFiles } = createRequire(import.meta.url)('firebase-tools/lib/listFiles');
  const site = ['household/app.js', 'household/config/production.js', 'index.html', 'menu/menu.js'];
  const private_ = ['gha-creds-0123456789abcdef.json', '.git/config', '.git/logs/HEAD', '.git/objects/ab/cdef', '.github/workflows/deploy.yml', '.firebaserc', '.gitignore',
    'node_modules/x/index.js', 'tests/a.test.js', 'tools/t.cjs', 'screenshots/s.png', 'hh-shot.png', 'firestore-debug.log', 'household/debug.log', 'firestore.rules', 'firebase.json', 'package.json', 'package-lock.json', 'README.md'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-hosting-'));
  try {
    for (const f of [...site, ...private_]) { fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x'); }
    assert.deepEqual(listFiles(dir, JSON.parse(read('firebase.json')).hosting.ignore).sort(), site);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.match(read('.gitignore'), /^gha-creds-\*\.json$/m, 'the CI credential file must never be committed');
  assert.match(read('.github/workflows/deploy.yml'), /environment:[^\n]*\n\s*steps:\n\s*- uses: actions\/checkout@v4\n\s*with: \{ persist-credentials: false \}/, 'the deploy checkout must not keep the repository token');
});

test('projects: the production alias is the live project and staging never shares it', async () => {
  const rc = JSON.parse(read('.firebaserc'));
  const prod = (await import('../household/config/production.js')).firebaseConfig;
  const stg = (await import('../household/config/staging.js')).firebaseConfig;
  assert.equal(rc.projects.production, prod.projectId);
  assert.ok(!stg || stg.projectId !== prod.projectId, 'staging config points at the production project');
  if (rc.projects.staging) assert.notEqual(rc.projects.staging, rc.projects.production);
});

test('deploy workflow: secrets by reference only, production gated, tests run first', () => {
  const y = read('.github/workflows/deploy.yml');
  assert.match(y, /secrets\.FIREBASE_SERVICE_ACCOUNT/);
  assert.ok(!/private_key|BEGIN (RSA )?PRIVATE KEY|"type":\s*"service_account"/.test(y), 'a credential is written into the workflow');
  assert.match(y, /environment:\s*\$\{\{\s*inputs\.environment\s*\}\}/, 'the job must use the GitHub environment so production needs approval');
  assert.match(y, /github\.ref == 'refs\/heads\/main'/, 'production must deploy from main only');
  assert.match(y, /needs:\s*verify/);
  assert.match(y, /npm run test:rules/);
  assert.match(y, /check-env-config\.cjs/);
  assert.match(y, /workflow_dispatch/);
  assert.ok(!/^\s*(push|pull_request):/m.test(y), 'deploys must be started by a person, not by every push');
});

test('ci workflow still runs all three suites', () => {
  const y = read('.github/workflows/ci.yml');
  for (const cmd of ['npm test', 'npm run test:rules', 'npm run test:e2e']) assert.ok(y.includes(cmd), cmd);
});

test('operations runbook covers budgets, backups, restore and authorized domains', () => {
  const t = read('OPERATIONS.md');
  for (const needle of ['Budget', 'Quotas', 'backups schedules create', 'databases restore', 'Authorized domains', 'Restore rehearsal', 'errorReportUrl']) assert.ok(t.includes(needle), 'OPERATIONS.md is missing: ' + needle);
});
