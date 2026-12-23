// Demo store: same interface as the Firebase store, but data lives in this browser's localStorage.
// Each browser TAB acts as a separate signed-in person (identity is kept in sessionStorage), and the
// "storage" event pushes changes to the other tabs, so you can try the whole flow with no setup.
// It enforces the same membership and version rules as firestore.rules. It is NOT shared between devices.
import { SCHEMA_VERSION } from './version.js';
import { isValidModules, levelOf, moduleOfBill } from './permissions.js';
import { menuOn, menuOfModule, cleanMenu, cleanLabels, cleanAmounts, isMonthKey } from './appsettings.js';
import { ConflictError, PermissionError, ValidationError, cleanFood, cleanBill, cleanName, cleanChoices, cleanFeedback, isMonth } from './validate.js';

const DB_KEY = 'household_demo_db_v1';
const USER_KEY = 'household_demo_user_v1';
const monthNow = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const rid = (n = 12) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');

function load() {
  try { const d = JSON.parse(localStorage.getItem(DB_KEY)); if (d && d.households && d.users) return d; } catch (e) { /* fall through */ }
  return { households: {}, users: {} };
}
const save = db => localStorage.setItem(DB_KEY, JSON.stringify(db));

export function createDemoStore() {
  const authListeners = new Set();
  const subs = new Set();
  let user = null;
  try { user = JSON.parse(sessionStorage.getItem(USER_KEY)); } catch (e) { user = null; }

  const notify = () => subs.forEach(s => s.run());
  window.addEventListener('storage', ev => { if (ev.key === DB_KEY) notify(); });

  const need = () => { if (!user) throw new PermissionError('Sign in first.'); return user; };
  const hhOf = (db, hid) => { const h = db.households[hid]; if (!h) throw new PermissionError('Household not found.'); return h; };
  const requireMember = (db, hid) => {
    const h = hhOf(db, hid); const m = h.members[need().uid];
    if (!m || m.status !== 'active') throw new PermissionError('You are not an active member of this household.');
    return h;
  };
  const audit = (h, action, detail) => h.audit.push({ at: Date.now(), actor: user.uid, action, detail });
  // Same access rules as firestore.rules: the owner has everything; a tenant gets what the owner set (default: bills yes, food no).
  const level = (h, m) => levelOf(h.members[user.uid], m, h.ownerUid === user.uid);
  const requireLevel = (h, m, need) => {
    if (need === 'edit' && !menuOn(h.app, menuOfModule(m))) throw new PermissionError('The owner has switched this menu off.');
    const l = level(h, m);
    if (l === 'off' || (need === 'edit' && l !== 'edit')) throw new PermissionError(l === 'off' ? 'The owner has not given you access to this.' : 'You can view this but not change it.');
  };

  return {
    mode: 'demo',
    label: 'Demo mode: data stays in this browser; open a second tab to act as another roommate.',
    getUser: () => user,
    onAuthChange(cb) { authListeners.add(cb); cb(user); return () => authListeners.delete(cb); },
    async signIn(displayName) {
      const name = cleanName(displayName, 'Your name');
      // Same name -> same person, so signing out and back in keeps your membership.
      let names = {}; try { names = JSON.parse(localStorage.getItem('household_demo_names') || '{}'); } catch (e) { names = {}; }
      const key = name.toLowerCase();
      if (!names[key]) { names[key] = 'u_' + rid(10); localStorage.setItem('household_demo_names', JSON.stringify(names)); }
      user = { uid: names[key], displayName: name };
      sessionStorage.setItem(USER_KEY, JSON.stringify(user));
      authListeners.forEach(f => f(user));
    },
    async signOut() { user = null; sessionStorage.removeItem(USER_KEY); authListeners.forEach(f => f(null)); },

    async getMyHouseholdId() { const db = load(); return need() && db.users[user.uid] || null; },
    async getMyHouseholds() {
      need(); const db = load(); const out = [];
      Object.values(db.households).forEach(h => { const m = h.members[user.uid]; if (m && m.status === 'active') out.push(h.id); });
      const active = db.users[user.uid]; return active && out.includes(active) ? [active, ...out.filter(x => x !== active)] : out;
    },
    async setActiveHousehold(hid) {
      need(); const db = load();
      if (!(await this.getMyHouseholds()).includes(hid)) throw new PermissionError('You are not in that household.');
      db.users[user.uid] = hid; save(db); notify(); return hid;
    },
    async migrateHousehold(hid) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can upgrade the household.');
      let n = 0;
      Object.values(h.food).forEach(f => { if (f.householdId !== hid) { f.householdId = hid; n++; } });
      Object.values(h.bills).forEach(b => { if (b.householdId !== hid) { b.householdId = hid; n++; } });
      h.schemaVersion = SCHEMA_VERSION; save(db); notify(); return n;
    },

    async createHousehold(name) {
      need(); const hname = cleanName(name, 'Household name');
      const db = load(); const hid = 'h_' + rid(10);
      db.households[hid] = {
        id: hid, name: hname, ownerUid: user.uid, schemaVersion: SCHEMA_VERSION, settings: { electricityRatePaise: 800, actCycleMonths: 3, internetProvider: 'ACT Fibre', currency: 'INR', locale: 'en-IN', defaultSplit: 'everyone' },
        members: { [user.uid]: { uid: user.uid, displayName: user.displayName, role: 'owner', status: 'active', joinedMonth: monthNow() } },
        invites: {}, food: {}, bills: {}, audit: [], locks: {},
      };
      db.users[user.uid] = hid; audit(db.households[hid], 'household.create', hname);
      save(db); notify(); return hid;
    },

    async createInvite(hid, modules) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the household owner can invite roommates.');
      if (modules !== undefined && !isValidModules(modules)) throw new ValidationError('Invalid access settings.');
      const code = rid(24);
      h.invites[code] = { householdId: hid, createdBy: user.uid, createdAt: Date.now(), expiresAt: Date.now() + 48 * 3600 * 1000, used: false, ...(modules ? { modules: { ...modules } } : {}) };
      audit(h, 'invite.create', ''); save(db); return code;
    },
    async setMemberModules(hid, uid, modules) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can change access.');
      if (!isValidModules(modules)) throw new ValidationError('Invalid access settings.');
      if (uid === user.uid) throw new ValidationError('The owner always has full access.');
      const t = h.members[uid]; if (!t || t.status !== 'active' || t.role !== 'member') throw new ValidationError('Choose an active tenant.');
      t.modules = { ...modules }; audit(h, 'access.update', uid); save(db); notify();
    },

    async joinHousehold(hid, code) {
      need(); const db = load(); const h = hhOf(db, hid);
      const inv = h.invites[code];
      if (!inv || inv.used || inv.expiresAt < Date.now()) throw new PermissionError('This invite is invalid, used or expired. Ask for a new one.');
      const prev = h.members[user.uid];
      if (prev && prev.status === 'active') throw new ValidationError('You are already in this household.');
      inv.used = true; inv.usedBy = user.uid;
      h.members[user.uid] = { uid: user.uid, displayName: user.displayName, role: 'member', status: 'active', joinedMonth: monthNow(), ...(inv.modules ? { modules: { ...inv.modules } } : {}) };
      db.users[user.uid] = hid; audit(h, 'member.join', user.displayName);
      save(db); notify(); return hid;
    },

    emailLinkSupported: false,
    async sendEmailLink() { throw new ValidationError('Email sign-in needs live mode (Firebase).'); },
    async completeEmailLink() { return false; },

    async transferOwnership(hid, newOwnerUid) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can hand over the household.');
      const t = h.members[newOwnerUid];
      if (newOwnerUid === user.uid) throw new ValidationError('You already own this household.');
      if (!t || t.status !== 'active') throw new ValidationError('Choose an active member.');
      h.ownerUid = newOwnerUid; t.role = 'owner'; h.members[user.uid].role = 'member';
      audit(h, 'owner.transfer', newOwnerUid); save(db); notify();
    },
    async leaveHousehold(hid) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid === user.uid) throw new ValidationError('Hand the household to another member before you leave.');
      h.members[user.uid].status = 'removed'; audit(h, 'member.leave', user.uid); save(db); notify();
    },
    async sendFeedback(hid, f) {
      need(); const c = cleanFeedback(f); const db = load(); requireMember(db, hid);
      const month = monthNow(); db.feedback = db.feedback || {};
      db.feedback[user.uid + '_' + c.topic + '_' + month] = { householdId: hid, ...c, month, createdBy: user.uid, createdAt: Date.now() };
      save(db);
    },
    async exportMyData() {
      need(); const db = load(); const out = { exportedAt: new Date().toISOString(), uid: user.uid, displayName: user.displayName, households: [], meals: [], feedback: Object.entries(db.feedback || {}).filter(([, x]) => x.createdBy === user.uid).map(([id, x]) => ({ id, ...x })) };
      Object.values(db.households).forEach(h => {
        const m = h.members[user.uid]; if (!m) return;
        out.households.push({ id: h.id, name: h.name, membership: m, foodEntriesYouAdded: Object.entries(h.food).filter(([, f]) => f.createdBy === user.uid).map(([id, f]) => ({ id, ...f })) });
      });
      return out;
    },
    async deleteMyAccount() {
      need(); const db = load();
      for (const h of Object.values(db.households)) {
        const m = h.members[user.uid]; if (!m || m.status !== 'active') continue;
        if (h.ownerUid === user.uid) {
          if (Object.values(h.members).some(x => x.uid !== user.uid && x.status === 'active')) throw new ValidationError('Hand over ownership of your household first.');
          continue;
        }
        m.status = 'removed';
      }
      Object.keys(db.feedback || {}).forEach(k => { if (db.feedback[k].createdBy === user.uid) delete db.feedback[k]; });
      delete db.users[user.uid]; save(db);
      const uid = user.uid; user = null; sessionStorage.removeItem(USER_KEY); authListeners.forEach(f => f(null)); notify(); return uid;
    },

    async getMyHouseholdsDetailed() {
      need(); const db = load();
      const ids = await this.getMyHouseholds();
      return ids.map(id => ({ id, name: db.households[id].name }));
    },
    async setMonthLocked(hid, month, locked) {
      if (!isMonth(month)) throw new ValidationError('Invalid month.');
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can lock a month.');
      h.locks = h.locks || {}; h.locks[month] = !!locked; audit(h, locked ? 'month.lock' : 'month.unlock', month); save(db); notify();
    },
    async updateSettings(hid, p) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can change settings.');
      if (p.name !== undefined) h.name = cleanName(p.name, 'Household name');
      h.settings = h.settings || {};
      Object.assign(h.settings, cleanChoices(p));
      if (p.internetProvider !== undefined) h.settings.internetProvider = cleanName(p.internetProvider, 'Internet provider').slice(0, 40);
      if (p.electricityRatePaise !== undefined) { if (!Number.isInteger(p.electricityRatePaise) || p.electricityRatePaise <= 0) throw new ValidationError('Enter a valid electricity rate.'); h.settings.electricityRatePaise = p.electricityRatePaise; }
      if (p.actCycleMonths !== undefined) { if (!Number.isInteger(p.actCycleMonths) || p.actCycleMonths < 1 || p.actCycleMonths > 12) throw new ValidationError('Billing cycle must be 1 to 12 months.'); h.settings.actCycleMonths = p.actCycleMonths; }
      save(db); notify();
    },

    async setMenuEnabled(hid, menu, on) {
      cleanMenu(menu, on); const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can change settings.');
      const cur = h.app || { version: 0, menus: {}, labels: {} };
      h.app = { ...cur, version: cur.version + 1, menus: { ...cur.menus, [menu]: on } };
      audit(h, 'settings.update', 'menu ' + menu + (on ? ' on' : ' off')); save(db); notify();
    },
    async saveFields(hid, month, labels, amounts, expectedVersion) {
      if (!isMonthKey(month)) throw new ValidationError('Choose the month the amounts start from.');
      const names = cleanLabels(labels); const values = cleanAmounts(amounts);
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can change settings.');
      const cur = h.app || { version: 0, menus: {}, labels: {} };
      if (cur.version !== expectedVersion) throw new ConflictError();
      h.app = { ...cur, version: cur.version + 1, labels: names };
      if (Object.keys(values).length) { h.rates = h.rates || {}; h.rates[month] = { ...h.rates[month], ...values }; }
      audit(h, 'settings.update', 'fields ' + month); save(db); notify();
    },

    async removeMember(hid, uid) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the owner can remove roommates.');
      if (uid === user.uid) throw new ValidationError('The owner cannot remove themselves.');
      if (!h.members[uid]) throw new ValidationError('Unknown member.');
      h.members[uid].status = 'removed'; audit(h, 'member.remove', uid); save(db); notify();
    },

    subscribe(hid, months, cb, onStatus) {
      const run = () => {
        const db = load(); const h = db.households[hid]; const me = user && h && h.members[user.uid];
        if (!h || !me || me.status !== 'active') { cb(null); return; }
        const want = new Set(months); const owner = h.ownerUid === user.uid;
        const lv = m => levelOf(me, m, owner);
        const bills = {};
        Object.keys(h.bills).forEach(k => { const [mo, cat] = k.split('/'); if (want.has(mo) && lv(moduleOfBill(cat)) !== 'off') bills[k] = h.bills[k]; });
        cb({
          household: { id: h.id, name: h.name, ownerUid: h.ownerUid, settings: h.settings },
          members: Object.values(h.members).map(x => ({ ...x })),
          food: lv('food') === 'off' ? [] : Object.entries(h.food).filter(([, f]) => want.has(f.month)).map(([id, f]) => ({ id, ...f })),
          bills, locks: { ...(h.locks || {}) }, unavailable: {},
          app: { version: 0, menus: {}, labels: {}, ...(h.app || {}), rates: { ...(h.rates || {}) } },
        });
        onStatus && onStatus('demo');
      };
      const sub = { run }; subs.add(sub); run();
      return () => subs.delete(sub);
    },

    async addFood(hid, entry) {
      const db = load(); const h = requireMember(db, hid); requireLevel(h, 'food', 'edit');
      const e = cleanFood(entry);
      if (h.locks && h.locks[e.month]) throw new PermissionError('This month is locked.');
      if (!h.members[e.paidBy] || e.participants.some(p => !h.members[p])) throw new ValidationError('Unknown roommate selected.');
      const id = entry.id || 'f_' + rid(14);
      h.food[id] = { ...e, householdId: hid, version: 1, deleted: false, createdBy: user.uid, createdAt: Date.now(), updatedAt: Date.now() };
      audit(h, 'food.add', id); save(db); notify(); return id;
    },
    async updateFood(hid, id, expectedVersion, patch) {
      const db = load(); const h = requireMember(db, hid); requireLevel(h, 'food', 'edit'); const cur = h.food[id];
      if (!cur) throw new ConflictError('This entry no longer exists.');
      if (cur.version !== expectedVersion) throw new ConflictError();
      if (cur.createdBy !== user.uid && h.ownerUid !== user.uid) throw new PermissionError('Only the person who added this (or the owner) can change it.');
      const e = cleanFood({ ...cur, ...patch });
      if (h.locks && (h.locks[cur.month] || h.locks[e.month])) throw new PermissionError('This month is locked.');
      const next = { ...cur, ...e, householdId: hid, version: cur.version + 1, updatedAt: Date.now() };
      if (!e.weights) delete next.weights;
      h.food[id] = next;
      audit(h, 'food.update', id); save(db); notify();
    },
    async deleteFood(hid, id, expectedVersion) {
      const db = load(); const h = requireMember(db, hid); requireLevel(h, 'food', 'edit'); const cur = h.food[id];
      if (!cur) throw new ConflictError('This entry no longer exists.');
      if (cur.version !== expectedVersion) throw new ConflictError();
      if (cur.createdBy !== user.uid && h.ownerUid !== user.uid) throw new PermissionError('Only the person who added this (or the owner) can delete it.');
      if (h.locks && h.locks[cur.month]) throw new PermissionError('This month is locked.');
      h.food[id] = { ...cur, householdId: hid, deleted: true, version: cur.version + 1, updatedAt: Date.now() };
      audit(h, 'food.delete', id); save(db); notify();
    },

    async saveBill(hid, month, category, data, expectedVersion) {
      if (!isMonth(month)) throw new ValidationError('Invalid month.');
      const db = load(); const h = requireMember(db, hid); requireLevel(h, moduleOfBill(category), 'edit');
      const clean = cleanBill(category, data);
      if (!h.members[clean.paidBy] || clean.participants.some(p => !h.members[p])) throw new ValidationError('Unknown roommate selected.');
      if (h.locks && h.locks[month]) throw new PermissionError('This month is locked.');
      const key = month + '/' + category; const cur = h.bills[key];
      if ((cur ? cur.version : 0) !== expectedVersion) throw new ConflictError();
      h.bills[key] = { householdId: hid, category, month, ...clean, version: (cur ? cur.version : 0) + 1, updatedBy: user.uid, updatedAt: Date.now() };
      audit(h, 'bill.save', key); save(db); notify();
    },
  };
}
