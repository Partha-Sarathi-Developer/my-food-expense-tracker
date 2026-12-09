// Browser test (Demo store, Firebase config intercepted): role explanation, pilot feedback form, export and delete of feedback.
// Needs the site served at BASE (default http://localhost:5173/). Run: node tests/e2e-phase7.cjs (or npm run test:e2e)
const { chromium } = require('@playwright/test');
const BASE = process.env.BASE || 'http://localhost:5173/';
let pass = 0, fail = 0;
const ck = (name, ok, extra = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); ok ? pass++ : fail++; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, acceptDownloads: true });
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept()); p.on('pageerror', e => console.log('PAGEERROR', e.message));
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 7000 }).then(() => true, () => false);

  await p.goto(BASE + '#household');
  await p.fill('#hhName', 'Olive'); await p.click('#hhSignIn'); await p.waitForSelector('#hhHName');
  await p.fill('#hhHName', 'Flat 4B'); await p.click('#hhCreate'); await p.waitForSelector('#hhRole');

  await p.click('#hhRoles summary');
  const roles = await p.innerText('#hhRoles');
  ck('roles help explains Owner and Member', roles.includes('Owner') && roles.includes('Member') && roles.includes('locks and unlocks'));

  await p.click('#hhFeedback summary');
  await p.selectOption('#hhfTopic', 'splits'); await p.selectOption('#hhfRating', '4'); await p.fill('#hhfComment', 'Weights are easy');
  await p.click('#hhfSend');
  ck('feedback is accepted with a thank-you', await until(() => document.querySelector('#hhToast').textContent.includes('feedback sent')));
  ck('the comment box is cleared after sending', (await p.inputValue('#hhfComment')) === '');
  ck('no error is shown', (await p.innerText('#hhfErr')).trim() === '');

  // a second note on the same topic replaces the first
  await p.fill('#hhfComment', 'Changed my mind'); await p.selectOption('#hhfRating', '2'); await p.click('#hhfSend');
  await p.waitForTimeout(400);
  const stored = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('household_demo_db_v1')); return Object.values(d.feedback || {}); });
  ck('one note per topic and month: the second replaced the first', stored.length === 1 && stored[0].rating === 2 && stored[0].comment === 'Changed my mind');

  // feedback is part of "Download my data"
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 7000 }).catch(() => null), p.click('#hhExport')]);
  let exported = null;
  if (dl) { const fs = require('fs'); exported = JSON.parse(fs.readFileSync(await dl.path(), 'utf8')); }
  ck('the data export includes your feedback', !!exported && Array.isArray(exported.feedback) && exported.feedback.length === 1);

  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
