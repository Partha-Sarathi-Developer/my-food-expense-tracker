// Browser test of the Phase 3 UI in Demo mode (the Firebase config is intercepted, so no live project is touched).
// Needs the site served at http://localhost:5173/ (or set BASE) and Playwright's Chromium: npx playwright install chromium
// Run: node tests/e2e-phase3.cjs
const { chromium } = require('@playwright/test');
const BASE = process.env.BASE || 'http://localhost:5173/';
let pass = 0, fail = 0;
const ck = (name, ok, extra = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); ok ? pass++ : fail++; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  const open = async () => { const p = await ctx.newPage(); p.on('dialog', d => d.accept()); p.on('pageerror', e => console.log('PAGEERROR', e.message)); return p; };
  const until = (p, fn, arg) => p.waitForFunction(fn, arg, { timeout: 7000 }).then(() => true, () => false);

  // --- Olive creates a household ---
  const o = await open();
  await o.goto(BASE + '#household');
  await o.fill('#hhName', 'Olive'); await o.click('#hhSignIn');
  await o.waitForSelector('#hhHName');
  await o.fill('#hhHName', 'Flat 4B'); await o.click('#hhCreate');
  await o.waitForSelector('#hhRole');
  ck('role badge shows Owner', (await o.innerText('#hhRole')) === 'Owner');
  ck('onboarding checklist shown to the owner', (await o.innerText('#hhOnboard')).includes('Get your household going'));
  ck('lock button offered to the owner', (await o.innerText('#hhLockBar')).includes('Lock '));
  ck('settings are visible to the owner', await o.isVisible('#hhSettings'));

  // --- Alice joins with an invite ---
  await o.click('#hhAddRoommate'); await o.waitForSelector('#hhInviteLink');
  const link = await o.inputValue('#hhInviteLink');
  const a = await open();
  await a.goto(link);
  await a.fill('#hhName', 'Alice'); await a.click('#hhSignIn');
  await a.waitForSelector('#hhAcceptJoin'); await a.click('#hhAcceptJoin');
  await a.waitForSelector('#hhRole');
  ck('a member sees the Member badge', (await a.innerText('#hhRole')) === 'Member');
  ck('members cannot see the settings or lock button', !(await a.isVisible('#hhSettings')) && !(await a.innerText('#hhLockBar')).includes('Lock '));
  ck('onboarding hidden from members', (await a.innerText('#hhOnboard')).trim() === '');
  await until(o, () => document.querySelectorAll('#hhMembers li').length === 2);

  // --- unequal split: Olive pays 100, weights Olive 3 : Alice 1 ---
  await o.fill('#fAmount', '100'); await o.fill('#fNote', 'Groceries');
  await o.fill('#fPeople input[data-w]:nth-of-type(1)', '1').catch(() => {});
  const weightInputs = o.locator('#fPeople input[data-w]');
  const names = await o.locator('#fPeople .hh-prow label').allInnerTexts();
  const oliveIdx = names.findIndex(n => n.includes('Olive'));
  await weightInputs.nth(oliveIdx).fill('3');
  await o.click('#fSave');
  await until(o, () => document.querySelector('#foodList').innerText.includes('Groceries'));
  const list = await o.innerText('#foodList');
  ck('weighted entry is labelled in the list', list.includes('(weighted)'));
  const sum = await o.innerText('#foodSummary');
  ck('shares follow the 3:1 weights (75 and 25)', sum.includes('75.00') && sum.includes('25.00'), sum.replace(/\s+/g, ' ').slice(0, 120));
  ck('the other member sees the same split', await until(a, () => document.querySelector('#foodSummary').innerText.includes('75.00')));

  // --- month lock ---
  await o.click('#hhLockBtn');
  ck('owner sees the locked banner', await until(o, () => document.querySelector('#hhLockBar').innerText.includes('is locked')));
  ck('owner form is frozen', await o.isDisabled('#fAmount') && await o.isDisabled('#fSave'));
  ck('member sees it locked and cannot add', await until(a, () => document.querySelector('#hhLockBar').innerText.includes('is locked') && document.querySelector('#fSave').disabled));
  ck('bill save buttons are frozen', await o.isDisabled('.hh-bill[data-cat=rent] [data-f=save]'));
  ck('member has no unlock button', !(await a.isVisible('#hhLockBtn')));
  await o.click('#hhLockBtn');
  ck('unlock reopens the form', await until(o, () => !document.querySelector('#fAmount').disabled));

  // --- settings: internet provider label ---
  await o.click('#hhSettings summary');
  await o.fill('#hhsProvider', 'Airtel Xstream'); await o.click('#hhsSave');
  ck('provider name replaces the ACT label', await until(o, () => document.querySelector('#bh-act').textContent.includes('Airtel Xstream')));
  ck('the member sees the new label too', await until(a, () => document.querySelector('#bh-act').textContent.includes('Airtel Xstream')));
  await o.fill('#hhsCycle', '13'); await o.click('#hhsSave');
  ck('invalid settings are refused with a message', (await o.innerText('#hhsErr')).includes('1 to 12'));

  // --- ownership transfer ---
  await o.click('[data-owner]');
  ck('old owner becomes Member', await until(o, () => document.querySelector('#hhRole').textContent === 'Member'));
  ck('new owner sees Owner and the lock button', await until(a, () => document.querySelector('#hhRole').textContent === 'Owner' && !!document.querySelector('#hhLockBtn')));

  // --- second household and switcher ---
  await o.click('#hhNewHH'); await o.waitForSelector('#hhHName');
  await o.fill('#hhHName', 'Office'); await o.click('#hhCreate');
  await o.waitForSelector('#hhRole');
  await until(o, () => !!document.querySelector('#hhSwitch'));
  const opts = await o.locator('#hhSwitch option').allInnerTexts();
  ck('switcher lists both households', opts.length === 2 && opts.includes('Flat 4B') && opts.includes('Office'), opts.join(', '));
  await o.selectOption('#hhSwitch', { label: 'Flat 4B' });
  ck('switching changes the household', await until(o, () => document.querySelector('#hhName2').textContent === 'Flat 4B'));

  await o.screenshot({ path: 'phase3-owner.png' }); await a.screenshot({ path: 'phase3-member.png' });
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
