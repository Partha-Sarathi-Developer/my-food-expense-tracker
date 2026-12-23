/* Home dashboard: this month at a glance, where the money goes, and the last six months.
   Read-only. Uses the bills script's monthTotals() (window.expenseData) and the tracker's own `store`; no new storage,
   no libraries. Charts are plain HTML bars with text labels, so they work in any browser and for screen readers. */
(() => {
  'use strict';
  const host = document.getElementById('dashboard');
  if (!host || !window.expenseData) return;
  const { monthTotals, prevMonthKey, fmt, partNames } = window.expenseData;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const short = paise => { const r = paise / 100; return r >= 1000 ? '₹' + (r / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : '₹' + Math.round(r); };
  const monthLabel = (key, opt) => { const [y, m] = key.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-IN', opt); };
  const dayKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

  function mealsIn(key) {
    const m = store[key]; let n = 0;
    if (m && typeof m === 'object') Object.keys(m).forEach(k => { const r = m[k]; if (r) n += (r.afternoon ? 1 : 0) + (r.evening ? 1 : 0); });
    return n;
  }
  function weekFoodPaise() {
    const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); let sum = 0;
    for (let i = 0; i < 5; i++) {
      const k = dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + i)); const m = store[k.slice(0, 7)]; const r = m && m[k];
      if (r) sum += (r.afternoon ? mealPrice(k.slice(0, 7), 'afternoon') : 0) * 100 + (r.evening ? mealPrice(k.slice(0, 7), 'evening') : 0) * 100;
    }
    return sum;
  }
  function todayState() {
    const d = new Date(), k = dayKey(d), wd = d.getDay();
    if (wd === 0 || wd === 6) return { text: 'Weekend: no meals to tick', done: true };
    const m = store[k.slice(0, 7)], r = m && m[k] ? m[k] : {};
    const n = (r.afternoon ? 1 : 0) + (r.evening ? 1 : 0);
    return { text: n === 2 ? 'Both meals ticked' : n === 1 ? '1 of 2 meals ticked' : 'No meals ticked yet', done: n === 2 };
  }

  // Colours are paired with text labels, never the only signal. The labels come from partNames().
  const PARTS = [['food', '#19734a'], ['rent', '#0891b2'], ['elec', '#f59e0b'], ['act', '#4338ca'], ['other', '#64748b'], ['custom', '#be185d']];

  function renderDash() {
    const showFood = !window.screenAllowed || window.screenAllowed('food');
    const names = partNames();                      // monthTotals already leaves out what has no name here
    const key = monthSelect.value, t = monthTotals(key), prev = monthTotals(prevMonthKey(key));
    const frag = document.createDocumentFragment();

    const head = el('div', 'dash-head');
    head.append(el('h3', null, monthLabel(key, { month: 'long', year: 'numeric' }) + ' at a glance'));
    const today = todayState();
    if (showFood) {
      const tb = el('button', 'dash-today' + (today.done ? ' done' : ''), today.text + (today.done ? '' : ' · Tick now'));
      tb.type = 'button'; tb.setAttribute('data-focus', 'today'); tb.onclick = () => window.showScreen && window.showScreen('food');
      head.append(tb);
    }
    frag.append(head);

    // KPI tiles
    const kpis = el('div', 'dash-kpis');
    const kpi = (label, value, sub, cls) => { const k = el('div', 'dash-kpi' + (cls ? ' ' + cls : '')); k.append(el('div', 'dash-kpi-label', label), el('div', 'dash-kpi-value', value)); if (sub) k.append(el('div', 'dash-kpi-sub', sub)); return k; };
    const totalKpi = kpi('Total this month', fmt(t.total), null, 'main');
    // Same rule as the Combined Monthly Total card.
    if (!prev.hasVariable) totalKpi.append(el('div', 'dash-kpi-sub', 'No earlier month to compare'));
    else if (!t.hasVariable) totalKpi.append(el('div', 'dash-kpi-sub', 'No entries yet this month'));
    else {
      const diff = t.total - prev.total, pct = prev.total ? Math.abs(diff) / prev.total * 100 : 0;
      totalKpi.append(el('div', 'dash-delta ' + (diff > 0 ? 'up' : diff < 0 ? 'down' : ''), diff === 0 ? 'Same as last month' : (diff > 0 ? '↑ ' : '↓ ') + fmt(Math.abs(diff)) + ' (' + pct.toFixed(1) + '%) vs last month'));
    }
    kpis.append(
      totalKpi,
      ...(showFood ? [kpi('Food', fmt(t.food), mealsIn(key) + (mealsIn(key) === 1 ? ' meal' : ' meals') + ' ticked'), kpi('This week (food)', fmt(weekFoodPaise()), 'Mon to Fri')] : []),
      kpi('Fixed bills', fmt(t.rent + t.act), [names.rent, names.act].filter(Boolean).join(', ') || null),
      kpi(names.elec ? 'Electricity + other' : 'Other expenses', fmt((t.elec || 0) + t.other), !names.elec ? null : t.elec == null ? 'Electricity not entered' : 'Entered'),
      ...(names.custom ? [kpi(names.custom, fmt(t.custom), null)] : [])
    );
    frag.append(kpis);

    // Where the money goes: one stacked bar plus a text legend
    const split = el('div', 'dash-card');
    split.append(el('h4', null, 'Where it goes'));
    const bar = el('div', 'dash-stack'); bar.setAttribute('role', 'img');
    const vals = PARTS.filter(([k]) => names[k]).map(([k, color]) => ({ label: names[k], color, v: k === 'elec' ? (t.elec || 0) : t[k] }));
    bar.setAttribute('aria-label', vals.filter(x => x.v > 0).map(x => x.label + ' ' + fmt(x.v)).join(', '));
    vals.forEach(x => { if (x.v > 0 && t.total > 0) { const s = el('span'); s.style.width = (x.v / t.total * 100).toFixed(2) + '%'; s.style.background = x.color; bar.append(s); } });
    const legend = el('ul', 'dash-legend');
    vals.forEach(x => { const li = el('li'); const dot = el('i'); dot.style.background = x.color; li.append(dot, el('span', null, x.label), el('strong', null, x.v > 0 ? fmt(x.v) : '—')); legend.append(li); });
    split.append(bar, legend); frag.append(split);

    // Last six months
    const trend = el('div', 'dash-card');
    trend.append(el('h4', null, 'Last 6 months'));
    const keys = []; let k = key; for (let i = 0; i < 6; i++) { keys.unshift(k); k = prevMonthKey(k); }
    const rows = keys.map(m => ({ m, t: monthTotals(m) })), max = Math.max(...rows.map(r => r.t.total), 1);
    const chart = el('div', 'dash-trend');
    rows.forEach(({ m, t: mt }) => {
      const col = el('button', 'dash-col' + (m === key ? ' current' : '') + (mt.hasVariable ? '' : ' fixed')); col.type = 'button';
      col.setAttribute('aria-label', monthLabel(m, { month: 'long', year: 'numeric' }) + ': ' + fmt(mt.total) + (mt.hasVariable ? '' : ' (fixed charges only)'));
      col.setAttribute('data-focus', m);
      const fill = el('span', 'dash-fill'); fill.style.height = Math.max(6, mt.total / max * 100).toFixed(1) + '%';
      const wrap = el('span', 'dash-fillwrap'); wrap.append(fill);
      col.append(el('span', 'dash-amt', short(mt.total)), wrap, el('span', 'dash-mon', monthLabel(m, { month: 'short' })));
      col.onclick = () => { if (Array.from(monthSelect.options).some(o => o.value === m)) { monthSelect.value = m; window.render(); } };
      chart.append(col);
    });
    const fixed = [names.rent, names.act].filter(Boolean).join(', ');
    trend.append(chart, el('p', 'dash-note', 'Faded bars have ' + (fixed ? 'only fixed charges (' + fixed + ') and ' : '') + 'no food, electricity or other entries.'));
    frag.append(trend);

    const restoreFocus = holdFocus(host);
    host.replaceChildren(frag);
    restoreFocus();
  }

  // Re-draw whenever the tracker re-renders, the month changes, or the user returns to Home.
  const trackerRender = window.render;
  window.render = function () { trackerRender(); renderDash(); };
  monthSelect.onchange = window.render;
  window.addEventListener('screenchange', e => { if (e.detail && e.detail.id === 'home') renderDash(); });
  window.addEventListener('access-change', renderDash);
  window.addEventListener('prices-change', renderDash);
  renderDash();
})();
