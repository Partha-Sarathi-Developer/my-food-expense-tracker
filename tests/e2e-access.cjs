// Owner-based access control, end to end in Demo mode (every page is a separate person; same rules logic as firestore.rules).
// Needs Edge + playwright-core. Run: node tests/e2e-access.cjs   (BASE=http://127.0.0.1:PORT/ to point at another server)
const { chromium } = require('playwright-core');
const URL = process.env.BASE || 'http://localhost:8765/';
let pass = 0, fail = 0;
const ck = (n, ok, x = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); ok ? pass++ : fail++; };
const NOCFG = r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' });
const until = async (page, fn, arg, ms = 5000) => { try { await page.waitForFunction(fn, arg, { timeout: ms }); return true; } catch (e) { return false; } };
const menuVisible = (p, id) => p.locator('a.menu-link[href="#' + id + '"]').isVisible();
const screenOf = p => p.evaluate(() => document.body.getAttribute('data-screen'));

async function person(ctx, name, link) {
  const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.route('**/household/firebase-config.js', NOCFG);
  await p.goto(link || (URL + '#household')); await p.waitForSelector('#hhName');
  await p.fill('#hhName', name); await p.click('#hhSignIn'); return p;
}
async function invite(owner, preset) {
  await owner.selectOption('#hhInvitePreset', preset); await owner.click('#hhAddRoommate');
  await owner.waitForSelector('#hhInviteLink'); return owner.inputValue('#hhInviteLink');
}
async function joinAs(ctx, name, link) {
  const p = await person(ctx, name, link); await p.waitForSelector('#hhAcceptJoin'); await p.click('#hhAcceptJoin'); await p.waitForSelector('#hhMembers'); return p;
}
async function setAccess(owner, who, mod, level) {
  if (!(await owner.locator('#hhAccessBody').isVisible())) await owner.click('#hhAccess summary');
  await owner.locator('fieldset.hh-access:has(legend:text("' + who + '")) select[data-mod=' + mod + ']').selectOption(level);
}

(async () => {
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 390, height: 900 } });

  console.log('== owner sets up two tenants with different access');
  const O = await person(ctx, 'Olive');
  await O.waitForSelector('#hhHName'); await O.fill('#hhHName', 'Flat 4B'); await O.click('#hhCreate'); await O.waitForSelector('#hhMembers');
  ck('owner sees every menu item', (await Promise.all(['food', 'rent', 'electricity', 'act', 'other', 'household'].map(i => menuVisible(O, i)))).every(Boolean));
  ck('owner sees the Access panel', await O.locator('#hhAccess').isVisible());
  ck('owner with no roommates yet sees a helpful empty message', /No roommates yet/.test(await O.locator('#hhAccessBody').textContent()));
  ck('invite choices default to "home bills only"', (await O.inputValue('#hhInvitePreset')) === 'bills-only');
  await O.click('#tab-food'); await O.fill('#fAmount', '120'); await O.fill('#fNote', 'Owner groceries'); await O.click('#fSave');
  await O.waitForSelector('#foodList li strong');
  ck('owner added a food entry', /Owner groceries/.test(await O.locator('#foodList').innerText()));

  const R = await joinAs(ctx, 'Ravi', await invite(O, 'bills-only'));
  const M = await joinAs(ctx, 'Mia', await invite(O, 'view-only'));

  console.log('== visibility: tenant without food');
  ck('Ravi: Food menu item is gone', !(await menuVisible(R, 'food')));
  ck('Ravi: bill menu items stay', (await Promise.all(['rent', 'electricity', 'act'].map(i => menuVisible(R, i)))).every(Boolean));
  ck('Ravi: no Food tab in Household', await R.locator('#tab-food').isHidden());
  ck('Ravi: does not see the owner food entry anywhere', !/Owner groceries/.test(await R.locator('body').innerText()));
  ck('Ravi: no Access panel', await R.locator('#hhAccess').isHidden());
  ck('Ravi: Household starts on Home Bills', await R.locator('#panel-bills').isVisible());
  await R.click('#tab-settle');
  ck('Ravi: settle up has no food section', !/Food only/.test(await R.locator('#panel-settle').innerText()));
  await R.evaluate(() => { location.hash = '#food'; });
  ck('Ravi: opening #food by URL lands on Home', await until(R, () => document.body.getAttribute('data-screen') === 'home'));
  ck('Ravi: gets a notice explaining why', /not available/i.test(await R.locator('#accessNotice').innerText()));
  await R.evaluate(() => { location.hash = '#history'; });
  ck('Ravi: old #history link is refused too', (await screenOf(R)) === 'home');
  ck('Ravi: Home dashboard has no food figures', !/This week \(food\)|\bFood\b/.test(await R.locator('#dashboard').innerText()));
  ck('Ravi: showScreen("food") from a script is refused', await R.evaluate(() => { window.showScreen('food'); return document.body.getAttribute('data-screen') === 'home'; }));

  console.log('== levels: view only vs edit');
  await M.click('#tab-bills');
  const rentSave = M.locator('.hh-bill[data-cat=rent] [data-f=save]');
  ck('Mia (view only): save button disabled', await rentSave.isDisabled());
  ck('Mia (view only): amount field disabled', await M.locator('#b-rent-total').isDisabled());
  ck('Mia (view only): sees the explanation', /View only/.test(await M.locator('.hh-bill[data-cat=rent]').innerText()));
  await R.click('a.menu-link[href="#household"]'); await R.click('#tab-bills'); await R.fill('#b-rent-total', '9000'); await R.locator('.hh-bill[data-cat=rent] [data-f=save]').click();
  ck('Ravi (edit): can save the rent', await until(R, () => /rent saved|Room Rent saved/i.test(document.getElementById('hhToast').innerText)) || /9,?000/.test(await R.locator('.hh-bill[data-cat=rent] [data-f=amount]').innerText()));
  ck('REAL-TIME: Mia sees the rent Ravi saved', await until(M, () => /9,?000/.test(document.querySelector('.hh-bill[data-cat=rent] [data-f=amount]').innerText)));

  console.log('== real-time changes by the owner');
  await R.click('a.menu-link[href="#electricity"]');
  ck('Ravi is on the Electricity screen', (await screenOf(R)) === 'electricity');
  await setAccess(O, 'Ravi', 'electricity', 'off');
  ck('REAL-TIME: electricity disappears from Ravi menu', await until(R, () => document.querySelector('a.menu-link[href="#electricity"]').offsetParent === null));
  ck('REAL-TIME: Ravi is moved to Home from the hidden screen', await until(R, () => document.body.getAttribute('data-screen') === 'home'));
  ck('REAL-TIME: Ravi is told his access changed', /access/i.test(await R.locator('#accessNotice').innerText()));
  ck('Ravi: electricity card hidden in Household', await R.locator('.hh-bill[data-cat=electricity]').isHidden());
  ck('Mia is not affected by changes to Ravi', await menuVisible(M, 'electricity'));
  await setAccess(O, 'Ravi', 'electricity', 'view');
  ck('REAL-TIME: electricity returns for Ravi (view only)', await until(R, () => document.querySelector('a.menu-link[href="#electricity"]').offsetParent !== null));
  await setAccess(O, 'Ravi', 'food', 'edit');
  ck('REAL-TIME: Food menu appears for Ravi', await until(R, () => document.querySelector('a.menu-link[href="#food"]').offsetParent !== null));
  await R.click('a.menu-link[href="#household"]'); await R.click('#tab-food');
  ck('Ravi now sees the owner food entry', await until(R, () => /Owner groceries/.test(document.getElementById('foodList').innerText)));
  await R.click('a.menu-link[href="#food"]');
  ck('Ravi is on the Food screen', (await screenOf(R)) === 'food');
  await setAccess(O, 'Ravi', 'food', 'off');
  ck('REAL-TIME: revoking food while Ravi is on it moves him away', await until(R, () => document.body.getAttribute('data-screen') === 'home'));
  ck('Ravi: owner food gone from his Household view again', !(await R.locator('body').innerText()).includes('Owner groceries'));
  await setAccess(O, 'Ravi', 'food', 'view');
  await R.click('a.menu-link[href="#household"]');
  await until(R, () => document.getElementById('tab-food').offsetParent !== null);
  await R.click('#tab-food');
  ck('food "view only": form hidden, list visible', (await R.locator('#foodForm').isHidden()) && /Owner groceries/.test(await R.locator('#foodList').innerText()));
  ck('food "view only": no edit or delete buttons', (await R.locator('#foodList button').count()) === 0);

  console.log('== only the owner changes access (page code cannot self-grant)');
  const hid = await R.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('household_demo_db_v1')).households)[0]);
  const err = await R.evaluate(async hid => { const m = await import('/household/store.js'); const s = await m.createStore(); await s.signIn('Ravi'); try { await s.setMemberModules(hid, s.getUser().uid, { food: 'edit' }); return 'allowed'; } catch (e) { return e.message; } }, hid);
  ck('tenant calling the store to grant themselves access is refused', /owner/i.test(err), err);
  ck('Ravi still has no food edit after the attempt', await R.locator('#foodForm').isHidden());

  console.log('== one control for the Food menu of all roommates');
  await O.click('a.menu-link[href="#household"]');
  if (!(await O.locator('#hhFoodAll').isVisible())) await O.click('#hhAccess summary');
  await O.selectOption('#hhFoodAll', 'view'); await O.click('#hhFoodAllBtn');
  ck('Food menu for all roommates: Mia gets it live', await until(M, () => document.querySelector('a.menu-link[href="#food"]').offsetParent !== null));
  await O.selectOption('#hhFoodAll', 'off'); await O.click('#hhFoodAllBtn');
  ck('Food menu for all roommates: hidden again live', await until(M, () => document.querySelector('a.menu-link[href="#food"]').offsetParent === null));
  ck('invite: Food checkbox is off by default', !(await O.locator('#hhInviteFood').isChecked()));

  console.log('== sessions: signing out clears the restrictions (personal use is untouched)');
  await R.click('#hhSignOut'); await R.waitForSelector('#hhSignIn');
  ck('signed out: every personal screen is available again', await menuVisible(R, 'food'));

  console.log('== errors');
  for (const [n, p] of [['Olive', O], ['Ravi', R], ['Mia', M]]) ck(n + ': no page errors', p.errs.length === 0, p.errs.join(' | '));
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
