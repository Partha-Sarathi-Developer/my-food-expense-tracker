// Household (roommates) UI. Food is shown separately from Home Bills (rent, water, electricity, ACT Fibre).
// All money is integer paise; all splitting goes through split.js. Remote changes are pushed in by the store.
import { createStore } from './store.js';
import { startMealSync } from './meals-sync.js';
import { startPersonalSync } from './personal-sync.js';
import { flags, ENV } from './flags.js';
import { MODULES, MODULE_LABELS, PRESETS, levelOf, visibleScreens, moduleOfBill, normalizeModules } from './permissions.js';
import { installMonitor } from './monitor.js';
import { MENUS, FIELDS, menuOn, menuOfModule, amountFor, labelFor, parseRupees } from './appsettings.js';
import { CATEGORIES, DEFAULTS, CURRENCIES, LOCALES, setFormat, currencySymbol, toPaise, fmt, splitPaise, electricityTotalPaise, actMonthlyPaise, billAmountPaise, ledger, mergeLedgers, suggestSettlements, prevMonthKey } from './split.js';
import { MAX_WEIGHT } from './validate.js';

const root = document.getElementById('household');
const monthSelect = document.getElementById('month');
if (!root || !monthSelect) throw new Error('household: host elements missing');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const curMonth = () => monthSelect.value || (new Date().toISOString().slice(0, 7));
const todayKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
// Your own name for the internet plan (menu/personal.js) wins over the owner's field name.
const custom = key => (key === 'actQuarter' && window.personal && window.personal.actName()) || (snap ? labelFor(snap.app, key) : null);
const LABELS = { get rent() { return custom('rent') || 'Room Rent'; }, get water() { return custom('water') || 'Water Bill'; }, electricity: 'Electricity Bill', get act() { if (custom('actQuarter')) return custom('actQuarter'); const p = snap && snap.household && snap.household.settings && snap.household.settings.internetProvider; return (p || 'ACT Fibre') + ' (internet)'; } };

let store, user = null, hid = null, snap = null, status = '', screen = '', tab = 'food', unsub = null, subMonth = null;
let editing = null;            // { id, version } while a food entry is loaded into the form
let lastOwnWrite = 0;          // time of this device's last write, to avoid toasts about our own edits
let lastSharers = [];          // who was in the default food split at the previous snapshot
const saving = {};             // forms with a save in flight ('food' or a bill category)
let setupOpen = false;         // "Add another household" is open: live updates must not replace it
let subGen = 0;                // bumps on every (un)subscribe, so late callbacks are ignored
let authRun = 0;               // the same for sign-in changes
let seen = null;               // the last complete snapshot, the baseline for change notices
let quietUntil = 0;            // live store without a "ready" flag: no notices while the first data is still arriving
let deletingAccount = false;
let notice = '';
const dirty = {};              // bill card -> user has unsaved edits
const PENDING_KEY = 'household_pending_join';

// ---------- helpers ----------
const activeMembers = () => (snap ? snap.members.filter(m => m.status === 'active') : []).sort((a, b) => String(a.displayName || '').localeCompare(String(b.displayName || '')) || (a.uid < b.uid ? -1 : 1));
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
  if (window.setMenuSubtitle) { const role = snap && user ? (iAmOwner() ? 'Owner' : 'Member') : ''; window.setMenuSubtitle(role ? snap.household.name + ' · ' + role : '', role); }
  window.moduleAllowed = snap && user ? m => lvl(m) !== 'off' : null;     // Home tells Rent and Water apart with this
  window.setAllowedScreens(snap && user ? visibleScreens(meMember(), iAmOwner(), snap.app) : null);
}
function globalNotice(msg, ms = 6000) {
  let n = document.getElementById('accessNotice');
  if (!n) { n = document.createElement('div'); n.id = 'accessNotice'; n.className = 'access-notice'; n.setAttribute('role', 'status'); n.setAttribute('aria-live', 'polite'); document.body.appendChild(n); }
  n.textContent = msg; n.hidden = false; clearTimeout(n._t); n._t = setTimeout(() => { n.hidden = true; }, ms);
}
window.addEventListener('screen-denied', () => globalNotice('That section is not available to you. Ask the household owner for access.'));
const initials = n => String(n || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const timeAgo = t => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; return new Date(t).toLocaleDateString('en-IN'); };
const $ = (sel, el = root) => el.querySelector(sel);
const $$ = (sel, el = root) => Array.from(el.querySelectorAll(sel));

// The toast lives on <body>: it has to show from every screen (Settings too) and above the menu drawer.
const toastEl = document.createElement('div');
toastEl.id = 'hhToast'; toastEl.className = 'hh-toast'; toastEl.setAttribute('role', 'status'); toastEl.setAttribute('aria-live', 'polite'); toastEl.hidden = true;
document.body.appendChild(toastEl);
let toastTimer = null;
function toast(msg) {
  toastEl.hidden = false; toastEl.textContent = msg;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.hidden = true; }, 4500);
}
function errText(e) { return (e && e.message) ? e.message : 'Something went wrong. Please try again.'; }

// Firestore applies a write on this device at once but answers only when the server does, which offline is "not yet".
const slowAfter = () => (navigator.onLine === false ? 250 : 2500);
// 'done' if the server answers in time, otherwise 'queued'. A refusal inside that time is thrown as usual.
function settleOrQueue(p) {
  let t;
  return Promise.race([p.then(() => 'done'), new Promise(res => { t = setTimeout(res, slowAfter(), 'queued'); })]).finally(() => clearTimeout(t));
}
// For requests that need the server's answer before anything can happen: say that we are still waiting.
async function waiting(p) {
  const t = setTimeout(() => toast('Still waiting for the server. Check your connection.'), slowAfter());
  try { return await p; } finally { clearTimeout(t); }
}
// One request per button press: the button stays off until the answer arrives. work() returns true to leave it off
// (the screen is about to move on).
async function once(btn, work) {
  if (btn.disabled) return;
  const hadFocus = document.activeElement === btn;
  btn.disabled = true;
  let keep = false;
  try { keep = await work() === true; } finally { if (!keep) { btn.disabled = false; if (hadFocus) refocus(btn); } }
}
// Repainting a list replaces its controls: give the keyboard focus back to the matching new one.
function keepFocus(box, paint) {
  const a = document.activeElement;
  let sel = '';
  if (a && a !== box && box.contains(a)) {
    if (a.id) sel = '#' + CSS.escape(a.id);
    else {
      const attr = ['data-edit', 'data-del', 'data-owner', 'data-remove', 'data-mod', 'data-menu', 'data-reset', 'data-part', 'data-as'].find(n => a.hasAttribute(n));
      const group = a.parentElement.closest('[data-uid], [data-key]');
      const by = group && (group.hasAttribute('data-uid') ? 'data-uid' : 'data-key');
      if (attr) sel = (group ? `[${by}="${CSS.escape(group.getAttribute(by))}"] ` : '') + `[${attr}="${CSS.escape(a.getAttribute(attr))}"]`;
    }
  }
  paint();
  const next = sel && box.querySelector(sel);
  if (next && !next.disabled && next !== document.activeElement) next.focus({ preventScroll: true });
}
// A button that was disabled while saving loses the focus: put it back.
const refocus = btn => { if (btn && btn.isConnected && !btn.disabled && document.activeElement === document.body) btn.focus({ preventScroll: true }); };

// ---------- screens ----------
function shell(inner) {
  return `<div class="hh-top"><h3 id="hhHeading">Household &middot; Roommates</h3><span class="hh-chip ${statusClass()}" id="hhStatus" aria-live="polite">${esc(statusText())}</span></div>
  <p class="hh-sub">${esc(store ? store.label : 'Loading...')}</p>${inner}
  <div class="hh-privacy">Only signed-in, active members of your household can see this data. Roommates see each other&rsquo;s display names only, never email addresses.</div>`;
}
function statusClass() { return status === 'live' ? 'live' : status === 'pending' ? 'pending' : status === 'offline' ? 'offline' : status === 'demo' ? 'demo' : ''; }
function statusText() {
  const known = { live: 'Live', pending: 'Syncing...', offline: 'Offline (changes saved, will sync)', demo: 'Demo mode' }[status];
  if (known) return known;
  if (store && store.mode === 'demo') return 'Demo mode';
  // Without a subscription there is nothing to connect to: say where the person stands instead.
  return { signin: 'Signed out', setup: 'Signed in', join: 'Signed in', error: 'Not connected' }[screen] || 'Connecting...';
}
function paintStatus() { const c = $('#hhStatus'); if (c) { c.className = 'hh-chip ' + statusClass(); c.textContent = statusText(); } }

function setScreen(name) {
  screen = name;
  // The forms are rebuilt empty, so nothing that described the old ones may survive.
  editing = null; lastSig = ''; accessSig = null; lastSharers = [];
  Object.keys(saving).forEach(k => delete saving[k]);
  if (name === 'loading') root.innerHTML = shell('<p>Loading...</p>');
  else if (name === 'signin') root.innerHTML = shell(signinHtml());
  else if (name === 'setup') root.innerHTML = shell(setupHtml());
  else if (name === 'join') root.innerHTML = shell(joinHtml());
  else if (name === 'error') root.innerHTML = shell(errorHtml());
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
function errorHtml() {
  return `<div class="hh-card"><h4>Could not load your household</h4>
    <div class="hh-err" id="hhErr" role="alert">Check your connection and try again.</div>
    <button class="hh-btn" id="hhRetry" type="button">Retry</button> <button class="hh-btn ghost" id="hhSignOut" type="button">Sign out</button></div>`;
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
        <p class="hh-note" id="hhsRateNote" hidden></p>
        <div class="hh-field"><label for="hhsCycle">Internet billing cycle (months)</label><input id="hhsCycle" type="number" min="1" max="12" step="1"></div>
        <div class="hh-field"><label for="hhsCurrency">Currency</label><select id="hhsCurrency">${opts(CURRENCIES)}</select></div>
        <div class="hh-field"><label for="hhsLocale">Number format</label><select id="hhsLocale">${opts(LOCALES)}</select></div>
        <div class="hh-field"><label for="hhsSplit">New entries are split between</label><select id="hhsSplit"><option value="everyone">Everyone</option><option value="payer">Only the payer (tick people yourself)</option></select></div>
        <div class="hh-err" id="hhsErr" role="alert"></div><button class="hh-btn small" id="hhsSave" type="button">Save settings</button></details>
      <details id="hhAccess" hidden><summary>Who can see what (owner)</summary>
        <p class="hh-note">Choose, for each roommate, what they can see or change. Changes reach their phone within a second. Hidden means the section disappears from their app and the server refuses their requests for its entries and saved bills. It does not keep standard amounts secret: the rents, rates and field names set in Settings can still be read by every member. Your own food is hidden from roommates unless you allow it.</p>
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
  return `<article class="hh-card hh-bill" data-cat="${cat}" aria-labelledby="bh-${cat}"><h4 id="bh-${cat}">${esc(LABELS[cat])}</h4>${fields}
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
// New food entries are split between the people who can see Food (the owner always can).
const seesFood = m => levelOf(m, 'food', m.uid === snap.household.ownerUid) !== 'off';
const foodSharers = () => activeMembers().filter(seesFood).map(m => m.uid);
function fillPeople(container, selectEl, selectedIds, paidBy, weights, forFood) {
  const act = activeMembers().map(m => m.uid);
  const all = Array.from(new Set([...act, ...(selectedIds || [])]));
  const sel = new Set(selectedIds || (splitRule() === 'payer' && (paidBy || user) ? [paidBy || user.uid] : forFood ? foodSharers() : act));
  if (!selectedIds) delete container.dataset.touched;
  const noFood = new Set(forFood ? activeMembers().filter(m => !seesFood(m)).map(m => m.uid) : []);
  container.innerHTML = '<legend>Split between <span class="hh-note">(number = share weight; 1 is an equal share)</span></legend>' + all.map(id => {
    const w = weights && weights[id] !== undefined && weights[id] !== '' ? weights[id] : 1;
    return `<span class="hh-prow"><label><input type="checkbox" value="${esc(id)}" ${sel.has(id) ? 'checked' : ''}>${esc(nameOf(id))}${noFood.has(id) ? ' <span class="hh-note">cannot see Food</span>' : ''}</label><input class="hh-w" type="number" min="1" max="${MAX_WEIGHT}" step="1" value="${esc(w)}" data-w="${esc(id)}" inputmode="numeric" aria-label="Share weight for ${esc(nameOf(id))}"></span>`;
  }).join('');
  selectEl.innerHTML = peopleOptions(paidBy);
  selectEl.value = paidBy || (user ? user.uid : act[0]);   // a saved payer who has left stays the payer
}
const checkedIds = c => $$('input[type=checkbox]:checked', c).map(i => i.value);
// "Only the payer" households: until someone ticks people by hand, the tick follows "Paid by".
function followPayer(people, paid) {
  if (splitRule() !== 'payer' || people.dataset.touched) return;
  $$('input[type=checkbox]', people).forEach(x => { x.checked = x.value === paid.value; });
}
const WEIGHT_MSG = 'Share weights must be whole numbers from 1 to ' + MAX_WEIGHT + '.';
const weightBox = cb => $('input[data-w]', cb.closest('.hh-prow'));
// What is typed in the weight boxes, so that repainting the list never changes it.
const typedWeights = c => Object.fromEntries($$('input[data-w]', c).map(n => [n.dataset.w, n.value]));
// The first ticked person's weight box holding something other than a whole number 1..20 (empty counts as 1).
const badWeight = c => $$('input[type=checkbox]:checked', c).map(weightBox).find(n => {
  const v = Number(n.value);
  return n.validity.badInput || (n.value !== '' && !(Number.isInteger(v) && v >= 1 && v <= MAX_WEIGHT));
});
// Unequal split: { personId: whole number 1..20 } for ticked people, or undefined when everyone counts equally.
function weightsOf(c) {
  const w = {}; let uneven = false;
  $$('input[type=checkbox]:checked', c).forEach(cb => {
    const n = weightBox(cb);
    w[cb.value] = n && n.value !== '' ? Number(n.value) : 1; if (w[cb.value] !== 1) uneven = true;
  });
  return uneven ? w : undefined;
}
const peopleSig = () => activeMembers().map(m => m.uid + ':' + m.displayName + ':' + seesFood(m)).join('|');

// ---------- wiring ----------
function wireSimple() {
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = () => fn(el); };
  on('#hhSignIn', async () => {
    try { await store.signIn(store.mode === 'demo' ? $('#hhName').value : undefined); }
    catch (e) { $('#hhErr').textContent = errText(e); }
  });
  on('#hhEmailSend', btn => once(btn, async () => {
    const err = $('#hhEmailErr'); err.textContent = '';
    try { await waiting(store.sendEmailLink($('#hhEmail').value)); err.textContent = 'Check your inbox for the sign-in link, then open it in this browser.'; }
    catch (e) { err.textContent = errText(e); }
  }));
  const nm = $('#hhName'); if (nm) nm.onkeydown = e => { if (e.key === 'Enter') $('#hhSignIn').click(); };
  on('#hhSignOut', () => store.signOut());
  on('#hhRetry', () => afterAuth());
  on('#hhBack', () => { setupOpen = false; startSubscription(); });
  on('#hhCreate', btn => once(btn, async () => {
    const err = $('#hhErr'); err.textContent = '';
    const run = authRun;
    try {
      const made = await waiting(store.createHousehold($('#hhHName').value, $('#hhMyName').value));
      if (run === authRun) { setupOpen = false; hid = made; startSubscription(); }
      return true;
    } catch (e) { err.textContent = errText(e); return false; }
  }));
  on('#hhJoin', btn => once(btn, async () => {
    const err = $('#hhErr2'); err.textContent = '';
    const parsed = parseInvite($('#hhCode').value);
    if (!parsed) { err.textContent = 'That does not look like an invite link. Paste the whole link you were sent.'; return false; }
    return doJoin(parsed, $('#hhMyName2').value, err);
  }));
  on('#hhAcceptJoin', btn => once(btn, async () => {
    const err = $('#hhErr2'); err.textContent = '';
    return doJoin(JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'), $('#hhMyName2').value, err);
  }));
  on('#hhDeclineJoin', () => { sessionStorage.removeItem(PENDING_KEY); afterAuth(); });
}
async function doJoin(inv, displayName, errEl) {
  if (!inv) { errEl.textContent = 'Invite not found.'; return false; }
  const run = authRun;
  try {
    await waiting(store.joinHousehold(inv.hid, inv.code, displayName));
    if (run === authRun) { sessionStorage.removeItem(PENDING_KEY); setupOpen = false; hid = inv.hid; startSubscription(); }
    return true;
  } catch (e) { errEl.textContent = errText(e); return false; }
}
function parseInvite(text) {
  const s = String(text || '').trim();
  const m = s.match(/[?&]join=([A-Za-z0-9_-]+)\.([A-Za-z0-9]+)/) || s.match(/^([A-Za-z0-9_-]+)\.([A-Za-z0-9]+)$/);
  return m ? { hid: m[1], code: m[2] } : null;
}

function wireHousehold() {
  $('#hhSignOut').onclick = () => { unsubscribe(); hid = null; snap = null; store.signOut(); };
  $$('.hh-tab').forEach(b => { b.onclick = () => { tab = b.dataset.t; paintTabs(); update(); }; });
  $('#hhsSave').onclick = () => once($('#hhsSave'), saveSettings);
  $('#hhfSend').onclick = () => once($('#hhfSend'), async () => {
    const err = $('#hhfErr'); err.textContent = '';
    try { await waiting(store.sendFeedback(hid, { topic: $('#hhfTopic').value, rating: Number($('#hhfRating').value), comment: $('#hhfComment').value })); $('#hhfComment').value = ''; toast('Thanks, feedback sent'); }
    catch (e) { err.textContent = errText(e); }
  });
  $('#hhExport').onclick = () => once($('#hhExport'), async () => {
    const err = $('#hhAcctErr'); err.textContent = '';
    try {
      const data = await waiting(store.exportMyData());
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = 'my-tenanttrack-data.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('Data downloaded');
    } catch (e) { err.textContent = errText(e); }
  });
  $('#hhLeave').onclick = () => once($('#hhLeave'), async () => {
    const err = $('#hhAcctErr'); err.textContent = '';
    if (!confirm('Leave this household? You lose access immediately. Expenses you added stay, under your name.')) return;
    try { await waiting(store.leaveHousehold(hid)); } catch (e) { err.textContent = errText(e); }
  });
  $('#hhDeleteAcct').onclick = () => once($('#hhDeleteAcct'), async () => {
    const err = $('#hhAcctErr'); err.textContent = '';
    if (!confirm('Delete your account? This removes your sign-in, your personal meal ticks and your membership. Shared expenses you added stay for your roommates, under your name. This cannot be undone.')) return;
    let failed = false;
    // Deleting removes the membership first: that must not look like being removed while it is still running.
    deletingAccount = true;
    try { await waiting(store.deleteMyAccount()); toast('Account deleted'); }
    catch (e) { failed = true; err.textContent = errText(e); if (!err.isConnected) globalNotice(errText(e), 15000); }
    finally { deletingAccount = false; }
    if (failed && user && hid) lostHousehold(subGen);   // it may have stopped after the membership was gone
  });
  $('#foodForm').onsubmit = ev => { ev.preventDefault(); saveFood(); };
  $('#fCancel').onclick = () => resetFoodForm();
  $('#fPeople').addEventListener('change', e => { if (e.target.type === 'checkbox') $('#fPeople').dataset.touched = '1'; });
  $('#fPaidBy').addEventListener('change', () => { if (!editing) followPayer($('#fPeople'), $('#fPaidBy')); });
  $$('.hh-bill').forEach(card => {
    const cat = card.dataset.cat, people = $('[data-f=people]', card), paid = $('[data-f=paid]', card);
    people.addEventListener('change', e => { if (e.target.type === 'checkbox') people.dataset.touched = '1'; });
    // Runs before the card's own change listener below, so the preview sees the new tick. Saved bills keep their split.
    paid.addEventListener('change', () => { if (card.dataset.ver === '0') followPayer(people, paid); });
    card.addEventListener('input', e => { if (e.target.dataset.f === 'prev') e.target.dataset.touched = '1'; dirty[cat] = true; previewCard(cat); });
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
  if (sig !== lastSig) { lastSig = sig; resetFoodPeople(); CATEGORIES.forEach(refreshCardPeople); lastSharers = foodSharers(); }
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
  keepFocus(a, () => { a.innerHTML = `<div class="hh-switch">${myHouseholds.length > 1 ? `<label for="hhSwitch">Household</label><select id="hhSwitch">${opts}</select>` : ''}<button class="hh-btn ghost small" id="hhNewHH" type="button">Add another household</button></div>`; });
  const sel = $('#hhSwitch');
  if (sel) sel.onchange = async () => { try { await store.setActiveHousehold(sel.value); afterAuth(); } catch (e) { $('#hhMemberErr').textContent = errText(e); } };
  $('#hhNewHH').onclick = () => { setupOpen = true; setScreen('setup'); };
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
  const barHtml = locked
    ? `<div class="hh-banner">&#128274; ${esc(m)} is locked: no new or changed expenses.${iAmOwner() ? ' <button class="hh-btn ghost small" id="hhLockBtn" type="button">Unlock month</button>' : ''}</div>`
    : (iAmOwner() ? `<button class="hh-btn ghost small" id="hhLockBtn" type="button">Lock ${esc(m)}</button>` : '');
  keepFocus(bar, () => { bar.innerHTML = barHtml; });
  const t = $('#hhLockBtn');
  if (t) t.onclick = async () => {
    if (!locked && !confirm('Lock ' + m + '? Nobody can add or change food or bills for that month until you unlock it.')) return;
    try { await waiting(store.setMonthLocked(hid, m, !locked)); } catch (e) { $('#hhMemberErr').textContent = errText(e); }
  };
  // A locked month or a view-only setting switches editing off. Hidden bills are removed from view altogether.
  const foodEdit = lvl('food') === 'edit';
  $$('#foodForm input, #foodForm select, #foodForm button, #panel-food li button').forEach(x => { x.disabled = locked || !foodEdit || (x.id === 'fSave' && !!saving.food); });
  $('#foodForm').hidden = !foodEdit;
  $$('.hh-bill').forEach(card => {
    const l = billLvl(card.dataset.cat); card.hidden = l === 'off';
    $$('input, select, [data-f=save]', card).forEach(x => { x.disabled = locked || l !== 'edit' || (x.dataset.f === 'save' && !!saving[card.dataset.cat]); });
    let note = $('[data-f=viewnote]', card);
    if (!note) { note = document.createElement('div'); note.className = 'hh-note'; note.setAttribute('data-f', 'viewnote'); card.insertBefore(note, card.children[1]); }
    note.textContent = l === 'view' ? 'View only: the owner has not given you permission to change this.' : ''; note.hidden = l !== 'view';
  });
  const fh = $('#foodViewNote');
  if (!fh && !foodEdit && lvl('food') === 'view') { const n = document.createElement('p'); n.id = 'foodViewNote'; n.className = 'hh-note'; n.textContent = 'View only: the owner has not given you permission to change food entries.'; $('#panel-food').insertBefore(n, $('#panel-food').children[1]); }
  else if (fh && foodEdit) fh.remove();
}
// The owner's settings form: box, stored name, what it shows for the current values, and what is sent.
const SETTINGS = [
  ['hhsName', 'name', () => snap.household.name, v => v],
  ['hhsProvider', 'internetProvider', s => s.internetProvider || 'ACT Fibre', v => v],
  ['hhsRate', 'electricityRatePaise', s => rupeesInput(s.electricityRatePaise || DEFAULTS.electricityRatePaise), toPaise],
  ['hhsCycle', 'actCycleMonths', s => s.actCycleMonths || DEFAULTS.actCycleMonths, Number],
  ['hhsCurrency', 'currency', s => s.currency || 'INR', v => v],
  ['hhsLocale', 'locale', s => s.locale || 'en-IN', v => v],
  ['hhsSplit', 'defaultSplit', s => s.defaultSplit || 'everyone', v => v],
];
function paintSettings() {
  const box = $('#hhSettings'); if (!box) return;
  box.hidden = !iAmOwner();
  if (!iAmOwner()) { delete box.dataset.ready; return; }
  const fresh = box.dataset.ready !== hid; box.dataset.ready = hid;
  const s = snap.household.settings || {};
  // data-base is what a box was last filled with: a box nobody changed follows the household, one being edited is left alone.
  SETTINGS.forEach(([id, , shown]) => {
    const el = $('#' + id), now = String(shown(s));
    if (fresh || el.value === el.dataset.base || el.value === now) { el.value = now; el.dataset.base = el.value; }
  });
  const set = amountFor(snap.app, curMonth(), 'electricityRate'), note = $('#hhsRateNote');
  note.hidden = set === null;
  note.textContent = set === null ? '' : `For ${curMonth()} the rate set in Settings > Fields and amounts is used (${fmt(set)}). This box only applies to months before the first one set there.`;
}
// Only the boxes that were changed are sent, so an open form never puts back values saved somewhere else since.
async function saveSettings() {
  const err = $('#hhsErr'); err.textContent = '';
  const change = {}, sent = [];
  SETTINGS.forEach(([id, key, , parse]) => { const el = $('#' + id); if (el.value !== el.dataset.base) { change[key] = parse(el.value); sent.push([el, el.value]); } });
  if (!sent.length) { toast('No changes to save'); return; }
  try {
    await waiting(store.updateSettings(hid, change));
    sent.forEach(([el, v]) => { el.dataset.base = v; });
    update(); toast('Settings saved');
  } catch (e) { err.textContent = errText(e); }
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
  box.hidden = !iAmOwner(); if (!iAmOwner()) { accessSig = null; return; }
  const tenants = activeMembers().filter(m => m.role !== 'owner');
  const sig = tenants.map(m => m.uid + ':' + JSON.stringify(normalizeModules(m.modules)) + ':' + m.displayName).join('|');
  if (sig === accessSig) return; accessSig = sig;
  const body = $('#hhAccessBody');
  if (!tenants.length) { body.innerHTML = '<p class="hh-note">No roommates yet. Use Add roommate above; you choose what they can access before sending the link.</p>'; return; }
  const label = { off: 'Hidden', view: 'View only', edit: 'Can edit' };
  const bulk = `<div class="hh-card" style="margin:8px 0"><label for="hhFoodAll"><strong>Food menu for all roommates</strong></label>
    <select id="hhFoodAll"><option value="off">Hidden (recommended)</option><option value="view">View only</option><option value="edit">Can edit</option></select>
    <button class="hh-btn small" id="hhFoodAllBtn" type="button">Apply to all</button></div>`;
  keepFocus(body, () => { body.innerHTML = bulk + tenants.map(m => { const cur = normalizeModules(m.modules);
    return `<fieldset class="hh-access" data-uid="${esc(m.uid)}"><legend>${esc(m.displayName)}</legend>${MODULES.map(k =>
      `<label class="hh-acc-row"><span>${MODULE_LABELS[k]}</span><select data-mod="${k}" aria-label="${esc(MODULE_LABELS[k])} access for ${esc(m.displayName)}">${['off', 'view', 'edit'].map(l => `<option value="${l}" ${cur[k] === l ? 'selected' : ''}>${label[l]}</option>`).join('')}</select></label>`).join('')}</fieldset>`; }).join(''); });
  $('#hhFoodAllBtn').onclick = async () => {
    const lv = $('#hhFoodAll').value; const err = $('#hhAccessErr'); err.textContent = '';
    try { await waiting(Promise.all(tenants.map(m => store.setMemberModules(hid, m.uid, { ...normalizeModules(m.modules), food: lv })))); toast('Food menu set to ' + ({ off: 'hidden', view: 'view only', edit: 'can edit' }[lv]) + ' for all roommates'); }
    catch (e) { err.textContent = errText(e); }
  };
  $$('#hhAccessBody fieldset').forEach(fs => $$('select', fs).forEach(sel => { sel.onchange = async () => {
    const next = {}; $$('select', fs).forEach(x => { next[x.dataset.mod] = x.value; });
    try { await waiting(store.setMemberModules(hid, fs.dataset.uid, next)); $('#hhAccessErr').textContent = ''; toast('Access updated for ' + nameOf(fs.dataset.uid)); }
    catch (e) { $('#hhAccessErr').textContent = errText(e); accessSig = null; update(); }
  }; }));
}

function paintMembers() {
  const ul = $('#hhMembers');
  keepFocus(ul, () => { ul.innerHTML = snap.members.filter(m => m.status === 'active').sort((a, b) => (a.role === 'owner' ? -1 : 1) - (b.role === 'owner' ? -1 : 1) || String(a.displayName).localeCompare(String(b.displayName))).map(m =>
    `<li><span class="hh-avatar" aria-hidden="true">${esc(initials(m.displayName))}</span>
      <span class="grow"><strong>${esc(m.displayName)}</strong>${user && m.uid === user.uid ? ' (you)' : ''}<br><span class="hh-role">${esc(m.role)}</span></span>
      ${iAmOwner() && m.uid !== user.uid ? `<button class="hh-btn ghost small" data-owner="${esc(m.uid)}" type="button" aria-label="Make ${esc(m.displayName)} the owner">Make owner</button> <button class="hh-btn danger small" data-remove="${esc(m.uid)}" type="button" aria-label="Remove ${esc(m.displayName)}">Remove</button>` : ''}</li>`).join(''); });
  $$('[data-owner]').forEach(b => { b.onclick = async () => {
    if (!confirm('Hand this household to this person? You become a regular member and cannot undo it yourself.')) return;
    try { await waiting(store.transferOwnership(hid, b.dataset.owner)); toast('Ownership handed over'); } catch (e) { $('#hhMemberErr').textContent = errText(e); }
  }; });
  const leaveBtn = $('#hhLeave'); if (leaveBtn) leaveBtn.hidden = iAmOwner();
  $$('[data-remove]').forEach(b => { b.onclick = async () => {
    if (!confirm('Remove this roommate? They lose access immediately. Past expenses keep their name.')) return;
    try { await waiting(store.removeMember(hid, b.dataset.remove)); } catch (e) { $('#hhMemberErr').textContent = errText(e); }
  }; });
  const area = $('#hhInviteArea');
  if (!iAmOwner()) { area.innerHTML = ''; delete area.dataset.ready; }   // ownership handed over: the old link goes too
  else if (!area.dataset.ready) {
    area.dataset.ready = '1';
    area.innerHTML = `<div class="hh-field" style="margin-top:10px"><label for="hhInvitePreset">New roommate can access</label><select id="hhInvitePreset"><option value="bills-only">Home bills only (your food stays private)</option><option value="view-only">View home bills only</option><option value="everything">Everything, including food</option></select></div>
      <label class="hh-check" style="display:flex;gap:8px;align-items:center;margin:8px 0"><input type="checkbox" id="hhInviteFood"> Show my Food menu to this roommate <span class="hh-note">(off = Food is hidden from them)</span></label>
      <button class="hh-btn small" id="hhAddRoommate" type="button">Add roommate</button><div id="hhInviteOut"></div>`;
    $('#hhInvitePreset').onchange = () => { $('#hhInviteFood').checked = PRESETS[$('#hhInvitePreset').value].food !== 'off'; };
    $('#hhAddRoommate').onclick = () => once($('#hhAddRoommate'), async () => {
      try {
        const base = PRESETS[$('#hhInvitePreset').value] || PRESETS['bills-only'];
        const food = $('#hhInviteFood').checked ? (base.food === 'off' ? 'view' : base.food) : 'off';
        const code = await waiting(store.createInvite(hid, { ...base, food }));
        const link = location.origin + location.pathname + '?join=' + hid + '.' + code;
        $('#hhInviteOut').innerHTML = `<div class="hh-invite"><input id="hhInviteLink" readonly value="${esc(link)}" aria-label="Invite link"><button class="hh-btn small" id="hhCopy" type="button">Copy</button></div><p class="hh-note">Single-use link, valid for 48 hours. Send it only to the person you are inviting.</p>`;
        $('#hhCopy').onclick = async () => { try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch (e) { $('#hhInviteLink').select(); toast('Press Ctrl+C to copy'); } };
      } catch (e) { $('#hhMemberErr').textContent = errText(e); }
    });
  }
}

// ---------- owner Settings screen ----------
let appSetTab = 'menus', appSetSig = null, appSetMonth = '';
const appSetRoot = document.getElementById('appSettings');
// carry: keep what was typed but not saved (the month was changed).
function paintAppSettings(force, carry) {
  if (!appSetRoot) return;
  if (!snap || !iAmOwner()) { appSetRoot.innerHTML = ''; appSetSig = null; return; }
  const month = appSetMonth || curMonth();
  const sig = hid + '|' + month + '|' + JSON.stringify(snap.app);
  if (!force && sig === appSetSig) return;
  const app = snap.app;
  const old = appSetRoot.querySelector('#asFields');
  const same = !!old && old.dataset.hid === hid;
  // Someone is typing: keep their entries. Saving then reports the conflict instead of overwriting.
  if (!force && same && old.dataset.dirty) {
    $$('[data-menu]', appSetRoot).forEach(box => { if (!box.disabled) box.checked = menuOn(app, box.dataset.menu); });
    return;
  }
  const typed = carry && same ? $$('input[data-changed]', old).map(i => [i.closest('fieldset').dataset.key, i.dataset.part, i.value]) : [];
  const basedOn = typed.length ? old.dataset.version : String(app.version || 0);
  appSetSig = sig;
  const value = f => { const v = amountFor(app, month, f.key); return ((v === null ? f.def : v) / 100).toString(); };
  keepFocus(appSetRoot, () => { appSetRoot.innerHTML = `<div class="hh-tabs" role="tablist" aria-label="Settings section">
      <button class="hh-tab" role="tab" type="button" data-as="menus" aria-selected="${appSetTab === 'menus'}">Menus</button>
      <button class="hh-tab" role="tab" type="button" data-as="fields" aria-selected="${appSetTab === 'fields'}">Fields and amounts</button></div>
    <div class="hh-card" id="asMenus" ${appSetTab === 'menus' ? '' : 'hidden'}><p class="hh-note">Switching a menu off hides it for everyone and blocks new entries. Nothing is deleted. Home, Household and Settings stay on.</p>
      ${MENUS.map(([id, name]) => `<label class="as-row"><span>${esc(name)}</span><input type="checkbox" role="switch" data-menu="${id}" ${menuOn(app, id) ? 'checked' : ''}></label>`).join('')}
      <div class="hh-err" id="asMenuErr" role="alert"></div></div>
    <form class="hh-card" id="asFields" novalidate ${appSetTab === 'fields' ? '' : 'hidden'}>
      <p class="hh-note">Every member of the household can read these names and amounts, including people a section is hidden from.</p>
      <div class="hh-field"><label for="asMonth">Amounts apply from</label><input type="month" id="asMonth" value="${esc(month)}"></div>
      ${FIELDS.map(f => `<fieldset class="as-field" data-key="${f.key}"><legend>${esc(f.label)} <span class="hh-note">(${esc(f.unit)})</span></legend>
        <label>Name<input data-part="name" maxlength="40" value="${esc(labelFor(app, f.key) || f.label)}"></label>
        <label>Amount<input data-part="amount" inputmode="decimal" autocomplete="off" value="${value(f)}"></label>
        <button class="hh-btn ghost small" type="button" data-reset="${f.key}" aria-label="Reset ${esc(f.label)}">Reset</button></fieldset>`).join('')}
      <div class="hh-err" id="asErr" role="alert"></div><button class="hh-btn" id="asSave" type="submit">Save</button> <span class="hh-note" id="asMsg" role="status"></span></form>`; });
  // Switching sections only shows and hides, so typed values stay where they are.
  $$('[data-as]', appSetRoot).forEach(b => { b.onclick = () => {
    appSetTab = b.dataset.as;
    $$('[data-as]', appSetRoot).forEach(x => x.setAttribute('aria-selected', String(x === b)));
    $('#asMenus', appSetRoot).hidden = appSetTab !== 'menus'; $('#asFields', appSetRoot).hidden = appSetTab !== 'fields';
  }; });
  const form = $('#asFields', appSetRoot);
  form.dataset.hid = hid; form.dataset.version = basedOn;
  $$('[data-menu]', appSetRoot).forEach(box => { box.onchange = async () => {
    const name = MENUS.find(m => m[0] === box.dataset.menu)[1];
    const hadFocus = document.activeElement === box;
    box.disabled = true;
    try {
      await waiting(store.setMenuEnabled(hid, box.dataset.menu, box.checked));
      toast(name + (box.checked ? ' switched on' : ' switched off'));
      // This switch is a settings change of our own: a form being filled in is not out of date because of it.
      if (form.isConnected) form.dataset.version = String(Number(form.dataset.version) + 1);
    } catch (e) { box.checked = !box.checked; const err = $('#asMenuErr', appSetRoot); if (err) err.textContent = errText(e); }
    box.disabled = false;
    if (hadFocus) refocus($('[data-menu=' + box.dataset.menu + ']', appSetRoot));
  }; });
  const touched = () => { form.dataset.dirty = '1'; $('#asMsg', form).textContent = ''; };
  $$('input[data-part]', form).forEach(i => { i.oninput = () => { i.dataset.changed = '1'; touched(); }; });
  $$('[data-reset]', form).forEach(b => { b.onclick = () => {
    const f = FIELDS.find(x => x.key === b.dataset.reset); const box = b.closest('fieldset');
    const name = $('[data-part=name]', box), amount = $('[data-part=amount]', box);
    name.value = f.label; name.dataset.changed = '1'; amount.value = String(f.def / 100); amount.dataset.changed = '1'; touched();
  }; });
  typed.forEach(([key, part, v]) => { const i = $(`fieldset[data-key="${key}"] [data-part=${part}]`, form); i.value = v; i.dataset.changed = '1'; form.dataset.dirty = '1'; });
  $('#asMonth', form).onchange = e => { appSetMonth = e.target.value; paintAppSettings(true, true); };
  form.onsubmit = ev => {
    ev.preventDefault();
    const btn = $('#asSave', form), hadFocus = document.activeElement === btn;
    once(btn, async () => {
      const err = $('#asErr', form); err.textContent = '';
      try {
        const names = {}; const amounts = {};
        $$('fieldset[data-key]', form).forEach(box => {
          names[box.dataset.key] = $('[data-part=name]', box).value;
          const a = $('[data-part=amount]', box); if (a.dataset.changed) amounts[box.dataset.key] = parseRupees(a.value, box.dataset.key);
        });
        await waiting(store.saveFields(hid, $('#asMonth', form).value, names, amounts, Number(form.dataset.version)));
        delete form.dataset.dirty; appSetSig = null; paintAppSettings(true);
        const msg = $('#asMsg', appSetRoot); if (msg) msg.textContent = 'Saved';
      } catch (e) {
        err.textContent = errText(e);
        if (e && e.code === 'conflict') { delete form.dataset.dirty; appSetSig = null; paintAppSettings(true); const now = $('#asErr', appSetRoot); if (now) now.textContent = 'Settings changed on another device. They have been reloaded; please enter your change again.'; }
      }
    }).then(() => { if (hadFocus) refocus($('#asSave', appSetRoot)); });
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
  // Keep who is ticked, and tick anyone who just joined or was just given Food access, so they are included by default.
  const activeIds = activeMembers().map(m => m.uid), sharers = foodSharers();
  const keep = checkedIds($('#fPeople')).filter(id => activeIds.includes(id) && (sharers.includes(id) || !lastSharers.includes(id)));  // never keep a roommate who left or lost access
  const joined = splitRule() === 'payer' ? [] : sharers.filter(id => !lastSharers.includes(id));
  const sel = keep.length || lastSharers.length ? [...new Set([...keep, ...joined])] : null;
  const payer = $('#fPaidBy').value;
  fillPeople($('#fPeople'), $('#fPaidBy'), sel, activeIds.includes(payer) ? payer : (user && user.uid), typedWeights($('#fPeople')), true);
}
function resetFoodForm() {
  editing = null;
  const m = curMonth(); const t = todayKey();
  $('#fDate').min = m + '-01'; $('#fDate').max = m + '-31';
  $('#fDate').value = t.slice(0, 7) === m ? t : m + '-01';
  $('#fAmount').value = ''; $('#fNote').value = ''; $('#fErr').textContent = '';
  fillPeople($('#fPeople'), $('#fPaidBy'), null, user && user.uid, undefined, true);
  $('#fSave').textContent = 'Add food expense'; $('#fCancel').hidden = true;
}
function paintFood() {
  const items = foodItems();
  if (!$('#fDate').value && !editing) resetFoodForm();   // an empty date box while editing is the person retyping it
  const total = items.reduce((a, f) => a + f.amountPaise, 0);
  $('#foodTotal').textContent = fmt(total);
  const canEdit = f => user && lvl('food') === 'edit' && (f.createdBy === user.uid || iAmOwner());
  const list = $('#foodList');
  keepFocus(list, () => { list.innerHTML = items.length ? items.map(f =>
    `<li><span><strong>${esc(f.note || 'Food')}</strong><br><span class="meta">${esc(f.date)} &middot; paid by ${esc(nameOf(f.paidBy))} &middot; split ${f.participants.length} way${f.participants.length === 1 ? '' : 's'}${f.weights ? ' (weighted)' : ''}</span></span>
      <span><strong>${fmt(f.amountPaise)}</strong></span>
      ${canEdit(f) ? `<span class="actions"><button class="hh-btn ghost small" data-edit="${esc(f.id)}" type="button">Edit</button><button class="hh-btn danger small" data-del="${esc(f.id)}" type="button">Delete</button></span>` : ''}</li>`).join('')
    : '<li class="meta">No food expenses this month yet.</li>'; });
  $$('[data-edit]').forEach(b => { b.onclick = () => startEdit(b.dataset.edit); });
  $$('[data-del]').forEach(b => { b.onclick = () => deleteFood(b.dataset.del); });
  const led = ledger(items.map(f => ({ amountPaise: f.amountPaise, paidBy: f.paidBy, participants: f.participants, weights: f.weights })));
  $('#foodSummary').innerHTML = ledgerTable('Food: who paid and who owes', led);
}
function ledgerTable(title, led) {
  const ids = Object.keys(led).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  if (!ids.length) return '';
  return `<table class="hh-table"><caption style="text-align:left;font-weight:700;padding-top:10px">${esc(title)}</caption><thead><tr><th>Person</th><th>Paid</th><th>Share</th><th>Balance</th></tr></thead><tbody>${ids.map(id =>
    `<tr><td>${esc(nameOf(id))}</td><td data-label="Paid">${fmt(led[id].paid)}</td><td data-label="Share">${fmt(led[id].share)}</td><td data-label="Balance" class="${led[id].balance >= 0 ? 'hh-pos' : 'hh-neg'}">${led[id].balance >= 0 ? 'gets back ' : 'owes '}${fmt(Math.abs(led[id].balance))}</td></tr>`).join('')}</tbody></table>`;
}
function startEdit(id) {
  const f = snap.food.find(x => x.id === id); if (!f) return;
  editing = { id, version: f.version };
  $('#fDate').value = f.date; $('#fAmount').value = (f.amountPaise / 100).toFixed(2); $('#fNote').value = f.note || '';
  fillPeople($('#fPeople'), $('#fPaidBy'), f.participants, f.paidBy, f.weights, true);
  $('#fSave').textContent = 'Update food expense'; $('#fCancel').hidden = false; $('#fErr').textContent = '';
  $('#fAmount').focus();
}
async function saveFood() {
  if (saving.food) return; const err = $('#fErr'); err.textContent = '';
  const amountPaise = toPaise($('#fAmount').value);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) { err.textContent = 'Enter an amount greater than zero, like 120 or 85.50.'; return; }
  if (($('#fDate').value || '').slice(0, 7) !== curMonth()) { err.textContent = 'Pick a date inside ' + curMonth() + ', the month you are viewing. Change the month above to add to another month.'; return; }
  const bad = badWeight($('#fPeople'));
  if (bad) { err.textContent = WEIGHT_MSG; bad.focus(); return; }
  const entry = { date: $('#fDate').value, amountPaise, paidBy: $('#fPaidBy').value, participants: checkedIds($('#fPeople')), weights: weightsOf($('#fPeople')), note: $('#fNote').value };
  const form = $('#foodForm'), edit = editing, typed = $('#fAmount').value, typedNote = $('#fNote').value;
  const hadFocus = document.activeElement === $('#fSave');
  // Clear the form only if it still holds what was just saved: not if another entry has been loaded or typed meanwhile.
  const clear = () => { if ($('#foodForm') === form && editing === edit && (edit || ($('#fAmount').value === typed && $('#fNote').value === typedNote))) resetFoodForm(); };
  saving.food = true; paintLock();
  try {
    lastOwnWrite = Date.now();
    if (edit) { await waiting(store.updateFood(hid, edit.id, edit.version, entry)); clear(); toast('Food expense updated'); }
    else {
      const write = store.addFood(hid, entry), me = user.uid;
      if (await settleOrQueue(write) === 'queued') {
        // It is already saved on this device. A later refusal still has to reach the person, wherever they are by then.
        write.catch(e => { if (user && user.uid === me) globalNotice(`Could not save ${fmt(amountPaise)} dated ${entry.date}: ${errText(e)}`, 20000); });
        toast('Saved on this device. It will sync when the connection allows.');
      } else toast('Food expense added');
      clear();
    }
  } catch (e) {
    if ($('#foodForm') !== form) globalNotice(errText(e), 15000);
    else {
      // The entry changed elsewhere: leave edit mode completely, or the next press would add a copy of it.
      if (e && e.code === 'conflict' && editing === edit) resetFoodForm();
      err.textContent = errText(e);
    }
  } finally {
    saving.food = false; paintLock();
    if (hadFocus) refocus($('#fSave'));
  }
}
async function deleteFood(id) {
  const f = snap.food.find(x => x.id === id); if (!f) return;
  if (!confirm('Delete this food expense? It will disappear for everyone.')) return;
  try { lastOwnWrite = Date.now(); await waiting(store.deleteFood(hid, id, f.version)); toast('Deleted'); }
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
  if (badWeight(f('people'))) f('shares').innerHTML = `<li><span>${WEIGHT_MSG}</span></li>`;
  else {
    const shares = Number.isInteger(amount) && base.participants.length ? splitPaise(amount, base.participants, base.weights || {}) : {};
    f('shares').innerHTML = Object.keys(shares).sort((a, b) => nameOf(a).localeCompare(nameOf(b))).map(id => `<li><span>${esc(nameOf(id))}</span><strong>${fmt(shares[id])}</strong></li>`).join('');
  }
  if (cat === 'electricity') {
    const prev = billDoc('electricity', prevMonthKey(curMonth()));
    const cmp = f('compare');
    if (prev && Number.isInteger(amount) && prev.totalPaise > 0) {
      const diff = amount - prev.totalPaise; const pct = Math.abs(diff) / prev.totalPaise * 100;
      cmp.innerHTML = diff === 0 ? '<span class="hh-badge">Same as last month</span>' : `<span class="hh-badge ${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '↑' : '↓'} ${fmt(Math.abs(diff))} (${pct.toFixed(2)}%) vs last month ${fmt(prev.totalPaise)}</span>`;
    } else cmp.innerHTML = '';
  }
}
// What the starting values of an unsaved card come from. When it changes, the card is filled again.
const cardSig = cat => JSON.stringify([snap.app.rates, snap.household.settings, cat === 'electricity' ? (billDoc(cat, prevMonthKey(curMonth())) || {}).currReading : null]);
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
    delete f('prev').dataset.touched;
    f('curr').value = doc ? doc.currReading : '';
    f('rate').value = rupeesInput(doc ? doc.ratePaise : std('electricityRate', (snap.household.settings && snap.household.settings.electricityRatePaise) || DEFAULTS.electricityRatePaise));
  } else { f('quarter').value = rupeesInput(doc ? doc.quarterPaise : std('actQuarter', DEFAULTS.actQuarterPaise)); f('cycle').value = doc ? doc.cycleMonths : ((snap.household.settings && snap.household.settings.actCycleMonths) || DEFAULTS.actCycleMonths); }
  const meta = f('meta');
  meta.textContent = doc ? 'Saved by ' + nameOf(doc.updatedBy) + ' · ' + timeAgo(doc.updatedAt) : 'Not saved yet for this month (showing defaults).';
  f('banner').hidden = true; f('err').textContent = '';
  card.dataset.ver = String(doc ? doc.version : 0); card.dataset.month = curMonth(); card.dataset.cfg = cardSig(cat);
  dirty[cat] = false; previewCard(cat);
}
// When the roommate list changes: refresh a card's people controls without losing unsaved edits.
function refreshCardPeople(cat) {
  const card = $('.hh-bill[data-cat="' + cat + '"]'); if (!card || card.dataset.ver === undefined) return;
  const doc = billDoc(cat);
  if (!dirty[cat]) { fillCard(cat, doc); return; }
  const people = $('[data-f=people]', card), paid = $('[data-f=paid]', card);
  const active = activeMembers().map(m => m.uid);
  const ticked = checkedIds(people).filter(id => active.includes(id) || (doc && doc.participants.includes(id)));
  const payer = active.includes(paid.value) || (doc && paid.value === doc.paidBy) ? paid.value : user && user.uid;
  fillPeople(people, paid, ticked, payer, typedWeights(people)); previewCard(cat);
}
function syncBillCard(cat) {
  const card = $(`.hh-bill[data-cat="${cat}"]`); if (!card) return;
  const doc = billDoc(cat); const ver = String(doc ? doc.version : 0);
  if (card.dataset.ver === undefined || card.dataset.month !== curMonth()) { dirty[cat] = false; fillCard(cat, doc); return; }
  if (!doc && !dirty[cat] && card.dataset.cfg !== cardSig(cat)) { fillCard(cat, doc); return; }
  if (!doc && dirty[cat] && cat === 'electricity') {   // last month's reading arrived after typing started
    const prev = $('[data-f=prev]', card), last = billDoc(cat, prevMonthKey(curMonth()));
    if (last && !prev.value && !prev.dataset.touched) prev.value = last.currReading;
  }
  if (card.dataset.ver === ver) {
    if (doc) $('[data-f=meta]', card).textContent = 'Saved by ' + nameOf(doc.updatedBy) + ' · ' + timeAgo(doc.updatedAt);
    previewCard(cat);   // the currency format or last month's total may have changed
    return;
  }
  if (saving[cat]) return;   // our own save coming back
  if (!dirty[cat]) { fillCard(cat, doc); return; }
  previewCard(cat);
  const b = $('[data-f=banner]', card);
  if (!b.hidden && b.dataset.ver === ver) return;   // already offered: rebuilding it would drop the keyboard focus
  b.hidden = false; b.dataset.ver = ver;
  b.innerHTML = esc(doc ? nameOf(doc.updatedBy) : 'Someone') + ' saved a newer version. Your unsaved edits are still here. <button class="hh-btn ghost small" type="button" data-load>Load latest</button>';
  $('[data-load]', b).onclick = () => fillCard(cat, billDoc(cat));
}
async function saveBill(cat) {
  if (saving[cat]) return;
  const { card, f, data } = readCard(cat); const err = f('err'); err.textContent = '';
  const bad = badWeight(f('people'));
  if (bad) { err.textContent = WEIGHT_MSG; bad.focus(); return; }
  if (!data) { err.textContent = cat === 'electricity' ? 'Enter both meter readings (current must not be lower than previous) and a rate.' : 'Enter a valid amount.'; return; }
  if (!data.participants.length) { err.textContent = 'Choose at least one person to split with.'; return; }
  const month = curMonth(), expected = Number(card.dataset.ver || 0), hadFocus = document.activeElement === f('save');
  const here = () => card.isConnected && curMonth() === month;
  saving[cat] = true; paintLock();
  try {
    lastOwnWrite = Date.now();
    await waiting(store.saveBill(hid, month, cat, data, expected));
    saving[cat] = false;
    if (here()) {
      if (JSON.stringify(readCard(cat).data) === JSON.stringify(data)) { dirty[cat] = false; syncBillCard(cat); }
      else card.dataset.ver = String(expected + 1);   // more was typed while saving: keep it, on top of what was saved
    }
    toast(LABELS[cat] + ' saved');
  } catch (e) {
    saving[cat] = false;
    if (!here()) globalNotice(LABELS[cat] + ' for ' + month + ' was not saved: ' + errText(e), 15000);
    else {
      if (e && e.code === 'conflict') { dirty[cat] = false; fillCard(cat, billDoc(cat)); }
      err.textContent = errText(e);
    }
  } finally {
    saving[cat] = false; paintLock();
    if (hadFocus) refocus(f('save'));
  }
}
function billItems(cats = CATEGORIES) {
  return cats.map(cat => { const d = billDoc(cat); return d ? { amountPaise: billAmountPaise(cat, d), paidBy: d.paidBy, participants: d.participants, weights: d.weights } : null; }).filter(Boolean);
}
function paintBillsTotal() { $('#billsTotal').textContent = fmt(billItems(visibleBills()).reduce((a, i) => a + i.amountPaise, 0)); }

// ---------- settle up ----------
function paintSettle() {
  // Who owes whom is what was recorded and this person may see. Switching a menu off must not change it.
  const sees = module => levelOf(meMember(), module, iAmOwner()) !== 'off';
  const showFood = sees('food');
  const food = showFood ? ledger(foodItems().map(f => ({ amountPaise: f.amountPaise, paidBy: f.paidBy, participants: f.participants, weights: f.weights }))) : {};
  const bills = ledger(billItems());
  const both = mergeLedgers(food, bills);
  const steps = suggestSettlements(both);
  const off = showFood && !menuOn(snap.app, 'food') && foodItems().length ? ['Food'] : [];
  CATEGORIES.forEach(c => { const m = moduleOfBill(c); if (billDoc(c) && sees(m) && !menuOn(snap.app, menuOfModule(m))) off.push(LABELS[c].split(' (')[0]); });
  $('#panel-settle').innerHTML = `<div class="hh-panel-title"><h4>Settle up for ${esc(curMonth())}</h4></div>
    <div class="hh-card"><h4>Who pays whom</h4>${steps.length ? '<ul class="hh-list">' + steps.map(s => `<li><span>${esc(nameOf(s.from))} pays ${esc(nameOf(s.to))}</span><strong>${fmt(s.amountPaise)}</strong></li>`).join('') + '</ul>' : '<p class="meta">Everyone is settled for this month.</p>'}</div>
    <div class="hh-card" style="margin-top:12px">${showFood ? (ledgerTable('Food only', food) || '<p class="meta">No food expenses.</p>') : ''}${ledgerTable('Home bills only', bills) || ''}${showFood ? ledgerTable('Combined', both) : ''}</div>
    ${off.length ? `<p class="hh-note">Includes ${esc(off.join(', '))}, switched off in Settings: what was recorded is still owed.</p>` : ''}
    <p class="hh-note">${showFood ? 'Food and home bills are split separately, then added together for the final position.' : 'Only the home bills you can see are included.'}</p>`;
}

// ---------- change notices from other devices ----------
function announce(prev, next) {
  if (!prev || !user) return;
  const name = uid => { const m = next.members.find(x => x.uid === uid); return m ? m.displayName : 'Someone'; };
  const pm = prev.members.find(x => x.uid === user.uid), nm = next.members.find(x => x.uid === user.uid);
  if (pm && nm && next.household.ownerUid !== user.uid && JSON.stringify(normalizeModules(pm.modules)) !== JSON.stringify(normalizeModules(nm.modules))) {
    globalNotice('The owner changed your access. Your menu has been updated.');
    if (store.mode === 'firebase') quietUntil = Date.now() + 1500;   // newly allowed entries arrive next: they are not additions
    return;
  }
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

// Change notices compare two complete views. A live store delivers its first one in pieces, which are not changes.
// A store may say so itself (ready: false); otherwise the first few seconds of a live subscription stay quiet.
function noticeChanges(s) {
  if (s.ready === false) return;
  const prev = seen; seen = s;
  if (s.ready === undefined && Date.now() < quietUntil) { quietUntil = Math.max(quietUntil, Date.now() + 1500); return; }
  announce(prev, s);
}

// ---------- subscriptions and lifecycle ----------
function unsubscribe() { subGen++; if (unsub) unsub(); unsub = null; }
function startSubscription() {
  unsubscribe();
  const gen = subGen;
  const monthChanged = subMonth !== null && subMonth !== curMonth();
  subMonth = curMonth(); lastSig = ''; accessSig = null;
  if (monthChanged && screen === 'household' && $('#fDate')) resetFoodForm();
  CATEGORIES.forEach(c => { dirty[c] = false; });
  seen = null; quietUntil = store.mode === 'firebase' ? Date.now() + 3000 : 0;
  const off = store.subscribe(hid, [subMonth, prevMonthKey(subMonth)], s => {
    if (gen !== subGen) return;
    if (!s) { lostHousehold(gen); return; }
    snap = s; noticeChanges(s);
    if (screen === 'household') update();
    else if (!setupOpen) setScreen('household');
    else applyScreens();
  }, s => { if (gen === subGen) { status = s; paintStatus(); } });
  if (gen !== subGen) off(); else unsub = off;
  if (store.getMyHouseholdsDetailed) store.getMyHouseholdsDetailed().then(l => { if (gen !== subGen) return; myHouseholds = l; paintSwitch(); }).catch(() => {});
}
// The store can no longer show this household: the person left or was removed. Check before saying so, because a live
// store can also report this when something could merely not be read.
async function lostHousehold(gen) {
  await null;
  if (gen !== subGen || deletingAccount) return;
  const gone = hid, msg = 'You are no longer a member of that household.';
  let list = null;
  if (store.getMyHouseholdsDetailed && !(store.mode === 'firebase' && navigator.onLine === false)) {
    try { list = await store.getMyHouseholdsDetailed(); } catch (e) { console.warn(e); }
  }
  if (gen !== subGen) return;
  if (!list || list.some(h => h.id === gone)) {   // still a member, or cannot tell: keep listening
    if (screen === 'loading') setTimeout(() => { if (gen === subGen && screen === 'loading') setScreen('error'); }, list ? 8000 : 0);
    return;
  }
  unsubscribe();
  const now = subGen;
  snap = null; seen = null; hid = null; myHouseholds = list; applyScreens();
  let other = list[0] || null;
  if (other) {
    try { await store.setActiveHousehold(other.id); } catch (e) { console.warn(e); other = null; }
    if (now !== subGen) return;
  }
  if (setupOpen && screen === 'setup') {   // adding a household: keep what has been typed
    const e = $('#hhErr'); if (e) e.textContent = msg;
    if (other) hid = other.id;
    else { setupOpen = false; const b = $('#hhBack'); if (b) b.remove(); }
  } else if (other) {
    hid = other.id; setupOpen = false; setScreen('loading'); startSubscription();
    globalNotice(msg + ' Showing ' + other.name + '.', 10000);
  } else {
    setupOpen = false; setScreen('setup'); const e = $('#hhErr'); if (e) e.textContent = msg;
  }
}
async function afterAuth() {
  const run = ++authRun;
  unsubscribe();
  snap = null; seen = null; editing = null; setupOpen = false; status = ''; myHouseholds = [];
  if (!user) {
    hid = null; toastEl.hidden = true;
    const n = document.getElementById('accessNotice'); if (n) n.hidden = true;
    applyScreens(); setScreen('signin'); return;
  }
  setScreen('loading');
  let mine = null, failed = null;
  try { mine = await store.getMyHouseholdId(); } catch (e) { failed = e; }
  if (run !== authRun) return;
  hid = mine;
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
  if (pending) {
    // The account may still point at a household the person was removed from, so ask whether they are a member now.
    let member = pending.hid === hid;
    if (!failed && store.getMyHouseholdsDetailed) { try { member = (await store.getMyHouseholdsDetailed()).some(h => h.id === pending.hid); } catch (e) { console.warn(e); } }
    if (run !== authRun) return;
    if (!member) { setScreen('join'); return; }
    sessionStorage.removeItem(PENDING_KEY);
    if (pending.hid !== hid) {
      try { await store.setActiveHousehold(pending.hid); hid = pending.hid; } catch (e) { console.warn(e); }
      if (run !== authRun) return;
    }
  }
  if (hid) startSubscription();
  else if (failed) { setScreen('error'); $('#hhErr').textContent = errText(failed); }
  else setScreen('setup');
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
  startPersonalSync(store);                          // after meals-sync, which records whose device this is
  window.addEventListener('personal-change', paintLabels);
  new MutationObserver(() => { if (unsub && hid && subMonth !== curMonth()) startSubscription(); }).observe(document.getElementById('monthTitle'), { childList: true, characterData: true, subtree: true });
})();
