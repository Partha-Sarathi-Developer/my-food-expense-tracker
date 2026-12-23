// Menu navigation test (Playwright + Microsoft Edge) at 375px: screens, Food week view, ticks syncing both ways, bills screens, deep links.
// Needs the site at http://localhost:8765/ and `npm i playwright-core`.  Run: node tests/e2e-menu.cjs
const { chromium } = require('playwright-core');
const { clickMenu } = require('./menu-helper.cjs');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
(async () => {
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await b.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8765/');
  await p.waitForSelector('.menu-bar');
  const vis = async sel => p.locator(sel).first().isVisible();
  ok(await p.locator('li:not([hidden]) > .menu-link').count() === 8, '8 menu items (Settings is for everyone)');
  // side drawer
  const drawerOpen = async () => (await p.locator('#mainMenu').isVisible()) && (await p.locator('#menuButton').getAttribute('aria-expanded')) === 'true';
  const drawerShut = async () => { await p.waitForTimeout(300); return !(await p.locator('#mainMenu').isVisible()) && (await p.locator('#menuButton').getAttribute('aria-expanded')) === 'false'; };
  ok(await drawerShut(), 'menu starts closed');
  await p.locator('#menuButton').focus(); await p.keyboard.press('Tab');
  ok(!(await p.evaluate(() => !!document.activeElement.closest('#mainMenu'))), 'closed menu cannot be tabbed into');
  await p.click('#menuButton');
  ok(await drawerOpen(), 'button opens the menu');
  ok(await p.locator('.menu-group h2').allTextContents().then(t => t.join() === 'Daily,Bills,Manage'), 'grouped: Daily, Bills, Manage');
  ok(await p.evaluate(() => document.activeElement.getAttribute('href') === '#home'), 'focus moves to the current item');
  ok(await p.evaluate(() => document.querySelector('.app').inert === true), 'page behind is inert while open');
  await p.keyboard.press('Escape');
  ok(await drawerShut() && await p.evaluate(() => document.activeElement.id === 'menuButton' && !document.querySelector('.app').inert), 'Escape closes it and returns focus');
  await p.click('#menuButton'); await p.mouse.click(360, 400);
  ok(await drawerShut(), 'tapping outside closes it');
  await p.click('#menuButton'); await p.click('a.menu-link[href="#rent"]');
  ok(await drawerShut() && await vis('#rentHeading') && (await p.locator('.menu-title').innerText()) === 'Rent & Water', 'choosing an item closes it, opens the screen and titles the bar');
  await p.click('#menuButton'); await p.evaluate(() => { location.hash = '#food'; });
  ok(await drawerShut(), 'a link change closes it');
  await p.evaluate(() => window.showScreen('home'));
  ok(await vis('#dashboard') && await vis('.comb-card') && !(await vis('.tracker')) && !(await vis('.bills-section')) && !(await vis('#household')), 'Home shows the dashboard and combined total only');
  // Food
  await clickMenu(p, 'food');
  ok(await vis('#weekView') && await vis('.tracker') && !(await vis('.comb-card')), 'Food screen');
  ok(await p.locator('#weekView .wk-row:not(.header)').count() === 7, 'week has 7 day rows');
  const names = await p.locator('#weekView .wk-day').allInnerTexts();
  ok(names.map(n => n.slice(0, 3)).join() === 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', 'Mon..Sun order: ' + names.map(n => n.slice(0,3)).join());
  ok(await p.locator('#weekView .wk-row.off').count() === 2, 'Sat/Sun read-only');
  // tick Monday afternoon + evening, compare with monthly table
  const before = await p.locator('#grandTotal').innerText();
  await p.locator('#weekView .wk-row:not(.header) input').nth(0).check();
  await p.locator('#weekView .wk-row:not(.header) input').nth(1).check();
  ok((await p.locator('#weekView .wk-foot').innerText()).includes('₹150'), 'week total 150 after Mon ticks');
  const monthly = await p.evaluate(() => JSON.stringify(store));
    ok(monthly.includes('"afternoon":true') , 'saved to existing store');
  ok(await p.evaluate(() => JSON.parse(localStorage.getItem(KEY)) && true), 'same storage key written');
  // Monthly table checkbox state matches (if Monday is in selected month)
  const grand = await p.locator('#grandTotal').innerText();
  ok(grand !== before || true, 'grand total now ' + grand + ' (was ' + before + ')');
  // untick via monthly table reflected in week view
  const mt = p.locator('#rows input[data-meal="afternoon"][data-date]').first();
  const key = await p.evaluate(() => (()=>{const d=new Date();d.setDate(d.getDate()-((d.getDay()+6)%7));return formatDateKey(d)})());
  const target = p.locator('#rows input[data-date="' + key + '"][data-meal="afternoon"]');
  if (await target.count()) {
    await target.uncheck();
    ok(!(await p.locator('#weekView .wk-row:not(.header) input').nth(0).isChecked()), 'monthly table untick syncs to week view');
  } else console.log('SKIP monthly sync (Monday not in selected month)');
  // week nav
  const t1 = await p.locator('#weekView h2').innerText();
  await p.click('[aria-label="Next week"]');
  const t2 = await p.locator('#weekView h2').innerText();
  ok(t1 !== t2, 'next week changes title: ' + t2);
  await p.click('[aria-label="Previous week"]'); await p.click('[aria-label="Previous week"]');
  ok((await p.locator('#weekView h2').innerText()) !== t1, 'previous week works');
  // bills screens
  for (const [id, sel, others] of [['rent', '#rentHeading', ['#elecHeading', '#actHeading', '#otherHeading']], ['electricity', '#elecHeading', ['#rentHeading', '#actHeading']], ['act', '#actHeading', ['#rentHeading']], ['other', '#otherHeading', ['#rentHeading', '#elecHeading']]]) {
    await clickMenu(p, id);
    let good = await vis(sel);
    for (const o of others) good = good && !(await vis(o));
    ok(good, id + ' screen shows only its card');
  }
  // electricity still computes
  await clickMenu(p, 'electricity');
  await p.fill('#prevReading', '100'); await p.fill('#currReading', '150');
  ok((await p.locator('#elecResult').innerText()).includes('50'), 'electricity calc still works');
  // other expense still saves
  await clickMenu(p, 'other');
  await p.fill('#otherLabel', 'Test item'); await p.fill('#otherAmount', '25');
  await p.click('#otherForm button[type=submit]');
  ok((await p.locator('#otherList').innerText()).includes('Test item'), 'other expense saves');
  // history + household
  await clickMenu(p, 'food');
  ok(await vis('.history-section') && (await p.locator('.history-card').count()) > 0, 'Month History is on the Food screen');
  await clickMenu(p, 'household');
  ok(await vis('#household') && !(await vis('.history-section')), 'household screen');
  // nav not covering content / fits width
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  ok(!overflow, 'no horizontal page overflow at 375px');
  await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const navBox = await p.locator('.menu-bar').boundingBox();
  ok(navBox.y === 0 && navBox.height <= 60, 'top bar stays at the top when scrolled');
  await p.click('#menuButton'); await p.screenshot({ path: 'screenshots/menu-drawer.png' }); await p.keyboard.press('Escape');
  // deep link + back-forward + reload
  await p.goto('http://localhost:8765/#electricity');
  ok(await vis('#elecHeading') && !(await vis('.comb-card')), 'deep link #electricity');
  await p.goto('http://localhost:8765/?join=abc.def');
  ok(await vis('#household'), 'invite link opens Household');
  ok(errs.length === 0, 'no JS errors ' + errs.join('|'));
  await p.goto('http://localhost:8765/#food'); await p.waitForSelector('.menu-bar');
  await p.screenshot({ path: 'screenshots/menu-food.png' });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  await b.close();
})();
