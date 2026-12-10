// Browser tests (Demo store, Firebase config intercepted): two households side by side, privacy of URLs and logs,
// a live edit conflict between two members, and the currency setting. Needs the site served at BASE (default http://localhost:5173/).
// Run: node tests/e2e-phase5.cjs   (or npm run test:e2e, which starts its own server)
const { chromium } = require('@playwright/test');
const BASE = process.env.BASE || 'http://localhost:5173/';
let pass = 0, fail = 0;
const ck = (name, ok, extra = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); ok ? pass++ : fail++; };

// Everything personal that these tests type in. None of it may ever show up in an address, a request or the console.
const SECRETS = ['Olive', 'Zed', 'Alice', 'Groceries', 'Printer paper', '123.45', '987.65', '12345', '98765', 'Flat 4B', 'Office'];

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });   // one browser profile = one shared Demo database
  await ctx.route('**/household/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'export const firebaseConfig = null;' }));
  const seen = { urls: [], requests: [], console: [] };
  const open = async () => {
    const p = await ctx.newPage();
    p.on('dialog', d => d.accept());
    p.on('pageerror', e => console.log('PAGEERROR', e.message));
    p.on('framenavigated', f => seen.urls.push(f.url()));
    p.on('request', r => seen.requests.push(r.url() + ' ' + (r.postData() || '')));
    p.on('console', m => seen.console.push(m.type() + ': ' + m.text()));
    return p;
  };
  const until = (p, fn, arg) => p.waitForFunction(fn, arg, { timeout: 7000 }).then(() => true, () => false);
  const signIn = async (p, name) => { await p.goto(BASE + '#household'); await p.fill('#hhName', name); await p.click('#hhSignIn'); await p.waitForSelector('#hhHName'); };
  const create = async (p, hname) => { await p.fill('#hhHName', hname); await p.click('#hhCreate'); await p.waitForSelector('#hhRole'); };
  const addFood = async (p, amount, note) => {
    await p.fill('#fAmount', amount); await p.fill('#fNote', note); await p.click('#fSave');
    await until(p, n => document.querySelector('#foodList').innerText.includes(n), note);
  };
  const text = p => p.evaluate(() => document.body.innerText);

  // ---------- two households side by side ----------
  const olive = await open(); await signIn(olive, 'Olive'); await create(olive, 'Flat 4B');
  const zed = await open(); await signIn(zed, 'Zed'); await create(zed, 'Office');
  await addFood(olive, '123.45', 'Groceries');
  await addFood(zed, '987.65', 'Printer paper');
  await olive.waitForTimeout(500); await zed.waitForTimeout(500);
  const ot = await text(olive), zt = await text(zed);
  ck('Olive sees her own household and entry', ot.includes('Flat 4B') && ot.includes('Groceries') && ot.includes('123.45'));
  ck('Zed sees his own household and entry', zt.includes('Office') && zt.includes('Printer paper') && zt.includes('987.65'));
  ck('Olive sees nothing of the other household', !ot.includes('Office') && !ot.includes('Printer') && !ot.includes('987.65') && !ot.includes('Zed'));
  ck('Zed sees nothing of the other household', !zt.includes('Flat 4B') && !zt.includes('Groceries') && !zt.includes('123.45') && !zt.includes('Olive'));
  ck('each household has one member', (await olive.locator('#hhMembers li').count()) === 1 && (await zed.locator('#hhMembers li').count()) === 1);
  // Olive's invite link only ever lets someone into Olive's household
  await olive.selectOption('#hhInvitePreset', 'everything'); await olive.click('#hhAddRoommate'); await olive.waitForSelector('#hhInviteLink');
  const link = await olive.inputValue('#hhInviteLink');
  ck('the invite link carries only an id and a code', /\?join=[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(link) && !SECRETS.some(s => link.includes(s)), link.replace(BASE, ''));
  await zed.waitForTimeout(300);
  ck('creating an invite in one household changes nothing in the other', !(await text(zed)).includes('Olive'));

  // ---------- Alice joins Olive's household and edits the same bill ----------
  const alice = await open();
  await alice.goto(link); await alice.fill('#hhName', 'Alice'); await alice.click('#hhSignIn');
  await alice.waitForSelector('#hhAcceptJoin'); await alice.click('#hhAcceptJoin'); await alice.waitForSelector('#hhRole');
  ck('Alice sees Olive’s household but not Zed’s', (await text(alice)).includes('Flat 4B') && !(await text(alice)).includes('Office'));
  await until(olive, () => document.querySelectorAll('#hhMembers li').length === 2);
  for (const p of [olive, alice]) await p.click('#tab-bills');

  const rent = '.hh-bill[data-cat=rent]';
  await olive.fill(rent + ' [data-f=total]', '7000'); await olive.click(rent + ' [data-f=save]');
  ck('first save of the rent bill works', await until(olive, () => document.querySelector('#hhToast') && document.querySelector('#hhToast').textContent.includes('saved')));
  await until(olive, () => document.querySelector('.hh-bill[data-cat=rent]').dataset.ver === '1');
  ck('Alice sees Olive’s rent arrive', await until(alice, () => document.querySelector('.hh-bill[data-cat=rent] [data-f=total]').value.includes('7000')));
  // both now change the rent; Alice starts typing first, Olive saves, then Alice saves from the old version
  await alice.fill(rent + ' [data-f=total]', '7200');
  await olive.fill(rent + ' [data-f=total]', '7100'); await olive.click(rent + ' [data-f=save]');
  await until(alice, () => !document.querySelector('.hh-bill[data-cat=rent] [data-f=total]').matches(':focus'));
  await olive.waitForTimeout(600);
  await alice.click(rent + ' [data-f=save]');
  const conflict = await until(alice, () => /changed by someone else/i.test(document.querySelector('.hh-bill[data-cat=rent] [data-f=err]').textContent));
  ck('Alice is told the bill was changed by someone else', conflict);
  ck('her form shows the latest saved value, not her stale 7200', (await alice.inputValue(rent + ' [data-f=total]')).includes('7100'));
  await alice.click(rent + ' [data-f=save]');
  ck('after refreshing she can save', await until(alice, () => document.querySelector('#hhToast').textContent.includes('saved')));

  // ---------- currency setting ----------
  await olive.click('#hhSettings summary');
  await olive.selectOption('#hhsCurrency', 'USD'); await olive.selectOption('#hhsLocale', 'en-US'); await olive.click('#hhsSave');
  ck('owner changes the household currency to USD', await until(olive, () => document.querySelector('#foodTotal').textContent.startsWith('$')));
  ck('members see dollars too', await until(alice, () => document.querySelector('#foodTotal').textContent.startsWith('$')));
  ck('amount labels follow the currency symbol', (await olive.locator('label[for=fAmount] .cur').innerText()) === '$');
  ck('the other household is still in rupees', (await zed.innerText('#foodTotal')).startsWith('₹'));
  await olive.selectOption('#hhsSplit', 'payer'); await olive.click('#hhsSave');
  await olive.waitForTimeout(500);
  await olive.click('#tab-food'); await addFood(olive, '10', 'Tea');          // saving resets the form, which applies the default
  const ticked = await olive.locator('#fPeople input[type=checkbox]:checked').count();
  ck('default split "only the payer" ticks one person on a new entry', ticked === 1, 'ticked=' + ticked);

  // ---------- privacy: nothing personal in addresses, requests or logs ----------
  const leak = list => list.filter(x => SECRETS.some(s => decodeURIComponent(x).includes(s)));
  ck('no name, note or amount ever appeared in a page address', leak(seen.urls).length === 0, leak(seen.urls).join(' | '));
  ck('no name, note or amount was sent in any request address or body', leak(seen.requests).length === 0, leak(seen.requests).slice(0, 2).join(' | '));
  ck('nothing personal was written to the browser console', leak(seen.console).length === 0, leak(seen.console).slice(0, 2).join(' | '));
  const external = seen.requests.filter(r => !r.startsWith(BASE) && !r.startsWith('data:') && !r.startsWith('blob:'));
  ck('the page made no requests to other sites (no analytics or trackers)', external.length === 0, external.slice(0, 3).join(' | '));

  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
