// Owner-based access control against the REAL store and REAL firestore.rules, using the local Firebase emulators.
// Two browsers (owner, tenant) sign in through the Auth emulator; the owner changes access in the UI and the tenant's phone
// follows live. Then the tenant's own ID token is used for direct REST calls, to prove the server refuses what the UI hides.
// Needs: site on http://localhost:8765/, playwright-core, Java 17+. Run: npm run test:access
const { chromium } = require('playwright-core');
const URL = process.env.BASE || 'http://localhost:8765/';
const P = 'roomate-expenses-3f5b4';
const FS = `http://127.0.0.1:8181/v1/projects/${P}/databases/(default)/documents`;
let pass = 0, fail = 0;
const ck = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const emulatorInit = () => { window.__HH_EMULATOR__ = { host: '127.0.0.1', firestorePort: 8181, authPort: 9099 }; };
const until = async (p, fn, arg, ms = 8000) => { try { await p.waitForFunction(fn, arg, { timeout: ms }); return true; } catch (e) { return false; } };

async function clearEmulators() {
  await fetch(`http://127.0.0.1:8181/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${P}/accounts`, { method: 'DELETE' });
}
async function openPage(b, name, errs) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 900 } });
  await ctx.addInitScript(emulatorInit);
  const p = await ctx.newPage(); p.on('pageerror', e => errs.push(name + ': ' + e.message)); p.on('dialog', d => d.accept());
  return p;
}
async function signIn(p, email, name) {
  await p.waitForSelector('#hhSignIn');
  const [pop] = await Promise.all([p.waitForEvent('popup'), p.click('#hhSignIn')]);
  await pop.waitForLoadState('domcontentloaded'); await pop.waitForTimeout(600);
  await pop.click('text=Add new account'); await pop.fill('#email-input', email); await pop.fill('#display-name-input', name); await pop.click('#sign-in');
}
// The signed-in person's ID token, read from the page's own Firebase storage, to make direct API calls as them.
const tokenOf = p => p.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('firebaseLocalStorageDb'); r.onerror = () => rej(r.error);
  r.onsuccess = () => { const q = r.result.transaction('firebaseLocalStorage').objectStore('firebaseLocalStorage').getAll(); q.onsuccess = () => { const v = q.result.find(x => x.value && x.value.stsTokenManager); res(v ? { token: v.value.stsTokenManager.accessToken, uid: v.value.uid } : null); }; };
}));
const rest = (tok, method, path, body) => fetch(`${FS}/${path}`, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
async function setAccess(o, who, mod, level) {
  if (!(await o.locator('#hhAccessBody').isVisible())) await o.click('#hhAccess summary');
  await o.locator('fieldset.hh-access:has(legend:text("' + who + '")) select[data-mod=' + mod + ']').selectOption(level);
}
const menuVisible = (p, id) => p.locator('a.menu-link[href="#' + id + '"]').isVisible();

(async () => {
  await clearEmulators();
  const b = await chromium.launch({ channel: 'msedge', headless: true }); const errs = [];

  console.log('== owner creates the household in the real backend');
  const O = await openPage(b, 'owner', errs); await O.goto(URL + '?env=production#household');
  await signIn(O, 'olive@example.test', 'Olive');
  await O.waitForSelector('#hhHName'); await O.fill('#hhHName', 'Flat 4B'); await O.click('#hhCreate'); await O.waitForSelector('#hhMembers');
  ck('household created, owner sees the Access panel', await O.locator('#hhAccess').isVisible());
  await O.click('#tab-food'); await O.fill('#fAmount', '120'); await O.fill('#fNote', 'Owner groceries'); await O.click('#fSave');
  ck('owner food entry saved in Firestore', await until(O, () => /Owner groceries/.test(document.getElementById('foodList').innerText)));
  { const t0 = Date.now(); await until(O, () => document.querySelector('#fAmount').value === '' && !window.__x); console.log('food save settled in ' + (Date.now() - t0) + ' ms'); } await O.click('#tab-bills'); await O.fill('#b-rent-total', '9000'); await O.locator('.hh-bill[data-cat=rent] [data-f=save]').click();
  ck('owner rent saved in Firestore', await until(O, () => /9,?000/.test(document.querySelector('.hh-bill[data-cat=rent] [data-f=meta]').innerText) || /Saved by/.test(document.querySelector('.hh-bill[data-cat=rent] [data-f=meta]').innerText)));
  await O.selectOption('#hhInvitePreset', 'bills-only'); await O.click('#hhAddRoommate'); await O.waitForSelector('#hhInviteLink');
  const link = await O.inputValue('#hhInviteLink');

  console.log('== tenant joins with the "home bills only" invite');
  const T = await openPage(b, 'tenant', errs); await T.goto(link + '&env=production');
  await signIn(T, 'ravi@example.test', 'Ravi');
  await T.waitForSelector('#hhAcceptJoin'); await T.click('#hhAcceptJoin'); await T.waitForSelector('#hhMembers');
  ck('tenant joined', (await T.locator('#hhName2').innerText()) === 'Flat 4B');
  ck('tenant: Food menu item is gone', !(await menuVisible(T, 'food')));
  ck('tenant: bills menu items stay', (await menuVisible(T, 'rent')) && (await menuVisible(T, 'electricity')) && (await menuVisible(T, 'act')));
  ck('tenant: no Food tab, no owner food text', (await T.locator('#tab-food').isHidden()) && !/Owner groceries/.test(await T.locator('body').innerText()));
  ck('tenant: sees the rent the owner saved (bills still work)', await until(T, () => { const c = document.querySelector('.hh-bill[data-cat=rent]'); return c && /9,?000/.test(c.querySelector('[data-f=amount]').innerText); }));
  ck('tenant: no Access panel', await T.locator('#hhAccess').isHidden());
  ck('owner sees the tenant listed in the Access panel', (await O.locator('fieldset.hh-access legend').allTextContents()).some(t => /Ravi/.test(t)));

  console.log('== direct API calls with the tenant\'s own token (no UI)');
  const tk = await tokenOf(T); ck('got the tenant token from the emulator', !!(tk && tk.token));
  const owner = await tokenOf(O); const base = 'households';
  const list = await (await fetch(`${FS}/${base}`, { headers: { Authorization: 'Bearer owner' } })).json();   // emulator admin read, to find the household id
  const hidv = (list.documents || [])[0].name.split('/').pop();
  const fe = await rest(tk.token, 'GET', `households/${hidv}/foodEntries`); ck('REST: tenant cannot list food entries', fe.status === 403, 'HTTP ' + fe.status);
  const feq = await rest(tk.token, 'POST', `households/${hidv}:runQuery`, { structuredQuery: { from: [{ collectionId: 'foodEntries' }] } });
  ck('REST: tenant cannot query food entries either', feq.status === 403 || (await feq.clone().text()).includes('PERMISSION_DENIED') || (await feq.clone().text()).includes('error'), 'HTTP ' + feq.status);
  const mk = await rest(tk.token, 'PATCH', `households/${hidv}/foodEntries/hack1`, { fields: { householdId: { stringValue: hidv }, date: { stringValue: '2026-12-08' }, month: { stringValue: '2026-12' }, amountPaise: { integerValue: '100' }, paidBy: { stringValue: tk.uid }, participants: { arrayValue: { values: [{ stringValue: tk.uid }] } }, note: { stringValue: 'x' }, version: { integerValue: '1' }, deleted: { booleanValue: false }, createdBy: { stringValue: tk.uid } } });
  ck('REST: tenant cannot create a food entry', mk.status === 403, 'HTTP ' + mk.status);
  const rentDoc = await rest(tk.token, 'GET', `households/${hidv}/months/${new Date().toISOString().slice(0, 7)}/bills/rent`); ck('REST: tenant can read the rent bill', rentDoc.status === 200, 'HTTP ' + rentDoc.status);
  const grant = await rest(tk.token, 'PATCH', `households/${hidv}/members/${tk.uid}?updateMask.fieldPaths=modules`, { fields: { modules: { mapValue: { fields: { food: { stringValue: 'edit' } } } } } });
  ck('REST: tenant cannot grant themselves food access', grant.status === 403, 'HTTP ' + grant.status);
  const grantOther = await rest(tk.token, 'PATCH', `households/${hidv}/members/${owner.uid}?updateMask.fieldPaths=role`, { fields: { role: { stringValue: 'member' } } });
  ck('REST: tenant cannot change the owner member record', grantOther.status === 403, 'HTTP ' + grantOther.status);
  const aud = await rest(tk.token, 'GET', `households/${hidv}/audit`); ck('REST: tenant cannot read the audit log', aud.status === 403, 'HTTP ' + aud.status);
  const noTok = await fetch(`${FS}/households/${hidv}/foodEntries`); ck('REST: no token at all is refused', noTok.status === 401 || noTok.status === 403, 'HTTP ' + noTok.status);
  const stillFood = await (await fetch(`${FS}/households/${hidv}/members/${tk.uid}`, { headers: { Authorization: 'Bearer owner' } })).json();
  ck('server data: tenant record has only the invite modules', JSON.stringify(stillFood.fields.modules.mapValue.fields.food) === JSON.stringify({ stringValue: 'off' }));

  console.log('== live changes: owner turns food on, tenant follows with no reload');
  await setAccess(O, 'Ravi', 'food', 'view');
  ck('LIVE: Food menu appears on the tenant device', await until(T, () => document.querySelector('a.menu-link[href="#food"]').offsetParent !== null));
  await T.click('a.menu-link[href="#household"]');
  ck('LIVE: tenant now sees the owner food entry', await until(T, () => { const t = document.getElementById('tab-food'); if (t && t.offsetParent) t.click(); return /Owner groceries/.test(document.getElementById('foodList').innerText); }));
  ck('LIVE: food is view only (form hidden)', await T.locator('#foodForm').isHidden());
  const fe2 = await rest(tk.token, 'GET', `households/${hidv}/foodEntries`); ck('REST: with "view" the tenant can read food', fe2.status === 200, 'HTTP ' + fe2.status);
  const mk2 = await rest(tk.token, 'PATCH', `households/${hidv}/foodEntries/hack2`, { fields: { householdId: { stringValue: hidv }, date: { stringValue: '2026-12-08' }, month: { stringValue: '2026-12' }, amountPaise: { integerValue: '100' }, paidBy: { stringValue: tk.uid }, participants: { arrayValue: { values: [{ stringValue: tk.uid }] } }, note: { stringValue: 'x' }, version: { integerValue: '1' }, deleted: { booleanValue: false }, createdBy: { stringValue: tk.uid } } });
  ck('REST: with "view" the tenant still cannot write food', mk2.status === 403, 'HTTP ' + mk2.status);

  console.log('== live revoke while the tenant is on the Food screen');
  await T.click('a.menu-link[href="#food"]');
  await setAccess(O, 'Ravi', 'food', 'off');
  ck('LIVE: tenant is moved off the Food screen', await until(T, () => document.body.getAttribute('data-screen') === 'home'));
  ck('LIVE: tenant household keeps working (not blanked by the refusal)', await T.evaluate(() => !!document.getElementById('hhMembers') && document.getElementById('hhMembers').innerText.includes('Olive')));
  const fe3 = await rest(tk.token, 'GET', `households/${hidv}/foodEntries`); ck('REST: revoked at once on the server', fe3.status === 403, 'HTTP ' + fe3.status);

  console.log('== one bill hidden, others unaffected');
  await setAccess(O, 'Ravi', 'electricity', 'off');
  ck('LIVE: electricity menu item gone for tenant', await until(T, () => document.querySelector('a.menu-link[href="#electricity"]').offsetParent === null));
  const m = new Date().toISOString().slice(0, 7);
  const el = await rest(tk.token, 'GET', `households/${hidv}/months/${m}/bills/electricity`); ck('REST: electricity bill refused', el.status === 403, 'HTTP ' + el.status);
  const rt = await rest(tk.token, 'GET', `households/${hidv}/months/${m}/bills/rent`); ck('REST: rent bill still readable', rt.status === 200, 'HTTP ' + rt.status);
  ck('tenant rent card still shows the saved amount', await T.evaluate(() => { const c = document.querySelector('.hh-bill[data-cat=rent]'); return !!c && /9,?000/.test(c.querySelector('[data-f=amount]').innerText); }));

  console.log('== owner Settings in the real backend');
  await O.locator('a.menu-link[href="#settings"]').click(); await O.click('[data-as=fields]');
  const fld = (k, part) => O.locator('#asFields fieldset[data-key=' + k + '] [data-part=' + part + ']');
  await fld('water', 'name').fill('Tank water'); await fld('water', 'amount').fill('450'); await O.click('#asFields button[type=submit]');
  ck('settings saved through the real rules', await until(O, () => /Saved/.test(document.querySelector('#asMsg').textContent)));
  ck('LIVE: tenant gets the new name', await until(T, () => document.querySelector('#waterName').textContent === 'Tank water'));
  await fld('water', 'amount').fill('500'); await O.click('#asFields button[type=submit]');
  ck('second save merges into the same month', await until(O, () => /Saved/.test(document.querySelector('#asMsg').textContent)) && await until(T, () => /500/.test(document.querySelector('#waterAmount').textContent)));
  await O.click('[data-as=menus]'); await O.locator('[data-menu=rent]').uncheck();
  ck('LIVE: menu switched off reaches the tenant', await until(T, () => document.querySelector('a.menu-link[href="#rent"]').parentElement.hidden));
  const w = await rest(tk.token, 'PATCH', `households/${hidv}/settings/app`, { fields: { version: { integerValue: '99' } } });
  ck('REST: tenant cannot write settings', w.status === 403, 'HTTP ' + w.status);
  await O.locator('[data-menu=rent]').check();
  ck('LIVE: switched back on', await until(T, () => !document.querySelector('a.menu-link[href="#rent"]').parentElement.hidden));
  await O.locator('a.menu-link[href="#household"]').click();

  console.log('== tenant removed by the owner');
  await O.click('[data-remove]'); 
  ck('removed tenant is told they are no longer a member', await until(T, () => /no longer a member/i.test(document.getElementById('household').textContent)));
  const fe4 = await rest(tk.token, 'GET', `households/${hidv}/months/${m}/bills/rent`); ck('REST: removed tenant loses even the bills', fe4.status === 403, 'HTTP ' + fe4.status);

  console.log('== errors');
  ck('no page errors on any device', errs.length === 0, errs.join(' | ')); 
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
