// End-to-end test (Playwright + Microsoft Edge). Needs the site served at http://localhost:8765/ and: npm i playwright-core
// Runs the Demo-mode household flow with three people (pages). Run: node tests/e2e-household.cjs
// Multi-roommate test of the household feature in Demo mode: each page is a separate person.
const { chromium } = require('playwright-core');
const { clickMenu } = require('./menu-helper.cjs');
const URL = 'http://localhost:8765/';
require('fs').mkdirSync('screenshots', { recursive: true });
let pass = 0, fail = 0;
const ck = (n, ok, x = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); ok ? pass++ : fail++; };
const text = (p, sel) => p.locator(sel).first().innerText();

async function until(page, fn, arg, ms = 6000) {
  try { await page.waitForFunction(fn, arg, { timeout: ms }); return true; } catch (e) { return false; }
}
async function newPerson(ctx, name, link) {
  const p = await ctx.newPage(); p.errs = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('dialog', d => d.accept());
  await p.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  await p.goto(link || (URL + '#household'));
  await p.waitForSelector('#hhName');
  await p.fill('#hhName', name); await p.click('#hhSignIn');
  return p;
}

(async () => {
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 1100, height: 1400 } });

  console.log('== existing tracker still works');
  const A = await newPerson(ctx, 'Asha');
  ck('personal tracker rows render', (await A.locator('#rows .row').count()) > 15);
  const before = await text(A, '#grandTotal');
  await clickMenu(A, 'food');
  await A.locator('#rows input[type=checkbox]').first().check();
  ck('ticking a meal still updates the personal total', (await text(A, '#grandTotal')) !== before);
  ck('existing bills section still present', await A.locator('#rentAmount').count() === 1);
  await clickMenu(A, 'household');

  console.log('== create household and invite');
  await A.waitForSelector('#hhHName');
  await A.fill('#hhHName', 'Flat 4B'); await A.click('#hhCreate');
  await A.waitForSelector('#hhMembers');
  ck('household created, owner listed', (await text(A, '#hhMembers')).includes('Asha'));
  ck('status chip says Demo mode', /Demo/.test(await text(A, '#hhStatus')));
  await A.selectOption('#hhInvitePreset', 'everything'); await A.click('#hhAddRoommate'); await A.waitForSelector('#hhInviteLink');
  const link = await A.inputValue('#hhInviteLink');
  ck('invite link has join code', /\?join=h_[a-z0-9]+\.[a-z0-9]{24}$/.test(link), link.replace(/h_.*/, 'h_...'));

  const B = await newPerson(ctx, 'Ravi', link);
  await B.waitForSelector('#hhAcceptJoin'); await B.click('#hhAcceptJoin');
  await B.waitForSelector('#hhMembers');
  ck('Ravi joined and sees household', (await text(B, '#hhName2')) === 'Flat 4B');
  ck('Ravi (member) has no Add roommate button', await B.locator('#hhAddRoommate').count() === 0);
  ck('REAL-TIME: Asha sees Ravi appear without reload', await until(A, () => document.getElementById('hhMembers').innerText.includes('Ravi')));
  ck('REAL-TIME: Asha got a join notice', (await text(A, '#hhToast')).includes('Ravi joined'));

  console.log('== invite is single-use');
  const C0 = await ctx.newPage(); C0.on('dialog', d => d.accept()); await C0.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  await C0.goto(link); await C0.fill('#hhName', 'Mallory'); await C0.click('#hhSignIn');
  await C0.waitForSelector('#hhAcceptJoin'); await C0.click('#hhAcceptJoin');
  await C0.waitForSelector('#hhErr2');
  ck('reusing a used invite is refused', /invalid, used or expired/.test(await text(C0, '#hhErr2')));
  await C0.close();

  console.log('== third roommate (name with HTML must be escaped)');
  await A.selectOption('#hhInvitePreset', 'everything'); await A.click('#hhAddRoommate'); await A.waitForTimeout(150);
  const link2 = await A.inputValue('#hhInviteLink');
  const evil = '<img src=x onerror=window.__x=1>';
  const C = await newPerson(ctx, evil, link2);
  await C.waitForSelector('#hhAcceptJoin'); await C.click('#hhAcceptJoin'); await C.waitForSelector('#hhMembers');
  await A.waitForTimeout(300);
  ck('HTML in a name is shown as text, not executed', (await A.evaluate(() => window.__x)) === undefined && (await A.locator('#hhMembers img').count()) === 0);
  ck('three active members', (await A.locator('#hhMembers li').count()) === 3);

  console.log('== food (separate from bills)');
  ck('food tab is selected by default', (await A.getAttribute('#tab-food', 'aria-selected')) === 'true');
  await A.fill('#fAmount', '100'); await A.fill('#fNote', 'Groceries'); await A.click('#fSave');
  ck('food entry shows on Asha', await until(A, () => document.getElementById('foodList').innerText.includes('Groceries')));
  ck('REAL-TIME: Ravi sees the food entry', await until(B, () => document.getElementById('foodList').innerText.includes('Groceries')));
  ck('REAL-TIME: Ravi got an added-food notice', /added food/.test(await text(B, '#hhToast')));
  ck('food total is Rs 100.00', (await text(B, '#foodTotal')) === '₹100.00');
  const sumTxt = await text(B, '#foodSummary');
  ck('food shares 33.34 / 33.33 / 33.33 (exact split)', /₹33\.34/.test(sumTxt) && (sumTxt.match(/₹33\.33/g) || []).length >= 2, sumTxt.replace(/\s+/g, ' ').slice(0, 120));
  await B.fill('#fAmount', 'abc'); await B.click('#fSave');
  ck('invalid amount is rejected with a message', /greater than zero/.test(await text(B, '#fErr')));
  await B.fill('#fAmount', '50'); await B.fill('#fNote', 'Milk'); await B.click('#fSave');
  ck('REAL-TIME: Asha sees Ravi\'s entry', await until(A, () => document.getElementById('foodList').innerText.includes('Milk')));
  ck('food total now Rs 150.00 on all devices', (await text(A, '#foodTotal')) === '₹150.00' && (await text(C, '#foodTotal')) === '₹150.00');
  ck('Ravi cannot edit Asha\'s entry', (await B.locator('#foodList li', { hasText: 'Groceries' }).locator('[data-edit]').count()) === 0);
  ck('owner Asha can edit Ravi\'s entry', (await A.locator('#foodList li', { hasText: 'Milk' }).locator('[data-edit]').count()) === 1);
  await A.locator('#foodList li', { hasText: 'Milk' }).locator('[data-edit]').click();
  await A.fill('#fAmount', '60'); await A.click('#fSave');
  ck('REAL-TIME: edit by owner reaches Ravi', await until(B, () => document.getElementById('foodTotal').innerText === '₹160.00'));
  await B.locator('#foodList li', { hasText: 'Milk' }).locator('[data-del]').click();
  ck('REAL-TIME: delete reaches Asha', await until(A, () => document.getElementById('foodTotal').innerText === '₹100.00'));

  console.log('== home bills split separately');
  await A.click('#tab-bills'); await B.click('#tab-bills'); await C.click('#tab-bills');
  const rentTotal = '.hh-bill[data-cat=rent] [data-f=total]';
  ck('rent default is 7000 (unsaved)', (await A.inputValue(rentTotal)) === '7000');
  ck('rent preview split 2,333.34 / 2,333.33 / 2,333.33', /₹2,333\.34/.test(await text(A, '.hh-bill[data-cat=rent] [data-f=shares]')) && ((await text(A, '.hh-bill[data-cat=rent] [data-f=shares]')).match(/₹2,333\.33/g) || []).length === 2);
  ck('ACT monthly share 824.82 splits 274.94 each', /₹824\.82/.test(await text(A, '.hh-bill[data-cat=act] [data-f=amount]')) && (await text(A, '.hh-bill[data-cat=act] [data-f=shares]')).includes('₹274.94'));
  await A.click('.hh-bill[data-cat=rent] [data-f=save]');
  ck('REAL-TIME: Ravi\'s rent card shows saved-by Asha', await until(B, () => /Saved by Asha/.test(document.querySelector('.hh-bill[data-cat=rent] [data-f=meta]').innerText)));
  ck('REAL-TIME: Ravi got an updated-rent notice', /updated Room Rent/.test(await text(B, '#hhToast')));

  console.log('== concurrent edits stay consistent');
  await B.fill(rentTotal, '7100');                       // Ravi is mid-edit
  await A.fill(rentTotal, '7200'); await A.click('.hh-bill[data-cat=rent] [data-f=save]');
  ck('Ravi\'s unsaved edit is NOT overwritten by the remote update', (await B.inputValue(rentTotal)) === '7100');
  ck('Ravi sees a "newer version" banner', await until(B, () => !document.querySelector('.hh-bill[data-cat=rent] [data-f=banner]').hidden));
  await B.click('.hh-bill[data-cat=rent] [data-f=save]');
  ck('Ravi\'s stale save is refused (conflict)', /changed by someone else/.test(await text(B, '.hh-bill[data-cat=rent] [data-f=err]')));
  ck('and his card reloads to the latest value 7200', (await B.inputValue(rentTotal)) === '7200');
  ck('exactly one saved value on every device', (await C.inputValue(rentTotal)) === '7200');

  console.log('== electricity with previous-bill comparison');
  const el = n => `.hh-bill[data-cat=electricity] [data-f=${n}]`;
  await A.fill(el('prev'), '100'); await A.fill(el('curr'), '250');
  ck('electricity = 150 units x Rs 8 = 1,200.00', (await text(A, el('amount'))) === '₹1,200.00');
  await A.click(el('save'));
  await A.selectOption('#month', '2027-01'); await B.selectOption('#month', '2027-01');
  ck('next month: previous reading defaults to last current reading (250)', await until(A, () => document.querySelector('.hh-bill[data-cat=electricity] [data-f=prev]').value === '250'));
  await A.fill(el('curr'), '420');
  ck('next month bill 170 units = 1,360.00 shows increase vs 1,200.00', /1,360\.00|↑/.test(await text(A, el('amount')) + await text(A, el('compare'))) && /↑ ₹160\.00 \(13\.33%\)/.test(await text(A, el('compare'))), (await text(A, el('compare'))));
  await A.fill(el('curr'), '200');
  ck('current below previous is not savable', await (async () => { await A.click(el('save')); return /meter readings/.test(await text(A, el('err'))); })());
  ck('food form date is constrained to the viewed month', (await A.inputValue('#fDate')).startsWith('2027-01'));
  await A.selectOption('#month', '2026-12'); await B.selectOption('#month', '2026-12');

  console.log('== settle up');
  await A.click('#tab-settle');
  const settle = await text(A, '#panel-settle');
  ck('settle shows who pays whom', /pays/.test(settle));
  ck('settle shows food, bills and combined tables', /Food only/.test(settle) && /Home bills only/.test(settle) && /Combined/.test(settle));

  console.log('== owner removes a roommate');
  await A.locator('[data-remove]', { has: A.locator('xpath=.') }).last().click();
  ck('REAL-TIME: removed roommate (Ravi) loses access immediately', await until(B, () => !document.getElementById('hhMembers') && /no longer a member/.test(document.getElementById('hhErr').innerText)));
  ck('removed roommate no longer in the list for others', await until(A, () => document.querySelectorAll('#hhMembers li').length === 2));

  console.log('== health');
  for (const [n, p] of [['Asha', A], ['Ravi', B], ['Third', C]]) ck('no JS errors (' + n + ')', p.errs.length === 0, p.errs.join('|'));
  await A.click('#tab-food'); await A.screenshot({ path: 'screenshots/hh-food.png', fullPage: false });
  await A.click('#tab-bills'); await A.locator('#household').screenshot({ path: 'screenshots/hh-bills.png' });
  await b.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
