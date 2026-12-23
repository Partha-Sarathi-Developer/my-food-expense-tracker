/* Your own settings and bill columns: the name of the internet menu, extra bill columns and their monthly amounts.
   Saved on this device, and copied to your account by household/personal-sync.js. Never shared with roommates.
   Classic script, loaded before the bills script, which adds these columns to the monthly totals.

   Stored as { c: {id: {name, order, hidden, every: {'YYYY-MM': paise|null}}},
               a: {'YYYY-MM_id': {paise: paise|null}},
               p: {app: {actName}} }
   Money is whole paise. `every` is a standing amount from a month onwards, so changing it never rewrites earlier months.
   An amount typed into one month (in `a`) wins over the standing one; null there means "nothing this month". */
(() => {
  'use strict';
  const KEY = 'tt_personal_v1';
  const DIRTY_KEY = 'tt_personal_dirty_v1';   // what changed here that the account may not have yet
  const MAX_COLUMNS = 12, NAME_MAX = 30, MAX_PAISE = 1000000000, ROWS = 6;
  const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const isPaise = v => Number.isInteger(v) && v >= 0 && v <= MAX_PAISE;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // ---- Data ---------------------------------------------------------------
  let data = { c: {}, a: {}, p: {} };
  // Safe load: bad data never breaks the page, and the unreadable copy is kept aside before anything overwrites it.
  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(KEY);
      if (raw === null) return;
      const d = JSON.parse(raw);
      if (!isObj(d)) throw new Error('not an object');
      data = { c: isObj(d.c) ? d.c : {}, a: isObj(d.a) ? d.a : {}, p: isObj(d.p) ? d.p : {} };
    } catch (e) {
      try { if (raw !== null) localStorage.setItem(KEY + '_corrupt_backup', raw); } catch (err) { /* storage off */ }
    }
  }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* storage off or full */ } };
  const markDirty = marks => {
    try {
      const list = JSON.parse(localStorage.getItem(DIRTY_KEY) || '[]');
      localStorage.setItem(DIRTY_KEY, JSON.stringify([...new Set([...(Array.isArray(list) ? list : []), ...marks])]));
    } catch (e) { /* storage off or full */ }
  };
  // What to send for a change: for an existing column only the parts that differ ('c/id:name'), so that another
  // device's changes to the rest of it survive. Anything else goes whole ('c/id', 'a/month_id', 'p/app').
  const marksFor = (kind, id, before, value) => {
    const key = kind + '/' + id;
    if (kind !== 'c' || !isObj(before)) return [key];
    const was = isObj(before.every) ? before.every : {};
    return ['name', 'order', 'hidden'].filter(f => before[f] !== value[f]).map(f => key + ':' + f)
      .concat(Object.keys(value.every).filter(m => was[m] !== value.every[m]).map(m => key + ':every.' + m));
  };
  load();
  // What was already waiting before anyone could touch this page (household/personal-sync.js tells the two apart).
  const dirtyAtLoad = (() => { try { const v = JSON.parse(localStorage.getItem(DIRTY_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } })();

  const changed = (keys, remote) => window.dispatchEvent(new CustomEvent('personal-change', { detail: { keys, remote } }));
  // A change made here: re-read first (another tab may have saved), change only this item, and remember to upload it.
  function put(kind, id, value) {
    load();
    const marks = marksFor(kind, id, data[kind][id], value);
    data[kind][id] = value;
    save();
    markDirty(marks);
    changed([kind + '/' + id], false);
  }
  // The account returns map keys in its own order, so compare with the keys sorted.
  const flat = v => JSON.stringify(v, (k, x) => (isObj(x) ? Object.keys(x).sort().reduce((o, key) => { o[key] = x[key]; return o; }, {}) : x));
  // Changes arriving from the account (household/personal-sync.js).
  function apply(list) {
    load();
    const keys = [];
    list.forEach(({ kind, id, value }) => {
      if (!data[kind] || flat(data[kind][id]) === flat(value)) return;
      data[kind][id] = value;
      keys.push(kind + '/' + id);
    });
    if (keys.length) { save(); changed(keys, true); }
  }
  const get = key => { const [kind, id] = key.split('/'); return data[kind] ? data[kind][id] : undefined; };
  const keys = () => ['c', 'a', 'p'].flatMap(kind => Object.keys(data[kind]).map(id => kind + '/' + id));

  function cleanColumn(v) {
    if (!isObj(v) || typeof v.name !== 'string' || !v.name.trim()) return null;
    const every = {};
    if (isObj(v.every)) Object.keys(v.every).forEach(m => { if (MONTH.test(m) && (v.every[m] === null || isPaise(v.every[m]))) every[m] = v.every[m]; });
    return { name: v.name.trim().slice(0, NAME_MAX), order: Number.isInteger(v.order) && v.order >= 0 ? v.order : 0, hidden: v.hidden === true, every };
  }
  const columns = () => Object.keys(data.c).map(id => { const c = cleanColumn(data.c[id]); return c && { id, ...c }; })
    .filter(Boolean).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const visible = () => columns().filter(c => !c.hidden);
  // The standing amount in force for a month: the newest one set on or before it.
  const standing = (c, month) => { const from = Object.keys(c.every).filter(m => m <= month).sort().pop(); return from === undefined ? null : c.every[from]; };
  const typed = (id, month) => { const a = data.a[month + '_' + id]; return isObj(a) && (a.paise === null || isPaise(a.paise)) ? a.paise : undefined; };
  const amountFor = (c, month) => { const t = typed(c.id, month); return t === undefined ? standing(c, month) : t; };
  const totalFor = month => visible().reduce((sum, c) => sum + (amountFor(c, month) || 0), 0);
  const enteredIn = month => visible().some(c => isPaise(typed(c.id, month)));
  const months = () => Object.keys(data.a).filter(k => isObj(data.a[k]) && isPaise(data.a[k].paise)).map(k => k.slice(0, 7)).filter(m => MONTH.test(m));
  const actName = () => { const n = data.p.app && data.p.app.actName; return typeof n === 'string' && n.trim() ? n.trim().slice(0, NAME_MAX) : null; };

  // ---- The monthly bills table on Home -------------------------------------
  const root = document.getElementById('billTable');
  const body = root && root.querySelector('.bt-body');
  const dialog = el('dialog', 'bt-dialog');
  dialog.setAttribute('aria-labelledby', 'btDialogTitle');
  document.body.appendChild(dialog);
  window.addEventListener('screenchange', () => { if (dialog.open) dialog.close(); });   // Back button while it is open
  let shownMonth = '';

  const monthName = (key, month) => { const [y, m] = key.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-IN', { month, year: 'numeric' }); };
  // After a repaint: the first of these controls that exists, so keyboard and screen-reader users keep their place.
  const focusOn = (...wanted) => {
    for (const key of wanted) {
      const next = key && Array.from(body.querySelectorAll('[data-focus]')).find(e => e.getAttribute('data-focus') === key);
      if (next && !next.disabled) { next.focus(); return; }
    }
  };

  const button = (cls, text, focusKey, label, onClick) => {
    const b = el('button', cls, text); b.type = 'button';
    b.setAttribute('data-focus', focusKey);
    if (label) b.setAttribute('aria-label', label);
    b.onclick = onClick;
    return b;
  };

  function paint(month) {
    if (!body || !window.expenseData) return;
    shownMonth = month;
    const { monthTotals, prevMonthKey, fmt, partNames } = window.expenseData;
    const names = partNames();
    const builtIn = ['rent', 'elec', 'act', 'other'].filter(k => names[k]);
    const mine = visible(), all = columns();
    const rows = []; for (let m = month; rows.length < ROWS; m = prevMonthKey(m)) rows.unshift(m);
    const money = p => (p === null || p === undefined ? '—' : fmt(p));

    const table = el('table', 'bt-table');
    table.appendChild(el('caption', 'sr-only', 'Bills for the six months up to ' + monthName(month, 'long')));
    const head = el('tr');
    const th = (content, scope) => { const c = el('th'); c.scope = scope; c.append(content); return c; };
    head.appendChild(th('Month', 'col'));
    builtIn.forEach(k => head.appendChild(th(names[k], 'col')));
    mine.forEach(c => head.appendChild(th(button('bt-cell', c.name, 'head ' + c.id, 'Change column ' + c.name, () => editColumn(c.id)), 'col')));
    head.appendChild(th('Bills total', 'col'));
    const thead = el('thead'); thead.appendChild(head);

    const tbody = el('tbody');
    rows.forEach(m => {
      const t = monthTotals(m), tr = el('tr');
      tr.appendChild(th(monthName(m, 'short'), 'row'));
      let total = 0;
      builtIn.forEach(k => { total += t[k] || 0; tr.appendChild(el('td', null, money(t[k]))); });
      mine.forEach(c => {
        const amount = amountFor(c, m);
        total += amount || 0;
        const td = el('td');
        td.appendChild(button('bt-cell', money(amount), m + ' ' + c.id,
          c.name + ', ' + monthName(m, 'long') + ': ' + (amount === null ? 'nothing entered' : fmt(amount)) + '. Change', () => editAmount(c.id, m)));
        tr.appendChild(td);
      });
      tr.appendChild(el('td', null, fmt(total)));
      tbody.appendChild(tr);
    });
    table.append(thead, tbody);

    const scroll = el('div', 'bt-scroll');
    scroll.tabIndex = 0; scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', 'Monthly bills table');
    scroll.setAttribute('data-focus', 'table');
    scroll.appendChild(table);

    const actions = el('div', 'bt-actions');
    const add = button('bt-add', '+ Add column', 'add', null, addColumn);
    add.disabled = all.length >= MAX_COLUMNS;
    actions.appendChild(add);
    all.filter(c => c.hidden).forEach(c => actions.appendChild(button('bt-show', 'Show ' + c.name, 'show ' + c.id, null, () => {
      put('c', c.id, stored(c, { hidden: false }));
      setTimeout(() => focusOn('head ' + c.id, 'add', 'table'));   // this button is gone once the table is redrawn
    })));
    const note = el('p', 'bt-note', all.length >= MAX_COLUMNS ? 'You have the most columns allowed (' + MAX_COLUMNS + '). Hidden ones count too.'
      : mine.length ? 'Underlined columns are yours: choose a name or an amount to change it.' : 'Add your own columns, such as Maintenance or Water charges.');

    const before = body.querySelector('.bt-scroll'), left = before ? before.scrollLeft : 0;
    const restoreFocus = holdFocus(body);
    body.replaceChildren(scroll, actions, note);
    scroll.scrollLeft = left;
    restoreFocus();
  }

  // ---- Adding and changing: one small dialog --------------------------------
  const stored = (c, patch) => ({ name: c.name, order: c.order, hidden: c.hidden, every: c.every, ...patch });
  // value of a money box: paise, null when left empty, NaN when it is not an amount.
  const paiseOf = input => {
    const v = input.value.trim();
    if (v === '') return input.validity.badInput ? NaN : null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n * 100 <= MAX_PAISE ? Math.round(n * 100) : NaN;
  };
  const BAD_AMOUNT = 'Enter an amount of zero or more, like 500 or 499.50.';
  const rupees = p => (p === null || p === undefined ? '' : String(p / 100));
  const nameProblem = (name, ownId) => !name ? 'Type a name for the column.'
    : columns().some(c => c.id !== ownId && c.name.toLowerCase() === name.toLowerCase()) ? 'You already have a column called ' + name + '.' : '';

  function openDialog(title, fields, onSave, extra) {
    let returnTo = document.activeElement && document.activeElement.getAttribute('data-focus');
    const form = el('form'); form.noValidate = true;
    const heading = el('h4', null, title); heading.id = 'btDialogTitle';
    form.appendChild(heading);
    const inputs = {};
    fields.forEach(f => {
      const label = el('label', null, f.label);
      const input = document.createElement('input');
      input.type = f.type; input.name = f.name; input.value = f.value; input.autocomplete = 'off';
      if (f.type === 'number') { input.min = '0'; input.step = '0.01'; input.inputMode = 'decimal'; } else input.maxLength = NAME_MAX;
      label.appendChild(input); form.appendChild(label); inputs[f.name] = input;
    });
    const err = el('p', 'bt-err'); err.setAttribute('role', 'alert');
    const actions = el('div', 'bt-actions');
    const ok = el('button', null, 'Save'); ok.type = 'submit';
    const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
    const close = () => dialog.close();
    cancel.onclick = close;
    actions.append(ok, cancel);
    if (extra) { const b = el('button', null, extra.label); b.type = 'button'; b.onclick = () => { extra.run(); returnTo = extra.focus; close(); }; actions.appendChild(b); }
    form.append(err, actions);
    form.onsubmit = ev => {
      ev.preventDefault();
      const problem = onSave(inputs);
      if (problem) err.textContent = problem; else close();
    };
    // Saving repaints the table, so go back to the matching new control.
    dialog.onclose = () => focusOn(returnTo, 'add', 'table');
    dialog.replaceChildren(form);
    dialog.showModal();
    const first = form.querySelector('input');
    if (first) { first.focus(); first.select(); }
  }

  function addColumn() {
    const month = shownMonth;
    openDialog('New column', [
      { name: 'name', label: 'Column name', type: 'text', value: '' },
      { name: 'every', label: 'Same amount every month from ' + monthName(month, 'long') + ', in ₹ (optional)', type: 'number', value: '' }
    ], inputs => {
      const name = inputs.name.value.trim(), every = paiseOf(inputs.every);
      load();
      const problem = nameProblem(name) || (Number.isNaN(every) ? BAD_AMOUNT : '');
      if (problem) return problem;
      const all = columns();
      if (all.length >= MAX_COLUMNS) return 'You can have up to ' + MAX_COLUMNS + ' columns.';
      const id = 'c' + Array.from(crypto.getRandomValues(new Uint8Array(10)), b => (b % 36).toString(36)).join('');
      put('c', id, { name, order: all.reduce((max, c) => Math.max(max, c.order), 0) + 1, hidden: false, every: every === null ? {} : { [month]: every } });
      return '';
    });
  }

  function editColumn(id) {
    const month = shownMonth, c = columns().find(x => x.id === id);
    if (!c) return;
    const was = standing(c, month);
    openDialog('Column: ' + c.name, [
      { name: 'name', label: 'Column name', type: 'text', value: c.name },
      { name: 'every', label: 'Same amount every month from ' + monthName(month, 'long') + ', in ₹ (empty for none)', type: 'number', value: rupees(was) }
    ], inputs => {
      const name = inputs.name.value.trim(), every = paiseOf(inputs.every);
      load();
      const now = columns().find(x => x.id === id);
      if (!now) return 'This column is no longer there.';
      const problem = nameProblem(name, id) || (Number.isNaN(every) ? BAD_AMOUNT : '');
      if (problem) return problem;
      // Only a changed amount is recorded, from this month on; earlier months keep what they had.
      put('c', id, stored(now, { name, every: every === was ? now.every : { ...now.every, [month]: every } }));
      return '';
    }, { label: 'Hide column', focus: 'show ' + id, run: () => { const now = columns().find(x => x.id === id); if (now) put('c', id, stored(now, { hidden: true })); } });
  }

  function editAmount(id, month) {
    const c = columns().find(x => x.id === id);
    if (!c) return;
    const was = amountFor(c, month);
    openDialog(c.name + ' · ' + monthName(month, 'long'), [{ name: 'amount', label: 'Amount in ₹ (empty for nothing)', type: 'number', value: rupees(was) }], inputs => {
      const paise = paiseOf(inputs.amount);
      if (Number.isNaN(paise)) return BAD_AMOUNT;
      if (paise !== was) put('a', month + '_' + id, { paise });
      return '';
    });
  }

  // ---- Your name for the internet menu (Settings) ---------------------------
  const form = document.getElementById('psForm');
  if (form) {
    const box = document.getElementById('psName'), err = document.getElementById('psErr'), msg = document.getElementById('psMsg');
    const paintName = () => {
      box.placeholder = (window.appConfig && window.appConfig.label('actQuarter')) || 'ACT Fibre';
      if (document.activeElement !== box) box.value = actName() || '';
    };
    const store = (name, said) => { err.textContent = ''; put('p', 'app', { actName: name }); box.value = name; msg.textContent = said; };
    form.onsubmit = ev => {
      ev.preventDefault();
      const name = box.value.trim();
      msg.textContent = '';
      if (!name) { err.textContent = 'Type a name, or choose Use default.'; box.focus(); return; }
      store(name.slice(0, NAME_MAX), 'Saved');
    };
    document.getElementById('psReset').onclick = () => store('', 'Using the default name');
    box.oninput = () => { err.textContent = ''; msg.textContent = ''; };
    window.addEventListener('personal-change', paintName);
    window.addEventListener('appconfig-change', paintName);
    paintName();
  }

  // Saved in another tab: take it and redraw.
  window.addEventListener('storage', ev => { if (ev.key === KEY) { load(); changed([], true); } });

  window.personal = { visible, totalFor, enteredIn, months, actName, paint, get, keys, apply, flat, columns, amountFor, dirtyAtLoad };
  if (typeof buildMonthOptions === 'function') buildMonthOptions();   // months that only have your own amounts
})();
