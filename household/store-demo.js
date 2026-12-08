// Demo store: same interface as the Firebase store, but data lives in this browser's localStorage.
// Each browser TAB acts as a separate signed-in person (identity is kept in sessionStorage), and the
// "storage" event pushes changes to the other tabs, so you can try the whole flow with no setup.
// It enforces the same membership and version rules as firestore.rules. It is NOT shared between devices.
import { ConflictError, PermissionError, ValidationError, cleanFood, cleanBill, cleanName, isMonth } from './validate.js';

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

    async createHousehold(name) {
      need(); const hname = cleanName(name, 'Household name');
      const db = load(); const hid = 'h_' + rid(10);
      db.households[hid] = {
        id: hid, name: hname, ownerUid: user.uid, settings: { electricityRatePaise: 800, actCycleMonths: 3 },
        members: { [user.uid]: { uid: user.uid, displayName: user.displayName, role: 'owner', status: 'active', joinedMonth: monthNow() } },
        invites: {}, food: {}, bills: {}, audit: [],
      };
      db.users[user.uid] = hid; audit(db.households[hid], 'household.create', hname);
      save(db); notify(); return hid;
    },

    async createInvite(hid) {
      const db = load(); const h = requireMember(db, hid);
      if (h.ownerUid !== user.uid) throw new PermissionError('Only the household owner can invite roommates.');
      const code = rid(24);
      h.invites[code] = { createdBy: user.uid, createdAt: Date.now(), expiresAt: Date.now() + 48 * 3600 * 1000, used: false };
      audit(h, 'invite.create', ''); save(db); return code;
    },

    async joinHousehold(hid, code) {
      need(); const db = load(); const h = hhOf(db, hid);
      const inv = h.invites[code];
      if (!inv || inv.used || inv.expiresAt < Date.now()) throw new PermissionError('This invite is invalid, used or expired. Ask for a new one.');
      const prev = h.members[user.uid];
      if (prev && prev.status === 'active') throw new ValidationError('You are already in this household.');
      inv.used = true; inv.usedBy = user.uid;
      h.members[user.uid] = { uid: user.uid, displayName: user.displayName, role: 'member', status: 'active', joinedMonth: monthNow() };
      db.users[user.uid] = hid; audit(h, 'member.join', user.displayName);
      save(db); notify(); return hid;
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
        const want = new Set(months);
        const bills = {};
        Object.keys(h.bills).forEach(k => { if (want.has(k.split('/')[0])) bills[k] = h.bills[k]; });
        cb({
          household: { id: h.id, name: h.name, ownerUid: h.ownerUid, settings: h.settings },
          members: Object.values(h.members),
          food: Object.entries(h.food).filter(([, f]) => want.has(f.month)).map(([id, f]) => ({ id, ...f })),
          bills,
        });
        onStatus && onStatus('demo');
      };
      const sub = { run }; subs.add(sub); run();
      return () => subs.delete(sub);
    },

    async addFood(hid, entry) {
      const db = load(); const h = requireMember(db, hid);
      const e = cleanFood(entry);
      if (!h.members[e.paidBy] || e.participants.some(p => !h.members[p])) throw new ValidationError('Unknown roommate selected.');
      const id = entry.id || 'f_' + rid(14);
      h.food[id] = { ...e, version: 1, deleted: false, createdBy: user.uid, createdAt: Date.now(), updatedAt: Date.now() };
      audit(h, 'food.add', id); save(db); notify(); return id;
    },
    async updateFood(hid, id, expectedVersion, patch) {
      const db = load(); const h = requireMember(db, hid); const cur = h.food[id];
      if (!cur) throw new ConflictError('This entry no longer exists.');
      if (cur.version !== expectedVersion) throw new ConflictError();
      if (cur.createdBy !== user.uid && h.ownerUid !== user.uid) throw new PermissionError('Only the person who added this (or the owner) can change it.');
      const e = cleanFood({ ...cur, ...patch });
      h.food[id] = { ...cur, ...e, version: cur.version + 1, updatedAt: Date.now() };
      audit(h, 'food.update', id); save(db); notify();
    },
    async deleteFood(hid, id, expectedVersion) {
      const db = load(); const h = requireMember(db, hid); const cur = h.food[id];
      if (!cur) throw new ConflictError('This entry no longer exists.');
      if (cur.version !== expectedVersion) throw new ConflictError();
      if (cur.createdBy !== user.uid && h.ownerUid !== user.uid) throw new PermissionError('Only the person who added this (or the owner) can delete it.');
      h.food[id] = { ...cur, deleted: true, version: cur.version + 1, updatedAt: Date.now() };
      audit(h, 'food.delete', id); save(db); notify();
    },

    async saveBill(hid, month, category, data, expectedVersion) {
      if (!isMonth(month)) throw new ValidationError('Invalid month.');
      const db = load(); const h = requireMember(db, hid);
      const clean = cleanBill(category, data);
      if (!h.members[clean.paidBy] || clean.participants.some(p => !h.members[p])) throw new ValidationError('Unknown roommate selected.');
      const key = month + '/' + category; const cur = h.bills[key];
      if ((cur ? cur.version : 0) !== expectedVersion) throw new ConflictError();
      h.bills[key] = { category, month, ...clean, version: (cur ? cur.version : 0) + 1, updatedBy: user.uid, updatedAt: Date.now() };
      audit(h, 'bill.save', key); save(db); notify();
    },
  };
}
