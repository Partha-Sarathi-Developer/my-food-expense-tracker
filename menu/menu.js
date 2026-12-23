/* Menu navigation + Food Expense week view.
   Classic script loaded after the tracker and bills scripts. Reuses the tracker's own
   `store`, saveTick(), prices and render(); adds no storage keys and no dependencies. */
(() => {
  'use strict';

  const SCREENS = [
    { id: 'home',        label: 'Home',        ico: '🏠' },
    { id: 'food',        label: 'Food',        title: 'Food Expense', desc: 'Tick your afternoon and evening meals each weekday, and set what each meal costs. See the week, the whole month and past months.', ico: '🍱' },
    { id: 'rent',        label: 'Rent & Water', title: 'Rent & Water', desc: 'Your fixed monthly room rent and water charge for the selected month.', ico: '🏢' },
    { id: 'electricity', label: 'Electricity', title: 'Electricity', desc: 'Enter the meter readings to get the units used, the bill at the rate per unit and the change from last month.', ico: '💡' },
    { id: 'act',         label: 'ACT Fibre',   title: 'ACT Fibre', desc: 'Your internet plan: the 3-month charge and the monthly share that goes into your total.', ico: '🌐' },
    { id: 'other',       label: 'Other',       title: 'Other Expenses', desc: 'Add one-off costs such as gas or groceries and see the subtotal for the month.', ico: '🧾' },
    { id: 'settings',    label: 'Settings',    title: 'Settings', desc: 'Owner only: switch menus on or off and set field names and standard amounts.', ico: '⚙️' },
    { id: 'household',   label: 'Household',   title: 'Household', desc: 'Share costs with roommates: add people, split food and bills fairly and settle up. Syncs live when you sign in.', ico: '👥' }
  ];
  const IDS = SCREENS.map(s => s.id);
  // Old links keep working: #history opens the Food screen at its Month History block.
  const ALIAS = { history: { screen: 'food', anchor: 'historySection' } };
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  // ---- Screens -----------------------------------------------------------
  const tagged = Array.from(document.querySelectorAll('[data-screen]'));
  const links = new Map();
  let active = null;
  // Access control: the household code tells this menu which screens the signed-in person may open (null = all, for personal use).
  // This only hides things; the real protection is firestore.rules.
  let allowed = null;
  // Settings appears only when the household code says this person is the owner.
  const isAllowed = id => id === 'home' || (allowed ? allowed.indexOf(id) >= 0 : id !== 'settings');
  window.screenAllowed = isAllowed;
  // A link or reload asking for Settings arrives before the household code has said whether this person is the owner:
  // remember it until that answer comes, or the person goes somewhere else.
  let waiting = null;
  window.setAllowedScreens = list => {
    allowed = Array.isArray(list) ? list.slice() : null;
    links.forEach((a, key) => { a.parentElement.hidden = !isAllowed(key); });
    groups.forEach(g => { g.box.hidden = !g.ids.some(isAllowed); });
    if (active && !isAllowed(active)) { const was = active; show('home', true); window.dispatchEvent(new CustomEvent('screen-denied', { detail: { id: was } })); }
    window.dispatchEvent(new CustomEvent('access-change'));
    if (typeof render === 'function') render();      // redraw the Home dashboard without hidden figures
    if (!waiting) return;
    const want = waiting;
    if (isAllowed(want)) { show(want, true); return; }
    if (location.hash === '#' + want) history.replaceState(null, '', '#home');
    // No list means signed out, or not known yet: the household code sends that first on a reload, so keep waiting.
    if (!list) return;
    waiting = null;
    window.dispatchEvent(new CustomEvent('screen-denied', { detail: { id: want } }));
  };

  // The owner can rename the internet plan: carry that name to the menu, the headings and the tab title.
  const nameOf = s => (s.id === 'act' ? fieldLabel('actQuarter', s.label) : s.label);
  const titleOf = s => (s.id === 'act' ? nameOf(s) : s.title || '');
  function paintTitles() {
    const meta = SCREENS.find(s => s.id === active);
    if (!meta) return;
    const title = titleOf(meta);
    const t = document.getElementById('screenTitle'); if (t) t.textContent = title;
    if (topTitle) topTitle.textContent = nameOf(meta);
    const ph = document.getElementById('pageHeadTitle'), pd = document.getElementById('pageHeadDesc');
    if (ph) ph.textContent = title;
    if (pd) pd.textContent = meta.desc || '';
    document.title = meta.id === 'home' ? 'TenantTrack' : title + ' · TenantTrack';
  }

  function show(id, push) {
    waiting = null;
    if (IDS.indexOf(id) < 0) id = 'home';
    if (!isAllowed(id)) { const denied = id; id = 'home'; push = true; window.dispatchEvent(new CustomEvent('screen-denied', { detail: { id: denied } })); }
    const moved = active !== null && active !== id;
    active = id;
    document.body.setAttribute('data-screen', id);
    paintTitles();
    if (moved && announcer) { const meta = SCREENS.find(s => s.id === id); announcer.textContent = titleOf(meta) || nameOf(meta); }   // read out the new screen
    tagged.forEach(el => {
      const wanted = el.getAttribute('data-screen').split(/\s+/);
      el.hidden = wanted.indexOf(id) < 0;
    });
    links.forEach((a, key) => {
      if (key === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (push && location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    window.scrollTo(0, 0);
    window.dispatchEvent(new CustomEvent('screenchange', { detail: { id } }));
  }

  // Open a screen by id or by an old alias (such as 'history'); used by the menu, the hash and other scripts.
  function go(raw, push) {
    const al = ALIAS[raw];
    show(al ? al.screen : raw, push && !al);
    if (al && isAllowed(al.screen)) { const t = document.getElementById(al.anchor); if (t) t.scrollIntoView({ block: 'start' }); }
  }
  window.showScreen = id => go(id, true);

  // ---- Menu: a top bar with a button that opens a grouped side drawer ------
  const GROUPS = [['Daily', ['home', 'food']], ['Bills', ['rent', 'electricity', 'act', 'other']], ['Manage', ['household', 'settings']]];
  const groups = [];
  let drawer, backdrop, opener, topTitle, subtitle, announcer;

  const isOpen = () => drawer.classList.contains('open');
  // Everything behind the open drawer is made inert, so focus and screen readers stay inside it.
  function setBackground(inert) {
    [document.querySelector('.app'), opener.parentElement].forEach(n => { if (n) n.inert = inert; });
  }
  function openMenu() {
    drawer.classList.add('open'); backdrop.hidden = false; opener.setAttribute('aria-expanded', 'true');
    document.body.classList.add('menu-open'); setBackground(true);
    const target = drawer.querySelector('li:not([hidden]) > .menu-link[aria-current="page"]') || drawer.querySelector('li:not([hidden]) > .menu-link');
    if (target) target.focus();
  }
  function closeMenu(returnFocus) {
    if (!isOpen()) return;
    drawer.classList.remove('open'); backdrop.hidden = true; opener.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('menu-open'); setBackground(false);
    if (returnFocus) opener.focus();
  }

  function menuItem(s) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.className = 'menu-link';
    a.href = '#' + s.id;
    const ico = el('span', 'menu-ico', s.ico); ico.setAttribute('aria-hidden', 'true');
    a.append(ico, el('span', null, s.label));
    a.addEventListener('click', ev => { ev.preventDefault(); closeMenu(true); show(s.id, true); });
    links.set(s.id, a);
    li.hidden = !isAllowed(s.id);
    li.appendChild(a);
    return li;
  }

  function buildMenu() {
    const bar = el('header', 'menu-bar');
    opener = el('button', 'menu-btn', '☰');
    opener.type = 'button'; opener.id = 'menuButton';
    opener.setAttribute('aria-label', 'Open menu');
    opener.setAttribute('aria-expanded', 'false');
    opener.setAttribute('aria-controls', 'mainMenu');
    opener.addEventListener('click', openMenu);
    topTitle = el('span', 'menu-title', 'TenantTrack');
    bar.append(opener, topTitle);

    backdrop = el('div', 'menu-backdrop'); backdrop.hidden = true;
    backdrop.addEventListener('click', () => closeMenu(true));

    drawer = el('nav', 'menu-drawer'); drawer.id = 'mainMenu';
    drawer.setAttribute('aria-label', 'Main menu');
    const head = el('div', 'menu-head');
    subtitle = el('span', 'menu-sub', 'Personal tracker');
    const shut = el('button', 'menu-close', '✕'); shut.type = 'button';   // for touch screen readers: no Escape key, no visible backdrop
    shut.setAttribute('aria-label', 'Close menu');
    shut.addEventListener('click', () => closeMenu(true));
    head.append(shut, el('strong', null, 'TenantTrack'), subtitle);
    drawer.appendChild(head);
    GROUPS.forEach(([name, ids]) => {
      const box = el('div', 'menu-group');
      const ul = el('ul', 'menu-list');
      ids.forEach(id => ul.appendChild(menuItem(SCREENS.find(s => s.id === id))));
      box.append(el('h2', null, name), ul);
      box.hidden = !ids.some(isAllowed);
      groups.push({ box, ids });
      drawer.appendChild(box);
    });

    // Outside the page content, so it is there on every screen (the sticky month bar is not).
    announcer = el('p', 'sr-only'); announcer.id = 'screenAnnounce';
    announcer.setAttribute('aria-live', 'polite');

    document.body.prepend(bar);
    document.body.append(backdrop, drawer, announcer);
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeMenu(true); });
  }
  // The household code names the household and the person's role under the app name.
  window.setMenuSubtitle = text => { if (subtitle) subtitle.textContent = text || 'Personal tracker'; };

  // ---- Food Expense: Monday..Sunday ---------------------------------------
  let anchor = new Date();
  const host = document.getElementById('weekView');

  function weekDates(d) {
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));   // back to Monday
    return WEEKDAYS.map((_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }

  function dayRecord(dateKey) {
    const month = store[dateKey.slice(0, 7)];
    const rec = month && typeof month === 'object' ? month[dateKey] : null;
    return { afternoon: !!(rec && rec.afternoon), evening: !!(rec && rec.evening) };
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function renderWeek() {
    if (!host) return;
    const days = weekDates(anchor);
    const todayKey = formatDateKey(new Date());
    const fmtD = d => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });

    const head = el('div', 'wk-head');
    const prev = el('button', 'wk-nav', '‹'); prev.type = 'button'; prev.setAttribute('aria-label', 'Previous week');
    const next = el('button', 'wk-nav', '›'); next.type = 'button'; next.setAttribute('aria-label', 'Next week');
    prev.setAttribute('data-focus', 'prev'); next.setAttribute('data-focus', 'next');
    prev.onclick = () => { anchor = new Date(days[0].getFullYear(), days[0].getMonth(), days[0].getDate() - 7); renderWeek(); };
    next.onclick = () => { anchor = new Date(days[0].getFullYear(), days[0].getMonth(), days[0].getDate() + 7); renderWeek(); };
    const title = el('h2', null, 'Week of ' + fmtD(days[0]) + ' – ' + fmtD(days[6]) + ' ' + days[6].getFullYear());
    head.append(prev, title, next);

    const header = el('div', 'wk-row header');
    ['Day', fieldLabel('afternoon', 'Afternoon'), fieldLabel('evening', 'Evening'), 'Total'].forEach(t => header.appendChild(el('div', null, t)));

    const list = el('div');
    let weekTotal = 0;
    days.forEach((d, i) => {
      const key = formatDateKey(d);
      const isWeekend = i >= 5;
      const row = el('div', 'wk-row' + (isWeekend ? ' off' : '') + (key === todayKey ? ' today' : ''));
      const dayCell = el('div', 'wk-day', WEEKDAYS[i]);
      dayCell.appendChild(el('span', 'wk-date', fmtD(d)));
      row.appendChild(dayCell);

      if (isWeekend) {
        row.appendChild(el('div', 'wk-off', 'Weekdays only'));
        row.appendChild(el('div', 'wk-amt', '₹0'));
      } else {
        const rec = dayRecord(key);
        const prices = { afternoon: mealPrice(key.slice(0, 7), 'afternoon'), evening: mealPrice(key.slice(0, 7), 'evening') };
        Object.entries(prices).forEach(([meal, price]) => {
          const label = el('label', 'food-toggle');
          const cb = document.createElement('input');
          cb.type = 'checkbox'; cb.checked = rec[meal];
          cb.setAttribute('aria-label', WEEKDAYS[i] + ' ' + fmtD(d) + ' ' + mealName(meal) + ' ₹' + price);
          cb.setAttribute('data-focus', key + ' ' + meal);
          cb.onchange = () => saveTick(key, meal, cb.checked);   // index.html: saves, then redraws table, history and this view
          label.append(cb, el('span', null, '₹' + price));
          row.appendChild(label);
        });
        const total = (rec.afternoon ? prices.afternoon : 0) + (rec.evening ? prices.evening : 0);
        weekTotal += total;
        row.appendChild(el('div', 'wk-amt', '₹' + total));
      }
      list.appendChild(row);
    });

    const foot = el('div', 'wk-foot');
    foot.append(el('span', null, 'Week total'), el('span', null, '₹' + weekTotal.toLocaleString('en-IN')));
    const restoreFocus = holdFocus(host);
    host.replaceChildren(head, header, list, foot);
    restoreFocus();
  }

  // Keep the week view in sync whenever the tracker re-renders (ticks, month change, history tap).
  const originalRender = render;
  render = function () { originalRender(); renderWeek(); };
  monthSelect.onchange = render;

  // The app can stay open past midnight, or into a new month: catch up when the person comes back to it.
  let shownDay = new Date().toDateString();
  function catchUp() {
    if (document.visibilityState === 'hidden' || new Date().toDateString() === shownDay) return;
    shownDay = new Date().toDateString();
    anchor = new Date();
    rollMonth();
    render();
  }
  document.addEventListener('visibilitychange', catchUp);
  window.addEventListener('focus', catchUp);

  buildMenu();
  window.addEventListener('appconfig-change', () => {
    const link = links.get('act'); if (link) link.lastChild.textContent = nameOf(SCREENS.find(s => s.id === 'act'));
    paintTitles();
  });
  const fromHash = location.hash.slice(1);
  const joining = /[?&]join=/.test(location.search);
  const first = IDS.indexOf(fromHash) >= 0 || ALIAS[fromHash] ? fromHash : (joining ? 'household' : 'home');
  if (first === 'settings') { go('home', false); waiting = first; } else go(first, false);
  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    closeMenu(false);
    waiting = null;
    if (ALIAS[id]) go(id, false); else if (IDS.indexOf(id) >= 0 && id !== active) show(id, false);
  });
  renderWeek();
})();
