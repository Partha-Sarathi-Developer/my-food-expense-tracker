// Household (roommates) UI. Food is shown separately from Home Bills (rent, water, electricity, ACT Fibre).
// All money is integer paise; all splitting goes through split.js. Remote changes are pushed in by the store.
import { createStore } from './store.js';
import { startMealSync } from './meals-sync.js';
import { flags, ENV } from './flags.js';
import { MODULES, MODULE_LABELS, PRESETS, levelOf, visibleScreens, moduleOfBill, normalizeModules } from './permissions.js';
import { installMonitor } from './monitor.js';
import { MENUS, FIELDS, menuOn, menuOfModule, amountFor, labelFor, parseRupees } from './appsettings.js';
import { CATEGORIES, DEFAULTS, CURRENCIES, LOCALES, setFormat, currencySymbol, toPaise, fmt, splitPaise, electricityTotalPaise, actMonthlyPaise, billAmountPaise, ledger, mergeLedgers, suggestSettlements, prevMonthKey } from './split.js';

const root = document.getElementById('household');
const monthSelect = document.getElementById('month');
if (!root || !monthSelect) throw new Error('household: host elements missing');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const curMonth = () => monthSelect.value || (new Date().toISOString().slice(0, 7));
const todayKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const custom = key => (snap ? labelFor(snap.app, key) : null);
const LABELS = { get rent() { return custom('rent') || 'Room Rent'; }, get water() { return custom('water') || 'Water Bill'; }, electricity: 'Electricity Bill', get act() { if (custom('actQuarter')) return custom('actQuarter'); const p = snap && snap.household && snap.household.settings && snap.household.settings.internetProvider; return (p || 'ACT Fibre') + ' (internet)'; } };

let store, user = null, hid = null, snap = null, status = '', screen = '', tab = 'food', unsub = null, subMonth = null;
let editing = null;            // { id, version } while a food entry is loaded into the form
let lastOwnWrite = 0;          // time of this device's last write, to avoid toasts about our own edits
let lastActive = [];           // active member ids at the previous snapshot
let busy = false;
let notice = '';
const dirty = {};              // bill card -> user has unsaved edits
const PENDING_KEY = 'household_pending_join';

// ---------- helpers ----------
const activeMembers = () => (snap ? snap.members.filter(m => m.status === 'active') : []).sort((a, b) => (a.displayName || '').localeCompare(b.displayName || '') || (a.uid < b.uid ? -1 : 1));
const nameOf = uid => { const m = snap && snap.members.find(x => x.uid === uid); return m ? m.displayName + (m.status === 'active' ? '' : ' (left)') : 'Former roommate'; };
let myHouseholds = [];
const isLocked = m => !!(snap && snap.locks && snap.locks[m]);
const iAmOwner = () => !!(snap && user && snap.household.ownerUid === user.uid);
// Access control (owner-based). What the owner allows this person: 'off' (hidden), 'view' or 'edit'. The rules enforce it; the screen only follows.
const meMember = () => (snap && user ? snap.members.find(m => m.uid === user.uid) || null : null);
const lvl = m => (snap && !menuOn(snap.app, menuOfModule(m)) ? 'off' : levelOf(meMember(), m, iAmOwner()));
// Owner settings are handed to the personal screens (classic scripts) through window.appConfig.
let configSig = '';
function publishConfig() {
  const app = snap && user ? snap.app : null;
  const sig = app ? JSON.stringify([app.menus, app.labels, app.rates]) : '';
  if (sig === configSig) return; configSig = sig;
  window.appConfig = app ? { amount: (m, k) => amountFor(app, m, k), label: k => labelFor(app, k), menuOn: id => menuOn(app, id) } : null;
  window.dispatchEvent(new CustomEvent('appconfig-change'));
}
const billLvl = cat => lvl(moduleOfBill(cat));
const visibleBills = () => CATEGORIES.filter(c => billLvl(c) !== 'off');
function applyScreens() {
  publishConfig(); paintAppSettings();
  if (!window.setAllowedScreens) return;
  if (window.setMenuSubtitle) window.setMenuSubtitle(snap && user ? snap.household.name + ' · ' + (iAmOwner() ? 'Owner' : 'Member') : '');
  window.setAllowedScreens(snap && user ? visibleScreens(meMember(), iAmOwner(), snap.app) : null);
}
function globalNotice(msg) {
  let n = document.getElementById('accessNotice');
  if (!n) { n = document.createElement('div'); n.id = 'accessNotice'; n.className = 'access-notice'; n.setAttribute('role', 'status'); n.setAttribute('aria-live', 'polite'); document.body.appendChild(n); }
  n.textContent = msg; n.hidden = false; clearTimeout(n._t); n._t = setTimeout(() => { n.hidden = true; }, 6000);
}
window.addEventListener('screen-denied', () => globalNotice('That section is not available to you. Ask the household owner for access.'));
const initials = n => (n || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const timeAgo = t => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; return new Date(t).toLocaleDateString('en-IN'); };
const $ = (sel, el = root) => el.querySelector(sel);
const $$ = (sel, el = root) => Array.from(el.querySelectorAll(sel));

let toastTimer = null;
function toast(msg) {
  const t = $('#hhToast'); if (!t) return;
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}
function errText(e) { return (e && e.message) ? e.message : 'Something went wrong. Please try again.'; }

// ---------- screens ----------
function shell(inner) {
  return `<div class="hh-top"><h3 id="hhHeading">Household &middot; Roommates</h3><span class="hh-chip ${statusClass()}" id="hhStatus" aria-live="polite">${esc(statusText())}</span></div>
  <p class="hh-sub">${esc(store ? store.label : 'Loading...')}</p>${inner}
  <div class="hh-privacy">Only signed-in, active members of your household can see this data. Roommates see each other&rsquo;s display names only, never email addresses.</div>
  <div class="hh-toast" id="hhToast" role="status" aria-live="polite" hidden></div>`;
}
function statusClass() { return status === 'live' ? 'live' : status === 'pending' ? 'pending' : status === 'offline' ? 'offline' : status === 'demo' ? 'demo' : ''; }
function statusText() { return { live: 'Live', pending: 'Syncing...', offline: 'Offline (changes saved, will sync)', demo: 'Demo mode' }[status] || (store && store.mode === 'demo' ? 'Demo mode' : 'Connecting...'); }
function paintStatus() { const c = $('#hhStatus'); if (c) { c.className = 'hh-chip ' + statusClass(); c.textContent = statusText(); } }

function setScreen(name) {
  screen = name; busy = false;
  if (name === 'loading') root.innerHTML = shell('<p>Loading...</p>');
  else if (name === 'signin') root.innerHTML = shell(signinHtml());
  else if (name === 'setup') root.innerHTML = shell(setupHtml());
  else if (name === 'join') root.innerHTML = shell(joinHtml());
  else if (name === 'household') { root.innerHTML = shell(householdHtml()); wireHousehold(); update(); }
  if (name !== 'household') wireSimple();
  const h = $('#hhHeading'); if (h && name !== 'loading') h.removeAttribute('tabindex');
}

function signinHtml() {
  if (store.mode === 'demo') return `<div class="hh-card"><h4>Who are you?</h4>
    <div class="hh-field"><label for="hhName">Your name</label><input id="hhName" maxlength="60" autocomplete="nickname"></div>
    <div class="hh-err" id="hhErr" role="alert"></div><button class="hh-btn" id="hhSignIn" type="button">Continue</button>
    <p class="hh-note">Demo mode: each browser tab is a separate person. Open this page in a second tab and join with an invite to see live updates.</p></div>`;
  return `<div class="hh-card"><h4>Sign in to share expenses with roommates</h4>
    <div class="hh-err" id="hhErr" role="alert"></div><button class="hh-btn" id="hhSignIn" type="button">Sign in with Google</button>
    ${store.emailLinkSupported && flags.emailLink ? `<p class="hh-note" style="margin:14px 0 6px">No Google account? Get a one-time sign-in link by email.</p>
    <div class="hh-field"><label for="hhEmail">Email address</label><input id="hhEmail" type="email" autocomplete="email" inputmode="email"></div>
    <div class="hh-err" id="hhEmailErr" role="alert"></div><button class="hh-btn ghost" id="hhEmailSend" type="button">Email me a sign-in link</button>` : ''}</div>`;
}
function setupHtml() {
  return `<div class="hh-grid"><div class="hh-card"><h4>Create a household</h4>
    <div class="hh-field"><label for="hhHName">Household name</label><input id="hhHName" maxlength="60" placeholder="e.g. Flat 4B"></div>
    <div class="hh-field"><label for="hhMyName">Your display name</label><input id="hhMyName" maxlength="60" value="${esc(user ? user.displayName : '')}"></div>
    <div class="hh-err" id="hhErr" role="alert"></div><button class="hh-btn" id="hhCreate" type="button">Create household</button></div>
    <div class="hh-card"><h4>Join with an invite</h4>
    <div class="hh-field"><label for="hhCode">Invite link or code</label><input id="hhCode" placeholder="Paste the link your roommate sent" autocomplete="off"></div>
    <div class="hh-field"><label for="hhMyName2">Your display name</label><input id="hhMyName2" maxlength="60" value="${esc(user ? user.displayName : '')}"></div>
    <div class="hh-err" id="hhErr2" role="alert"></div><button class="hh-btn" id="hhJoin" type="button">Join household</button></div></div>
    <p>${hid ? `<button class="hh-btn ghost small" id="hhBack" type="button">Back to my household</button> ` : ''}<button class="hh-btn ghost small" id="hhSignOut" type="button">Sign out</button></p>`;
}
function joinHtml() {
  return `<div class="hh-card"><h4>You have been invited to join a household</h4>
    <div class="hh-field"><label for="hhMyName2">Your display name</label><input id="hhMyName2" maxlength="60" value="${esc(user ? user.displayName : '')}"></div>
    <div class="hh-err" id="hhErr2" role="alert"></div>
    <button class="hh-btn" id="hhAcceptJoin" type="button">Join household</button>
    <button class="hh-btn ghost" id="hhDeclineJoin" type="button">Not now</button></div>`;
}

function householdHtml() {
  return `<div class="hh-grid"><div class="hh-card"><div class="hh-panel-title"><h4 id="hhName2" style="margin:0"></h4><span class="hh-badge" id="hhRole"></span><button class="hh-btn ghost small" id="hhSignOut" type="button">Sign out</button></div>
      <ul class="hh-members" id="hhMembers" aria-label="Roommates"></ul>
      <div id="hhInviteArea"></div><div class="hh-err" id="hhMemberErr" role="alert"></div>
      <details id="hhSettings" hidden><summary>Household settings (owner)</summary>
        <div class="hh-field"><label for="hhsName">Household name</label><input id="hhsName" maxlength="60"></div>
        <div class="hh-field"><label for="hhsProvider">Internet provider name</label><input id="hhsProvider" maxlength="40"></div>
        <div class="hh-field"><label for="hhsRate">Electricity rate per unit (<span class="cur">&#8377;</span>)</label><input id="hhsRate" inputmode="decimal" autocomplete="off"></div>
        <div class="hh-field"><label for="hhsCycle">Internet billing cycle (months)</label><input id="hhsCycle" type="number" min="1" max="12" step="1"></div>
        <div class="hh-field"><label for="hhsCurrency">Currency</label><select id="hhsCurrency">${opts(CURRENCIES)}</select></div>
        <div class="hh-field"><label for="hhsLocale">Number format</label><select id="hhsLocale">${opts(LOCALES)}</select></div>
        <div class="hh-field"><label for="hhsSplit">New entries are split between</label><select id="hhsSplit"><option value="everyone">Everyone</option><option value="payer">Only the payer (tick people yourself)</option></select></div>
        <div class="hh-err" id="hhsErr" role="alert"></div><button class="hh-btn small" id="hhsSave" type="button">Save settings</button></details>
      <details id="hhAccess" hidden><summary>Who can see what (owner)</summary>
        <p class="hh-note">Choose, for each roommate, what they can see or change. Changes reach their phone within a second. Hidden means the section disappears for them and the server refuses their requests. Your own food is hidden from roommates unless you allow it.</p>
        <div id="hhAccessBody"></div><div class="hh-err" id="hhAccessErr" role="alert"></div></details>
      <details id="hhRoles"><summary>What can each role do?</summary>
        <ul class="hh-roles">
          <li><strong>Owner</strong>: invites and removes roommates, hands the household to someone else, locks and unlocks months, changes household settings, and can edit or delete anyone's entries.</li>
          <li><strong>Member</strong>: adds food and bills, edits or deletes their own food entries, sees everyone's shares and the settle-up, and can leave at any time.</li>
          <li>The owner decides, for each roommate, which of Food, Rent, Water, Electricity and Internet they can see or change. By default a new roommate sees the home bills but not the owner's food.</li>
          <li>Nobody outside the household sees anything.</li>
        </ul></details>
      <details id="hhFeedback"><summary>Send feedback</summary>
        <p class="hh-note">Tell us how roles and splits work for your household. Please don't include names, amounts or contact details. One note per topic per month; sending again replaces it.</p>
        <div class="hh-field"><label for="hhfTopic">About</label><select id="hhfTopic"><option value="roles">Roles (owner and member)</option><option value="splits">Splits and weights</option><option value="other">Something else</option></select></div>
        <div class="hh-field"><label for="hhfRating">How clear and useful is it? (1 = confusing, 5 = clear)</label><select id="hhfRating"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></div>
        <div class="hh-field"><label for="hhfComment">Comment (optional, up to 500 characters)</label><textarea id="hhfComment" maxlength="500" rows="3"></textarea></div>
        <div class="hh-err" id="hhfErr" role="alert"></div><button class="hh-btn small" id="hhfSend" type="button">Send feedback</button></details>
      <div class="hh-account"><button class="hh-btn ghost small" id="hhExport" type="button">Download my data</button>
        <button class="hh-btn ghost small" id="hhLeave" type="button">Leave household</button>
        <button class="hh-btn danger small" id="hhDeleteAcct" type="button">Delete my account</button>
        <div class="hh-err" id="hhAcctErr" role="alert"></div></div></div></div>
    <div id="hhSwitchArea"></div><div id="hhOnboard"></div><div id="hhLockBar" role="status"></div>
    <div class="hh-tabs" role="tablist" aria-label="Expense type">
      <button class="hh-tab" role="tab" data-t="food" id="tab-food" aria-controls="panel-food" type="button">&#127869; Food</button>
      <button class="hh-tab" role="tab" data-t="bills" id="tab-bills" aria-controls="panel-bills" type="button">&#127968; Home Bills</button>
      <button class="hh-tab" role="tab" data-t="settle" id="tab-settle" aria-controls="panel-settle" type="button">&#9878; Settle up</button></div>
    <div class="hh-panel" data-t="food" id="panel-food" role="tabpanel" aria-labelledby="tab-food">${foodPanelHtml()}</div>
    <div class="hh-panel" data-t="bills" id="panel-bills" role="tabpanel" aria-labelledby="tab-bills" hidden>${billsPanelHtml()}</div>
    <div class="hh-panel" data-t="settle" id="panel-settle" role="tabpanel" aria-labelledby="tab-settle" hidden></div>`;
}

function foodPanelHtml() {
  return `<div class="hh-panel-title"><h4>Food expenses (shared)</h4><span class="hh-bigtotal" id="foodTotal"></span></div>
    <form id="foodForm" class="hh-card" novalidate>
      <div class="hh-field"><label for="fDate">Date</label><input id="fDate" type="date"></div>
      <div class="hh-field"><label for="fAmount">Amount (<span class="cur">&#8377;</span>)</label><input id="fAmount" type="text" inputmode="decimal" autocomplete="off"></div>
      <div class="hh-field"><label for="fNote">What was it? (optional)</label><input id="fNote" maxlength="120" autocomplete="off"></div>
      <div class="hh-field"><label for="fPaidBy">Paid by</label><select id="fPaidBy"></select></div>
      <fieldset class="hh-people" id="fPeople"><legend>Split between</legend></fieldset>
      <div class="hh-err" id="fErr" role="alert"></div>
      <button class="hh-btn" id="fSave" type="submit">Add food expense</button>
      <button class="hh-btn ghost" id="fCancel" type="button" hidden>Cancel edit</button></form>
    <ul class="hh-list" id="foodList" aria-label="Food expenses this month"></ul>
    <div id="foodSummary"></div>`;
}

function billCardHtml(cat) {
  const fields = {
    rent: `<div class="hh-field"><label for="b-${cat}-total">Total rent (<span class="cur">&#8377;</span>)</label><input id="b-${cat}-total" data-f="total" inputmode="decimal" autocomplete="off"></div>`,
    water: `<div class="hh-field"><label for="b-${cat}-total">Water bill (<span class="cur">&#8377;</span>)</label><input id="b-${cat}-total" data-f="total" inputmode="decimal" autocomplete="off"></div>`,
    electricity: `<div class="hh-field"><label for="b-${cat}-prev">Previous meter reading</label><input id="b-${cat}-prev" data-f="prev" type="number" inputmode="decimal" min="0" step="any"></div>
      <div class="hh-field"><label for="b-${cat}-curr">Current meter reading</label><input id="b-${cat}-curr" data-f="curr" type="number" inputmode="decimal" min="0" step="any"></div>
      <div class="hh-field"><label for="b-${cat}-rate">Rate per unit (<span class="cur">&#8377;</span>)</label><input id="b-${cat}-rate" data-f="rate" inputmode="decimal" autocomplete="off"></div>`,
    act: `<div class="hh-field"><label for="b-${cat}-quarter">Plan amount for the billing cycle (<span class="cur">&#8377;</span>)</label><input id="b-${cat}-quarter" data-f="quarter" inputmode="decimal" autocomplete="off"></div>
      <div class="hh-field"><label for="b-${cat}-cycle">Cycle length (months)</label><input id="b-${cat}-cycle" data-f="cycle" type="number" min="1" max="12" step="1"></div>`,
  }[cat];
  return `<article class="hh-card hh-bill" data-cat="${cat}" aria-labelledby="bh-${cat}"><h4 id="bh-${cat}">${LABELS[cat]}</h4>${fields}
    <div class="hh-field"><label for="b-${cat}-paid">Paid by</label><select id="b-${cat}-paid" data-f="paid"></select></div>
    <fieldset class="hh-people" data-f="people"><legend>Split between</legend></fieldset>
    <div class="hh-bill-total"><span>${cat === 'act' ? 'Monthly share' : 'Total to split'}</span><span data-f="amount"></span></div>
    <div data-f="compare"></div>
    <ul class="hh-shares" data-f="shares" aria-label="Each person's share"></ul>
    <div class="hh-banner" data-f="banner" role="status" hidden></div>
    <div class="hh-err" data-f="err" role="alert"></div>
    <button class="hh-btn" data-f="save" type="button">Save ${esc(LABELS[cat].split(' (')[0])}</button>
    <div class="hh-meta" data-f="meta"></div></article>`;
}
function billsPanelHtml() {
  return `<div class="hh-panel-title"><h4>Home bills (rent, water, electricity, internet)</h4><span class="hh-bigtotal" id="billsTotal"></span></div>
    <div class="hh-grid">${CATEGORIES.map(billCardHtml).join('')}</div>`;
}

// ---------- people controls ----------
function peopleOptions(selectedPaid) {
  const ids = new Set(activeMembers().map(m => m.uid)); if (selectedPaid) ids.add(selectedPaid);
  return Array.from(ids).map(id => `<option value="${esc(id)}">${esc(nameOf(id))}</option>`).join('');
}
function fillPeople(container, selectEl, selectedIds, paidBy, weights) {
  const act = activeMembers().map(m => m.uid);
  const all = Array.from(new Set([...act, ...(selectedIds || [])]));
  const sel = new Set(selectedIds || (splitRule() === 'payer' && (paidBy || user) ? [paidBy || user.uid] : act));
  container.innerHTML = '<legend>Split between <span class="hh-note">(number = share weight; 1 is an equal share)</span></legend>' + all.map(id => {
    const w = weights && Number.isInteger(weights[id]) && weights[id] >= 1 ? weights[id] : 1;
    return `<span class="hh-prow"><label><input type="checkbox" value="${esc(id)}" ${sel.has(id) ? 'checked' : ''}>${esc(nameOf(id))}</label><input class="hh-w" type="number" min="1" max="20" step="1" value="${w}" data-w="${esc(id)}" inputmode="numeric" aria-label="Share weight for ${esc(nameOf(id))}"></span>`;
  }).join('');
  selectEl.innerHTML = peopleOptions(paidBy);
  selectEl.value = paidBy && all.includes(paidBy) ? paidBy : (user ? user.uid : act[0]);
}
const checkedIds = c => $$('input[type=checkbox]:checked', c).map(i => i.value);
// Unequal split: { personId: whole number 1..20 } for ticked people, or undefined when everyone counts equally.
function weightsOf(c) {
  const w = {}; let uneven = false;
  $$('input[type=checkbox]:checked', c).forEach(cb => {
    const n = $('input[data-w]', cb.closest('.hh-prow')); const v = n ? Math.round(Number(n.value)) : 1;
    w[cb.value] = v >= 1 && v <= 20 ? v : 1; if (w[cb.value] !== 1) uneven = true;
  });
  return uneven ? w : undefined;
}
const peopleSig = () => activeMembers().map(m => m.uid + ':' + m.displayName).join('|');

// ---------- wiring ----------
function wireSimple() {
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('#hhSignIn', async () => {
    try { await store.signIn(store.mode === 'demo' ? $('#hhName').value : undefined); }
    catch (e) { $('#hhErr').textContent = errText(e); }
  });
  on('#hhEmailSend', async () => {
    const err = $('#hhEmailErr'); err.textContent = '';
    try { await store.sendEmailLink($('#hhEmail').value); err.textContent = 'Check your inbox for the sign-in link, then open it in this browser.'; }
    catch (e) { err.textContent = errText(e); }
  });
  const nm = $('#hhName'); if (nm) nm.onkeydown = e => { if (e.key === 'Enter') $('#hhSignIn').click(); };
  on('#hhSignOut', () => store.signOut());
  on('#hhBack', () => startSubscription());
  on('#hhCreate', async () => {
    const err = $('#hhErr'); err.textContent = '';
    try { hid = await store.createHousehold($('#hhHName').value, $('#hhMyName').value); startSubscription(); }
    catch (e) { err.textContent = errText(e); }
  });
  on('#hhJoin', async () => {
    const err = $('#hhErr2'); err.textContent = '';
    const parsed = parseInvite($('#hhCode').value);
    if (!parsed) { err.textContent = 'That does not look like an invite link. Paste the whole link you were sent.'; return; }
    await doJoin(parsed, $('#hhMyName2').value, err);
  });
  on('#hhAcceptJoin', async () => {
    const err = $('#hhErr2'); err.textContent = '';
    await doJoin(JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'), $('#hhMyName2').value, err);
  });
  on('#hhDeclineJoin', () => { sessionStorage.removeItem(PENDING_KEY); afterAuth(); });
}
async function doJoin(inv, displayName, errEl) {
  if (!inv) { errEl.textContent = 'Invite not found.'; return; }
  try { await store.joinHousehold(inv.hid, inv.code, displayName); sessionStorage.removeItem(PENDING_KEY); hid = inv.hid; startSubscription(); }
  catch (e) { errEl.textContent = errText(e); }
}
function parseInvite(text) {
  const s = String(text || '').trim();
  const m = s.match(/[?&]join=([A-Za-z0-9_-]+)\.([A-Za-z0-9]+)/) || s.match(/^([A-Za-z0-9_-]+)\.([A-Za-z0-9]+)$/);
  return m ? { hid: m[1], code: m[2] } : null;
}

function wireHousehold() {
  $('#hhSignOut').onclick = () => { if (unsub) unsub(); unsub = null; hid = null; snap = null; store.signOut(); };
  $$('.hh-tab').forEach(b => { b.onclick = () => { tab = b.dataset.t; paintTabs(); update(); }; });
  $('#hhsSave').onclick = async () => {
    const err = $('#hhsErr'); err.textContent = '';
    try {
      await store.updateSettings(hid, { name: $('#hhsName').value, internetProvider: $('#hhsProvider').value, electricityRatePaise: toPaise($('#hhsRate').value), actCycleMonths: Number($('#hhsCycle').value), currency: $('#hhsCurrency').value, locale: $('#hhsLocale').value, defaultSplit: $('#hhsSplit').value });
      toast('Settings saved');
    } catch (e) { err.textContent = errText(e); }
  };
  $('#hhfSend').onclick = async () => {
    const err = $('#hhfErr'); err.textContent = '';
    try { await store.sendFeedback(hid, { topic: $('#hhfTopic').value, rating: Number($('#hhfRating').value), comment: $('#hhfComment').value }); $('#hhfComment').value = ''; toast('Thanks, feedback sent'); }
    catch (e) { err.textContent = errText(e); }
  };
  $('#hhExport').onclick = async () => {
    const err = $('#hhAcctErr'); err.textContent = '';
    try {
      const data = await store.exportMyData();
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = 'my-tenanttrack-data.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('Data downloaded');
    } catch (e) { err.textContent = errText(e); }
  };
  $('#hhLeave').onclick = async () => {
    const err = $('#hhAcctErr'); err.textContent = '';
    if (!confirm('Leave this household? You lose access immediately. Expenses you added stay, under your name.')) return;
    try { await store.leaveHousehold(hid); } catch (e) { err.textContent = errText(e); }
  };
  $('#hhDeleteAcct').onclick = async () => {
    const err = $('#hhAcctErr'); err.textContent = '';
    if (!confirm('Delete your account? This removes your sign-in, your personal meal ticks and your membership. Shared expenses you added stay for your roommates, under your name. This cannot be undone.')) return;
    try { await store.deleteMyAccount(); toast('Account deleted'); } catch (e) { err.textContent = errText(e); }
  };
  $('#foodForm').onsubmit = ev => { ev.preventDefault(); saveFood(); };
  $('#fCancel').onclick = () => { editing = null; resetFoodForm(); };
  $$('.hh-bill').forEach(card => {
    const cat = card.dataset.cat;
    card.addEventListener('input', () => { dirty[cat] = true; previewCard(cat); });
    card.addEventListener('change', () => { dirty[cat] = true; previewCard(cat); });
    $('[data-f=save]', card).onclick = () => saveBill(cat);
  });
}
function paintTabs() {
  const vis = { food: lvl('food') !== 'off', bills: visibleBills().length > 0, settle: true };
  if (!vis[tab]) tab = vis.food ? 'food' : vis.bills ? 'bills' : 'settle';
  $$('.hh-tab').forEach(b => { b.hidden = !vis[b.dataset.t]; b.setAttribute('aria-selected', String(b.dataset.t === tab)); });
  $$('.hh-panel').forEach(p => { p.hidden = p.dataset.t !== tab; });
}

// ---------- update on every snapshot ----------
let lastSig = '';
function update() {
  if (screen !== 'household' || !snap) return;
  $('#hhName2').textContent = snap.household.name;
  applyFormat();
  paintMembers();
  paintRole(); paintSwitch(); paintOnboarding();
  paintTabs();
  const sig = peopleSig();
  if (sig !== lastSig) { lastSig = sig; resetFoodPeople(); CATEGORIES.forEach(refreshCardPeople); lastActive = activeMembers().map(m => m.uid); }
  paintFood();
  CATEGORIES.forEach(syncBillCard);
  paintBillsTotal();
  paintLock(); paintSettings(); paintLabels(); paintAccessPanel(); applyScreens();
  if (tab === 'settle') paintSettle();
}

// Currency symbol and number format follow the household's settings (the money itself is always stored as paise).
function applyFormat() {
  const s = (snap && snap.household && snap.household.settings) || {};
  setFormat({ currency: s.currency, locale: s.locale });
  $$('.cur').forEach(e => { e.textContent = currencySymbol(); });
}
const splitRule = () => (snap && snap.household && snap.household.settings && snap.household.settings.defaultSplit) || 'everyone';
function opts(list) { return list.map(v => '<option>' + v + '</option>').join(''); }
function paintRole() { const b = $('#hhRole'); if (b) b.textContent = iAmOwner() ? 'Owner' : 'Member'; }
function paintSwitch() {
  const a = $('#hhSwitchArea'); if (!a) return;
  const opts = myHouseholds.map(h => `<option value="${esc(h.id)}" ${h.id === hid ? 'selected' : ''}>${esc(h.name)}</option>`).join('');
  a.innerHTML = `<div class="hh-switch">${myHouseholds.length > 1 ? `<label for="hhSwitch">Household</label><select id="hhSwitch">${opts}</select>` : ''}<button class="hh-btn ghost small" id="hhNewHH" type="button">Add another household</button></div>`;
  const sel = $('#hhSwitch');
  if (sel) sel.onchange = async () => { try { await store.setActiveHousehold(sel.value); afterAuth(); } catch (e) { $('#hhMemberErr').textContent = errText(e); } };
  $('#hhNewHH').onclick = () => setScreen('setup');
}
function paintOnboarding() {
  const el = $('#hhOnboard'); if (!el) return;
  const others = activeMembers().filter(m => !user || m.uid !== user.uid).length;
  const anyBill = Object.keys(snap.bills || {}).length > 0;
  if (!iAmOwner() || (others > 0 && anyBill)) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="hh-card hh-onboard"><h4>Get your household going</h4><ol class="hh-steps">
    <li class="done">Household created</li>
    <li class="${others ? 'done' : ''}">Invite your roommates with <strong>Add roommate</strong> above</li>
    <li class="${anyBill ? 'done' : ''}">Save your first bills in <strong>Home Bills</strong></li></ol></div>`;
}
function paintLock() {
  const bar = $('#hhLockBar'); if (!bar) return;
  const m = curMonth(); const locked = isLocked(m);
  bar.innerHTML = locked
    ? `<div class="hh-banner">&#128274; ${esc(m)} is locked: no new or changed expenses.${iAmOwner() ? ' <button class="hh-btn ghost small" id="hhLockBtn" type="button">Unlock month</button>' : ''}</div>`
    : (iAmOwner() ? `<button class="hh-btn ghost small" id="hhLockBtn" type="button">Lock ${esc(m)}</button>` : '');
  const t = $('#hhLockBtn');
  if (t) t.onclick = async () => {
    if (!locked && !confirm('Lock ' + m + '? Nobody can add or change food or bills for that month until you unlock it.')) return;
    try { await store.setMonthLocked(hid, m, !locked); } catch (e) { $('#hhMemberErr').textContent = errText(e); }
  };
  // A locked month or a view-only setting switches editing off. Hidden bills are removed from view altogether.
  const foodEdit = lvl('food') === 'edit';
  $$('#foodForm input, #foodForm select, #foodForm button, #panel-food li button').forEach(x => { x.disabled = locked || !foodEdit; });
  $('#foodForm').hidden = !foodEdit;
  $$('.hh-bill').forEach(card => {
    const l = billLvl(card.dataset.cat); card.hidden = l === 'off';
    $$('input, select, [data-f=save]', card).forEach(x => { x.disabled = locked || l !== 'edit'; });
    let note = $('[data-f=viewnote]', card);
    if (!note) { note = document.createElement('div'); note.className = 'hh-note'; note.setAttribute('data-f', 'viewnote'); card.insertBefore(note, card.children[1]); }
    note.textContent = l === 'view' ? 'View only: the owner has not given you permission to change this.' : ''; note.hidden = l !== 'view';
  });
  const fh = $('#foodViewNote');
  if (!fh && !foodEdit && lvl('food') === 'view') { const n = document.createElement('p'); n.id = 'foodViewNote'; n.className = 'hh-note'; n.textContent = 'View only: the owner has not given you permission to change food entries.'; $('#panel-food').insertBefore(n, $('#panel-food').children[1]); }
  else if (fh && foodEdit) fh.remove();
}
function paintSettings() {
  const box = $('#hhSettings'); if (!box) return;
  box.hidden = !iAmOwner(); if (!iAmOwner() || box.dataset.ready === hid) return;
  box.dataset.ready = hid; const s = snap.household.settings || {};
  $('#hhsName').value = snap.household.name; $('#hhsProvider').value = s.internetProvider || 'ACT Fibre';
  $('#hhsRate').value = rupeesInput(s.electricityRatePaise || DEFAULTS.electricityRatePaise); $('#hhsCycle').value = s.actCycleMonths || DEFAULTS.actCycleMonths;
  $('#hhsCurrency').value = s.currency || 'INR'; $('#hhsLocale').value = s.locale || 'en-IN'; $('#hhsSplit').value = s.defaultSplit || 'everyone';
}
function paintLabels() {
  CATEGORIES.forEach(c => {
    const h = $('#bh-' + c); if (h) h.textContent = LABELS[c];
    const b = $('.hh-bill[data-cat=' + c + '] [data-f=save]'); if (b) b.textContent = 'Save ' + LABELS[c].split(' (')[0];
  });
}

// Owner only: one row of selectors per roommate. Each change is saved at once and reaches that person's devices live.
let accessSig = null;
function paintAccessPanel() {
  const box = $('#hhAccess'); if (!box) return;
  box.hidden = !iAmOwner(); if (!iAmOwner()) return;
  const tenants = activeMembers().filter(m => m.role !== 'owner');
  const sig = tenants.map(m => m.uid + ':' + JSON.stringify(normalizeModules(m.modules)) + ':' + m.displayName).join('|');
  if (sig === accessSig) return; accessSig = sig;
  const body = $('#hhAccessBody');
  if (!tenants.length) { body.innerHTML = '<p class="hh-note">No roommates yet. Use Add roommate above; you choose what they can access before sending the link.</p>'; return; }
  const label = { off: 'Hidden', view: 'View only', edit: 'Can edit' };
  const bulk = `<div class="hh-card" style="margin:8px 0"><label for="hhFoodAll"><strong>Food menu for all roommates</strong></label>
    <select id="hhFoodAll"><option value="off">Hidden (recommended)</option><option value="view">View only</option><option value="edit">Can edit</option></select>
    <button class="hh-btn small" id="hhFoodAllBtn" type="button">Apply to all</button></div>`;
  body.innerHTML = bulk + tenants.map(m => { const cur = normalizeModules(m.modules);
    return `<fieldset class="hh-access" data-uid="${esc(m.uid)}"><legend>${esc(m.displayName)}</legend>${MODULES.map(k =>
      `<label class="hh-acc-row"><span>${MODULE_LABELS[k]}</span><select data-mod="${k}" aria-label="${esc(MODULE_LABELS[k])} access for ${esc(m.displayName)}">${['off', 'view', 'edit'].map(l => `<option value="${l}" ${cur[k] === l ? 'selected' : ''}>${label[l]}</option>`).join('')}</select></label>`).join('')}</fieldset>`; }).join('');
  $('#hhFoodAllBtn').onclick = async () => {
    const lv = $('#hhFoodAll').value; const err = $('#hhAccessErr'); err.textContent = '';
    try { for (const m of tenants) await store.setMemberModules(hid, m.uid, { ...normalizeModules(m.modules), food: lv }); toast('Food menu set to ' + ({ off: 'hidden', view: 'view only', edit: 'can edit' }[lv]) + ' for all roommates'); }
    catch (e) { err.textContent = errText(e); }
  };
  $$('#hhAccessBody fieldset').forEach(fs => $$('select', fs).forEach(sel => { sel.onchange = async () => {
    const next = {}; $$('select', fs).forEach(x => { next[x.dataset.mod] = x.value; });
    try { await store.setMemberModules(hid, fs.dataset.uid, next); $('#hhAccessErr').textContent = ''; toast('Access updated for ' + nameOf(fs.dataset.uid)); }
    catch (e) { $('#hhAccessErr').textContent = errText(e); accessSig = null; update(); }
  }; }));
}

function paintMembers() {
  const ul = $('#hhMembers');
  ul.innerHTML = snap.members.filter(m => m.status === 'active').sort((a, b) => (a.role === 'owner' ? -1 : 1) - (b.role === 'owner' ? -1 : 1) || a.displayName.localeCompare(b.displayName)).map(m =>
    `<li><span class="hh-avatar" aria-hidden="true">${esc(initials(m.displayName))}</span>
      <span class="grow"><strong>${esc(m.displayName)}</strong>${user && m.uid === user.uid ? ' (you)' : ''}<br><span class="hh-role">${esc(m.role)}</span></span>
      ${iAmOwner() && m.uid !== user.uid ? `<button class="hh-btn ghost small" data-owner="${esc(m.uid)}" type="button" aria-label="Make ${esc(m.displayName)} the owner">Make owner</button> <button class="hh-btn danger small" data-remove="${esc(m.uid)}" type="button" aria-label="Remove ${esc(m.displayName)}">Remove</button>` : ''}</li>`).join('');
  $$('[data-owner]').forEach(b => { b.onclick = async () => {
    if (!confirm('Hand this household to this person? You become a regular member and cannot undo it yourself.')) return;
    try { await store.transferOwnership(hid, b.dataset.owner); toast('Ownership handed over'); } catch (e) { $('#hhMemberErr').textContent = errText(e); }
  }; });
  const leaveBtn = $('#hhLeave'); if (leaveBtn) leaveBtn.hidden = iAmOwner();
  $$('[data-remove]').forEach(b => { b.onclick = async () => {
    if (!confirm('Remove this roommate? They lose access immediately. Past expenses keep their name.')) return;
    try { await store.removeMember(hid, b.dataset.remove); } catch (e) { $('#hhMemberErr').textContent = errText(e); }
  }; });
  const area = $('#hhInviteArea');
  if (iAmOwner() && !area.dataset.ready) {
    area.dataset.ready = '1';
    area.innerHTML = `<div class="hh-field" style="margin-top:10px"><label for="hhInvitePreset">New roommate can access</label><select id="hhInvitePreset"><option value="bills-only">Home bills only (your food stays private)</option><option value="view-only">View home bills only</option><option value="everything">Everything, including food</option></select></div>
      <label class="hh-check" style="display:flex;gap:8px;align-items:center;margin:8px 0"><input type="checkbox" id="hhInviteFood"> Show my Food menu to this roommate <span class="hh-note">(off = Food is hidden from them)</span></label>
      <button class="hh-btn small" id="hhAddRoommate" type="button">Add roommate</button><div id="hhInviteOut"></div>`;
    $('#hhInvitePreset').onchange = () => { $('#hhInviteFood').checked = PRESETS[$('#hhInvitePreset').value].food !== 'off'; };
    $('#hhAddRoommate').onclick = async () => {
      try {
        const base = PRESETS[$('#hhInvitePreset').value] || PRESETS['bills-only'];
        const food = $('#hhInviteFood').checked ? (base.food === 'off' ? 'view' : base.food) : 'off';
        const code = await store.createInvite(hid, { ...base, food });
        const link = location.origin + location.pathname + '?join=' + hid + '.' + code;
        $('#hhInviteOut').innerHTML = `<div class="hh-invite"><input id="hhInviteLink" readonly value="${esc(link)}" aria-label="Invite link"><button class="hh-btn small" id="hhCopy" type="button">Copy</button></div><p class="hh-note">Single-use link, valid for 48 hours. Send it only to the person you are inviting.</p>`;
        $('#hhCopy').onclick = async () => { try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch (e) { $('#hhInviteLink').select(); toast('Press Ctrl+C to copy'); } };
      } catch (e) { $('#hhMemberErr').textContent = errText(e); }
    };
  }
}

// ---------- owner Settings screen ----------
let appSetTab = 'menus', appSetSig = null, appSetMonth = '';
const appSetRoot = document.getElementById('appSettings');
function paintAppSettings(force) {
  if (!appSetRoot) return;
  if (!snap || !iAmOwner()) { appSetRoot.innerHTML = ''; appSetSig = null; return; }
  const month = appSetMonth || curMonth();
  const sig = hid + '|' + month + '|' + JSON.stringify(snap.app);
  if (!force && sig === appSetSig) return;
  // Someone is typing: keep their entries. Saving then reports the conflict instead of overwriting.
  if (!force && appSetSig !== null && appSetRoot.querySelector('#asFields[data-dirty]')) return;
  appSetSig = sig;
  const app = snap.app;
  const value = f => { const v = amountFor(app, month, f.key); return ((v === null ? f.def : v) / 100).toString(); };
  appSetRoot.innerHTML = `<div class="hh-tabs" role="tablist" aria-label="Settings section">
      <button class="hh-tab" role="tab" type="button" data-as="menus" aria-selected="${appSetTab === 'menus'}">Menus</button>
      <button class="hh-tab" role="tab" type="button" data-as="fields" aria-selected="${appSetTab === 'fields'}">Fields and amounts</button></div>
    <div class="hh-card" id="asMenus" ${appSetTab === 'menus' ? '' : 'hidden'}><p class="hh-note">Switching a menu off hides it for everyone and blocks new entries. Nothing is deleted. Home, Household and Settings stay on.</p>
      ${MENUS.map(([id, name]) => `<label class="as-row"><span>${esc(name)}</span><input type="checkbox" role="switch" data-menu="${id}" ${menuOn(app, id) ? 'checked' : ''}></label>`).join('')}
      <div class="hh-err" id="asMenuErr" role="alert"></div></div>
    <form class="hh-card" id="asFields" novalidate ${appSetTab === 'fields' ? '' : 'hidden'}>
      <div class="hh-field"><label for="asMonth">Amounts apply from</label><input type="month" id="asMonth" value="${esc(month)}"></div>
      ${FIELDS.map(f => `<fieldset class="as-field" data-key="${f.key}"><legend>${esc(f.label)} <span class="hh-note">(${esc(f.unit)})</span></legend>
        <label>Name<input data-part="name" maxlength="40" value="${esc(labelFor(app, f.key) || f.label)}"></label>
        <label>Amount<input data-part="amount" inputmode="decimal" autocomplete="off" value="${value(f)}"></label>
        <button class="hh-btn ghost small" type="button" data-reset="${f.key}" aria-label="Reset ${esc(f.label)}">Reset</button></fieldset>`).join('')}
      <div class="hh-err" id="asErr" role="alert"></div><button class="hh-btn" type="submit">Save</button> <span class="hh-note" id="asMsg" role="status"></span></form>`;
  $$('[data-as]', appSetRoot).forEach(b => { b.onclick = () => { appSetTab = b.dataset.as; paintAppSettings(true); }; });
  $$('[data-menu]', appSetRoot).forEach(box => { box.onchange = async () => {
    const name = MENUS.find(m => m[0] === box.dataset.menu)[1];
    box.disabled = true;
    try { await store.setMenuEnabled(hid, box.dataset.menu, box.checked); toast(name + (box.checked ? ' switched on' : ' switched off')); }
    catch (e) { box.checked = !box.checked; box.disabled = false; $('#asMenuErr', appSetRoot).textContent = errText(e); }
  }; });
  const form = $('#asFields', appSetRoot); const version = app.version || 0;
  const touched = () => { form.dataset.dirty = '1'; $('#asMsg', form).textContent = ''; };
  $$('input[data-part]', form).forEach(i => { i.oninput = () => { i.dataset.changed = '1'; touched(); }; });
  $$('[data-reset]', form).forEach(b => { b.onclick = () => {
    const f = FIELDS.find(x => x.key === b.dataset.reset); const box = b.closest('fieldset');
    const amount = $('[data-part=amount]', box); $('[data-part=name]', box).value = f.label; amount.value = String(f.def / 100); amount.dataset.changed = '1'; touched();
  }; });
  $('#asMonth', form).onchange = e => { appSetMonth = e.target.value; paintAppSettings(true); };
  form.onsubmit = async ev => {
    ev.preventDefault();
    const err = $('#asErr', form); err.textContent = '';
    try {
      const names = {}; const amounts = {};
      $$('fieldset[data-key]', form).forEach(box => {
        names[box.dataset.key] = $('[data-part=name]', box).value;
        const a = $('[data-part=amount]', box); if (a.dataset.changed) amounts[box.dataset.key] = parseRupees(a.value, box.dataset.key);
      });
      await store.saveFields(hid, $('#asMonth', form).value, names, amounts, version);
      delete form.dataset.dirty; appSetSig = null; paintAppSettings(true);
      $('#asMsg', appSetRoot).textContent = 'Saved';
    } catch (e) {
      err.textContent = errText(e);
      if (e && e.code === 'conflict') { delete form.dataset.dirty; appSetSig = null; paintAppSettings(true); $('#asErr', appSetRoot).textContent = 'Settings changed on another device. They have been reloaded; please enter your change again.'; }
    }
  };
}

// ---------- food ----------
function foodItems() {
  const m = curMonth();
  return (snap ? snap.food : []).filter(f => !f.deleted && f.month === m).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt));
}
function resetFoodPeople() {
  const form = $('#foodForm'); if (!form) return;
  if (editing) return;
  // Keep who is ticked, and tick anyone who just joined so a new roommate is included by default.
  const activeIds = activeMembers().map(m => m.uid);
  const keep = checkedIds($('#fPeople')).filter(id => activeIds.includes(id));  // never keep a roommate who left
  const joined = splitRule() === 'payer' ? [] : activeMembers().map(m => m.uid).filter(id => !lastActive.includes(id));
  const sel = keep.length || lastActive.length ? [...new Set([...keep, ...joined])] : null;
  fillPeople($('#fPeople'), $('#fPaidBy'), sel, $('#fPaidBy').value || (user && user.uid), weightsOf($('#fPeople')));
}
function resetFoodForm() {
  const m = curMonth(); const t = todayKey();
  $('#fDate').min = m + '-01'; $('#fDate').max = m + '-31';
  $('#fDate').value = t.slice(0, 7) === m ? t : m + '-01';
  $('#fAmount').value = ''; $('#fNote').value = ''; $('#fErr').textContent = '';
  fillPeople($('#fPeople'), $('#fPaidBy'), null, user && user.uid);
  $('#fSave').textContent = 'Add food expense'; $('#fCancel').hidden = true;
}
function paintFood() {
  const items = foodItems();
  if (!$('#fDate').value) resetFoodForm();
  const total = items.reduce((a, f) => a + f.amountPaise, 0);
  $('#foodTotal').textContent = fmt(total);
  const canEdit = f => user && lvl('food') === 'edit' && (f.createdBy === user.uid || iAmOwner());
  $('#foodList').innerHTML = items.length ? items.map(f =>
    `<li><span><strong>${esc(f.note || 'Food')}</strong><br><span class="meta">${esc(f.date)} &middot; paid by ${esc(nameOf(f.paidBy))} &middot; split ${f.participants.length} way${f.participants.length === 1 ? '' : 's'}${f.weights ? ' (weighted)' : ''}</span></span>
      <span><strong>${fmt(f.amountPaise)}</strong></span>
      ${canEdit(f) ? `<span class="actions"><button class="hh-btn ghost small" data-edit="${esc(f.id)}" type="button">Edit</button><button class="hh-btn danger small" data-del="${esc(f.id)}" type="button">Delete</button></span>` : ''}</li>`).join('')
    : '<li class="meta">No food expenses this month yet.</li>';
  $$('[data-edit]').forEach(b => { b.onclick = () => startEdit(b.dataset.edit); });
  $$('[data-del]').forEach(b => { b.onclick = () => deleteFood(b.dataset.del); });
  const led = ledger(items.map(f => ({ amountPaise: f.amountPaise, paidBy: f.paidBy, participants: f.participants, weights: f.weights })));
  $('#foodSummary').innerHTML = ledgerTable('Food: who paid and who owes', led);
}
function ledgerTable(title, led) {
  const ids = Object.keys(led).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  if (!ids.length) return '';
  return `<table class="hh-table"><caption style="text-align:left;font-weight:700;padding-top:10px">${esc(title)}</caption><thead><tr><th>Person</th><th>Paid</th><th>Share</th><th>Balance</th></tr></thead><tbody>${ids.map(id =>
    `<tr><td>${esc(nameOf(id))}</td><td>${fmt(led[id].paid)}</td><td>${fmt(led[id].share)}</td><td class="${led[id].balance >= 0 ? 'hh-pos' : 'hh-neg'}">${led[id].balance >= 0 ? 'gets back ' : 'owes '}${fmt(Math.abs(led[id].balance))}</td></tr>`).join('')}</tbody></table>`;
}
function startEdit(id) {
  const f = snap.food.find(x => x.id === id); if (!f) return;
  editing = { id, version: f.version };
  $('#fDate').value = f.date; $('#fAmount').value = (f.amountPaise / 100).toFixed(2); $('#fNote').value = f.note || '';
  fillPeople($('#fPeople'), $('#fPaidBy'), f.participants, f.paidBy, f.weights);
  $('#fSave').textContent = 'Update food expense'; $('#fCancel').hidden = false; $('#fErr').textContent = '';
  $('#fAmount').focus();
}
async function saveFood() {
  if (busy) return; const err = $('#fErr'); err.textContent = '';
  const amountPaise = toPaise($('#fAmount').value);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) { err.textContent = 'Enter an amount greater than zero, like 120 or 85.50.'; return; }
  if (($('#fDate').value || '').slice(0, 7) !== curMonth()) { err.textContent = 'Pick a date inside ' + curMonth() + ', the month you are viewing. Change the month above to add to another month.'; return; }
  const entry = { date: $('#fDate').value, amountPaise, paidBy: $('#fPaidBy').value, participants: checkedIds($('#fPeople')), weights: weightsOf($('#fPeople')), note: $('#fNote').value };
  busy = true;
  try {
    lastOwnWrite = Date.now();
    if (editing) { await store.updateFood(hid, editing.id, editing.version, entry); editing = null; toast('Food expense updated'); }
    else { await store.addFood(hid, entry); toast('Food expense added'); }
    resetFoodForm();
  } catch (e) {
    err.textContent = errText(e);
    if (e && e.code === 'conflict') { editing = null; }
  } finally { busy = false; }
}
async function deleteFood(id) {
  const f = snap.food.find(x => x.id === id); if (!f) return;
  if (!confirm('Delete this food expense? It will disappear for everyone.')) return;
  try { lastOwnWrite = Date.now(); await store.deleteFood(hid, id, f.version); toast('Deleted'); }
  catch (e) { $('#fErr').textContent = errText(e); }
}

// ---------- bills ----------
const billDoc = (cat, m = curMonth()) => (snap ? snap.bills[m + '/' + cat] : null) || null;
const rupeesInput = p => (p / 100).toFixed(2).replace(/\.00$/, '');

function readCard(cat) {
  const card = $(`.hh-bill[data-cat="${cat}"]`);
  const f = n => $(`[data-f=${n}]`, card);
  const base = { paidBy: f('paid').value, participants: checkedIds(f('people')), weights: weightsOf(f('people')) };
  let amount = NaN, data = null;
  if (cat === 'rent' || cat === 'water') {
    amount = toPaise(f('total').value);
    if (Number.isInteger(amount)) data = { ...base, totalPaise: amount };
  } else if (cat === 'electricity') {
    const ratePaise = toPaise(f('rate').value);
    amount = Number.isInteger(ratePaise) ? electricityTotalPaise(f('prev').value, f('curr').value, ratePaise) : NaN;
    if (Number.isInteger(amount)) data = { ...base, totalPaise: amount, prevReading: Number(f('prev').value), currReading: Number(f('curr').value), ratePaise };
  } else {
    const q = toPaise(f('quarter').value); const c = Number(f('cycle').value);
    if (Number.isInteger(q) && q > 0 && Number.isInteger(c) && c >= 1 && c <= 12) { amount = actMonthlyPaise(q, c); data = { ...base, quarterPaise: q, cycleMonths: c }; }
  }
  return { card, f, base, amount, data };
}
function previewCard(cat) {
  const { f, base, amount } = readCard(cat);
  f('amount').textContent = Number.isInteger(amount) ? fmt(amount) : '-';
  const shares = Number.isInteger(amount) && base.participants.length ? splitPaise(amount, base.participants, base.weights || {}) : {};
  f('shares').innerHTML = Object.keys(shares).sort((a, b) => nameOf(a).localeCompare(nameOf(b))).map(id => `<li><span>${esc(nameOf(id))}</span><strong>${fmt(shares[id])}</strong></li>`).join('');
  if (cat === 'electricity') {
    const prev = billDoc('electricity', prevMonthKey(curMonth()));
    const cmp = f('compare');
    if (prev && Number.isInteger(amount) && prev.totalPaise > 0) {
      const diff = amount - prev.totalPaise; const pct = Math.abs(diff) / prev.totalPaise * 100;
      cmp.innerHTML = diff === 0 ? '<span class="hh-badge">Same as last month</span>' : `<span class="hh-badge ${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '↑' : '↓'} ${fmt(Math.abs(diff))} (${pct.toFixed(2)}%) vs last month ${fmt(prev.totalPaise)}</span>`;
    } else cmp.innerHTML = '';
  }
}
function fillCard(cat, doc) {
  const { card, f } = readCard(cat);
  const mine = user && user.uid;
  fillPeople(f('people'), f('paid'), doc ? doc.participants : null, doc ? doc.paidBy : mine, doc && doc.weights);
  // Unsaved months start from the owner's standard amounts (Settings), else the built-in ones.
  const std = (key, fallback) => { const v = amountFor(snap.app, curMonth(), key); return v === null ? fallback : v; };
  if (cat === 'rent') f('total').value = rupeesInput(doc ? doc.totalPaise : std('rent', DEFAULTS.rentPaise));
  else if (cat === 'water') f('total').value = rupeesInput(doc ? doc.totalPaise : std('water', DEFAULTS.waterPaise));
  else if (cat === 'electricity') {
    const prevDoc = billDoc('electricity', prevMonthKey(curMonth()));
    f('prev').value = doc ? doc.prevReading : (prevDoc ? prevDoc.currReading : '');
    f('curr').value = doc ? doc.currReading : '';
    f('rate').value = rupeesInput(doc ? doc.ratePaise : std('electricityRate', (snap.household.settings && snap.household.settings.electricityRatePaise) || DEFAULTS.electricityRatePaise));
  } else { f('quarter').value = rupeesInput(doc ? doc.quarterPaise : std('actQuarter', DEFAULTS.actQuarterPaise)); f('cycle').value = doc ? doc.cycleMonths : ((snap.household.settings && snap.household.settings.actCycleMonths) || DEFAULTS.actCycleMonths); }
  const meta = f('meta');
  meta.textContent = doc ? 'Saved by ' + nameOf(doc.updatedBy) + ' · ' + timeAgo(doc.updatedAt) : 'Not saved yet for this month (showing defaults).';
  f('banner').hidden = true; f('err').textContent = '';
  card.dataset.ver = String(doc ? doc.version : 0); card.dataset.month = curMonth();
  dirty[cat] = false; previewCard(cat);
}
// When the roommate list changes: refresh a card's people controls without losing unsaved edits.
function refreshCardPeople(cat) {
  const card = $('.hh-bill[data-cat="' + cat + '"]'); if (!card || card.dataset.ver === undefined) return;
  const doc = billDoc(cat);
  if (!dirty[cat]) { fillCard(cat, doc); return; }
  const people = $('[data-f=people]', card), paid = $('[data-f=paid]', card);
  fillPeople(people, paid, checkedIds(people), paid.value, weightsOf(people)); previewCard(cat);
}
function syncBillCard(cat) {
  const card = $(`.hh-bill[data-cat="${cat}"]`); if (!card) return;
  const doc = billDoc(cat); const ver = String(doc ? doc.version : 0);
  if (!doc && !dirty[cat] && card.dataset.cfg !== configSig) { card.dataset.cfg = configSig; fillCard(cat, doc); return; }
  if (card.dataset.ver === undefined || card.dataset.month !== curMonth()) { dirty[cat] = false; fillCard(cat, doc); return; }
  if (card.dataset.ver === ver) {
    if (doc) $('[data-f=meta]', card).textContent = 'Saved by ' + nameOf(doc.updatedBy) + ' · ' + timeAgo(doc.updatedAt);
    return;
  }
  if (!dirty[cat]) { fillCard(cat, doc); return; }
  const b = $('[data-f=banner]', card);
  b.hidden = false;
  b.innerHTML = esc(doc ? nameOf(doc.updatedBy) : 'Someone') + ' saved a newer version. Your unsaved edits are still here. <button class="hh-btn ghost small" type="button" data-load>Load latest</button>';
  $('[data-load]', b).onclick = () => fillCard(cat, doc);
}
async function saveBill(cat) {
  if (busy) return;
  const { f, data } = readCard(cat); const err = f('err'); err.textContent = '';
  if (!data) { err.textContent = cat === 'electricity' ? 'Enter both meter readings (current must not be lower than previous) and a rate.' : 'Enter a valid amount.'; return; }
  if (!data.participants.length) { err.textContent = 'Choose at least one person to split with.'; return; }
  const card = $(`.hh-bill[data-cat="${cat}"]`); const expected = Number(card.dataset.ver || 0);
  busy = true;
  try { lastOwnWrite = Date.now(); await store.saveBill(hid, curMonth(), cat, data, expected); dirty[cat] = false; syncBillCard(cat); toast(LABELS[cat] + ' saved'); }
  catch (e) {
    err.textContent = errText(e);
    if (e && e.code === 'conflict') { dirty[cat] = false; fillCard(cat, billDoc(cat)); err.textContent = errText(e); }
  } finally { busy = false; }
}
function billItems() {
  return CATEGORIES.map(cat => { const d = billDoc(cat); return d ? { amountPaise: billAmountPaise(cat, d), paidBy: d.paidBy, participants: d.participants, weights: d.weights } : null; }).filter(Boolean);
}
function paintBillsTotal() { $('#billsTotal').textContent = fmt(billItems().reduce((a, i) => a + i.amountPaise, 0)); }

// ---------- settle up ----------
function paintSettle() {
  const showFood = lvl('food') !== 'off';
  const food = showFood ? ledger(foodItems().map(f => ({ amountPaise: f.amountPaise, paidBy: f.paidBy, participants: f.participants, weights: f.weights }))) : {};
  const bills = ledger(billItems());
  const both = mergeLedgers(food, bills);
  const steps = suggestSettlements(both);
  $('#panel-settle').innerHTML = `<div class="hh-panel-title"><h4>Settle up for ${esc(curMonth())}</h4></div>
    <div class="hh-card"><h4>Who pays whom</h4>${steps.length ? '<ul class="hh-list">' + steps.map(s => `<li><span>${esc(nameOf(s.from))} pays ${esc(nameOf(s.to))}</span><strong>${fmt(s.amountPaise)}</strong></li>`).join('') + '</ul>' : '<p class="meta">Everyone is settled for this month.</p>'}</div>
    <div class="hh-card" style="margin-top:12px">${showFood ? (ledgerTable('Food only', food) || '<p class="meta">No food expenses.</p>') : ''}${ledgerTable('Home bills only', bills) || ''}${showFood ? ledgerTable('Combined', both) : ''}</div>
    <p class="hh-note">${showFood ? 'Food and home bills are split separately, then added together for the final position.' : 'Only the home bills you can see are included.'}</p>`;
}

// ---------- change notices from other devices ----------
function announce(prev, next) {
  if (!prev || !user) return;
  const name = uid => { const m = next.members.find(x => x.uid === uid); return m ? m.displayName : 'Someone'; };
  const pm = prev.members.find(x => x.uid === user.uid), nm = next.members.find(x => x.uid === user.uid);
  if (pm && nm && next.household.ownerUid !== user.uid && JSON.stringify(normalizeModules(pm.modules)) !== JSON.stringify(normalizeModules(nm.modules))) globalNotice('The owner changed your access. Your menu has been updated.');
  prev.members.length && next.members.filter(m => m.status === 'active' && !prev.members.some(p => p.uid === m.uid && p.status === 'active')).forEach(m => { if (m.uid !== user.uid) toast(m.displayName + ' joined the household'); });
  next.food.forEach(f => {
    const old = prev.food.find(x => x.id === f.id);
    if (f.createdBy === user.uid && (!old || old.version === f.version)) return;
    if (!old && !f.deleted && f.createdBy !== user.uid) toast(name(f.createdBy) + ' added food ' + fmt(f.amountPaise));
    else if (old && f.version > old.version && Date.now() - lastOwnWrite > 4000) toast('A roommate ' + (f.deleted ? 'removed' : 'updated') + ' a food entry');
  });
  Object.keys(next.bills).forEach(k => {
    const o = prev.bills[k], n = next.bills[k];
    if (n.updatedBy !== user.uid && (!o || n.version > o.version)) toast(name(n.updatedBy) + ' updated ' + LABELS[n.category]);
  });
}

// ---------- subscriptions and lifecycle ----------
function startSubscription() {
  if (unsub) unsub();
  const monthChanged = subMonth !== null && subMonth !== curMonth();
  subMonth = curMonth(); lastSig = ''; accessSig = null;
  if (monthChanged && screen === 'household' && $('#fDate')) { editing = null; resetFoodForm(); }
  CATEGORIES.forEach(c => { dirty[c] = false; });
  unsub = store.subscribe(hid, [subMonth, prevMonthKey(subMonth)], s => {
    if (!s) { snap = null; applyScreens(); if (screen === 'household') { hid = null; if (unsub) unsub(); unsub = null; setScreen('setup'); const e = $('#hhErr'); if (e) e.textContent = 'You are no longer a member of that household.'; } return; }
    const prev = snap; snap = s; announce(prev, s);
    if (screen !== 'household') setScreen('household'); else update();
  }, s => { status = s; paintStatus(); });
  if (store.getMyHouseholdsDetailed) store.getMyHouseholdsDetailed().then(l => { myHouseholds = l; paintSwitch(); }).catch(() => {});
}
async function afterAuth() {
  if (unsub) { unsub(); unsub = null; }
  snap = null; editing = null;
  if (!user) { hid = null; applyScreens(); setScreen('signin'); return; }
  setScreen('loading');
  try { hid = await store.getMyHouseholdId(); } catch (e) { hid = null; }
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
  if (pending && pending.hid !== hid) { setScreen('join'); return; }
  if (hid) startSubscription(); else setScreen('setup');
}

(async function boot() {
  installMonitor({ url: flags.errorReportUrl, env: ENV });
  root.innerHTML = '<div class="hh-top"><h3>Household &middot; Roommates</h3></div><p>Loading...</p>';
  store = await createStore();
  try { if (store.completeEmailLink && await store.completeEmailLink()) history.replaceState(null, '', location.pathname + location.hash); } catch (e) { console.warn(e); }
  const m = location.search.match(/[?&]join=([A-Za-z0-9_-]+)\.([A-Za-z0-9]+)/);
  if (m) { sessionStorage.setItem(PENDING_KEY, JSON.stringify({ hid: m[1], code: m[2] })); history.replaceState(null, '', location.pathname); }
  store.onAuthChange(u => { user = u; afterAuth(); });
  startMealSync(store);
  new MutationObserver(() => { if (hid && subMonth !== curMonth()) { startSubscription(); } }).observe(document.getElementById('monthTitle'), { childList: true, characterData: true, subtree: true });
})();
