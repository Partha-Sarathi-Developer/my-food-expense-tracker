// Firebase store: central storage in Firestore with push updates through live listeners.
// Same interface as store-demo.js. The Firebase SDK is loaded from Google's CDN only when a config is present.
import { SCHEMA_VERSION } from './version.js';
import { MODULES, isValidModules, levelOf, moduleOfBill } from './permissions.js';
import { cleanMenu, cleanLabels, cleanAmounts, isMonthKey } from './appsettings.js';
import { ConflictError, PermissionError, ValidationError, cleanFood, cleanBill, cleanName, cleanChoices, cleanFeedback, isMonth, MAX_WEIGHT } from './validate.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const SIGN_IN_AGAIN = 'For safety, sign out, sign in again, then delete your account right away.';
const monthNow = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const randomCode = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => ALPHABET[b % ALPHABET.length]).join('');
const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : (typeof t === 'number' ? t : Date.now()));

// Map low-level Firestore errors to the app's own error types.
function mapError(e) {
  if (!e || !e.code) return e;
  if (e.code === 'permission-denied') return new PermissionError('Not allowed. Check you are signed in, still a member, and the invite is valid.');
  if (e.code === 'unavailable' || e.code === 'failed-precondition') return new Error('You appear to be offline. Try again when connected.');
  return e;
}

export async function createFirebaseStore(config) {
  const [appMod, authMod, fs] = await Promise.all([
    import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js'),
  ]);
  const app = appMod.initializeApp(config);
  const auth = authMod.getAuth(app);
  // Offline cache shared by all tabs: edits made offline are queued and sent on reconnect.
  const db = fs.initializeFirestore(app, { localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }) });
  const { doc, collection, query, where, onSnapshot, setDoc, getDoc, getDocs, updateDoc, writeBatch, runTransaction, serverTimestamp, Timestamp, arrayUnion } = fs;
  // Test-only hook: automated tests set window.__HH_EMULATOR__ to talk to the local Firebase emulators. Never set in production.
  const emu = typeof window !== 'undefined' ? window.__HH_EMULATOR__ : null;
  if (emu) { fs.connectFirestoreEmulator(db, emu.host, emu.firestorePort); authMod.connectAuthEmulator(auth, 'http://' + emu.host + ':' + emu.authPort, { disableWarnings: true }); }

  let user = null;
  const authListeners = new Set();
  authMod.onAuthStateChanged(auth, u => {
    user = u ? { uid: u.uid, displayName: u.displayName || (u.email ? u.email.split('@')[0] : 'Roommate') } : null;
    authListeners.forEach(f => f(user));
  });
  const need = () => { if (!user) throw new PermissionError('Sign in first.'); return user; };
  // One of your own lists under users/{uid}. Rules older than version 9 refuse these, so nothing can be stored there yet:
  // that must not stop a download or an account deletion.
  const ownDocs = async name => {
    try { return (await getDocs(collection(db, 'users', user.uid, name))).docs; }
    catch (e) { if (e && e.code === 'permission-denied') return []; throw e; }
  };
  const H = hid => doc(db, 'households', hid);
  const auditRef = hid => doc(collection(db, 'households', hid, 'audit'));
  const auditData = (action, detail) => ({ actor: user.uid, action, detail: String(detail || '').slice(0, 200), at: serverTimestamp() });
  // Your own record in a household, or null when you may not read it: the rules show members only to ACTIVE members, so
  // a household you left or were removed from answers "permission-denied". Anything else (offline) is still an error.
  const ownMember = async hid => {
    try { const s = await getDoc(doc(db, 'households', hid, 'members', user.uid)); return s.exists() ? s.data() : null; }
    catch (e) { if (e && e.code === 'permission-denied') return null; throw e; }
  };
  // The rules refuse a write made from an old version before the SDK can retry the transaction, so losing a race looks
  // like "not allowed". Read again: if the document has moved on, say that instead.
  const lostRace = async (err, ref, expectedVersion) => {
    if (err && err.code === 'permission-denied') {
      try { const s = await fs.getDocFromServer(ref); if ((s.exists() ? s.data().version : 0) !== expectedVersion) return new ConflictError(); }
      catch (e) { /* cannot read it: keep the first error */ }
    }
    return mapError(err);
  };

  return {
    mode: 'firebase',
    label: 'Live sync with Firebase.',
    getUser: () => user,
    onAuthChange(cb) { authListeners.add(cb); cb(user); return () => authListeners.delete(cb); },
    async signIn() {
      const provider = new authMod.GoogleAuthProvider();
      try { await authMod.signInWithPopup(auth, provider); }
      catch (e) {
        const code = e && e.code;
        // Closed the window or clicked twice: not an error worth showing.
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
        // Popup blocked (common on phones and in-app browsers). A full-page redirect only works when this page is served
        // from the sign-in domain itself: elsewhere browsers block the storage it needs and the person comes back signed out.
        if (code === 'auth/popup-blocked') {
          if (location.host === config.authDomain) { await authMod.signInWithRedirect(auth, provider); return; }
          throw new Error('The sign-in window was blocked. Allow pop-ups for this site, or open it in your browser rather than inside another app.');
        }
        if (code === 'auth/unauthorized-domain') throw new Error('This website address is not allowed to sign in yet. Ask the owner to add it in Firebase Authentication > Settings > Authorized domains.');
        throw e;
      }
    },
    async signOut() { await authMod.signOut(auth); },

    // Email-link sign-in for roommates without a Google account. Needs "Email link" switched on in Firebase Authentication.
    emailLinkSupported: true,
    async sendEmailLink(email) {
      const e = String(email || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new ValidationError('Enter a valid email address.');
      try {
        await authMod.sendSignInLinkToEmail(auth, e, { url: location.origin + location.pathname, handleCodeInApp: true });
        localStorage.setItem('hh_email_for_signin', e);
      } catch (err) { throw new Error('Could not send the sign-in link. ' + (err && err.code ? '(' + err.code + ')' : '')); }
    },
    // Call on page load: finishes sign-in when the person opens the emailed link. Returns true when it signed someone in.
    async completeEmailLink() {
      if (!authMod.isSignInWithEmailLink(auth, location.href)) return false;
      let e = localStorage.getItem('hh_email_for_signin');
      if (!e) e = (typeof prompt === 'function' && prompt('Confirm your email address to finish signing in')) || '';
      if (!e) throw new ValidationError('Email needed to finish signing in.');
      try { await authMod.signInWithEmailLink(auth, e.trim(), location.href); localStorage.removeItem('hh_email_for_signin'); }
      catch (err) { throw new Error('This sign-in link is invalid or expired. Ask for a new one.'); }
      return true;
    },

    async getMyHouseholdId() {
      need();
      try { const s = await getDoc(doc(db, 'users', user.uid)); return s.exists() ? s.data().householdId || null : null; }
      catch (e) { throw mapError(e); }
    },

    // Every household the signed-in person belongs to (the active one first). A person can be in several, for example after moving.
    async getMyHouseholds() {
      need();
      try {
        const s = await getDoc(doc(db, 'users', user.uid)); if (!s.exists()) return [];
        const d = s.data(); const all = Array.isArray(d.householdIds) ? d.householdIds : [];
        return [...new Set([d.householdId, ...all].filter(Boolean))];
      } catch (e) { throw mapError(e); }
    },
    // Switch the active household. Refused unless it is one you already belong to.
    async setActiveHousehold(hid) {
      need();
      const mine = await this.getMyHouseholds();
      if (!mine.includes(hid)) throw new PermissionError('You are not in that household.');
      try { await setDoc(doc(db, 'users', user.uid), { householdId: hid, householdIds: mine }, { merge: true }); }
      catch (e) { throw mapError(e); }
      return hid;
    },

    // One-time upgrade of an older household (schema 1) to schema 2: stamps householdId on every food entry and bill.
    // Owner only. Safe to run again: documents that are already stamped are skipped.
    async migrateHousehold(hid) {
      need(); let updated = 0;
      try {
        const hs = await getDoc(H(hid)); if (!hs.exists()) throw new ValidationError('Household not found.');
        const refs = [];
        (await getDocs(collection(db, 'households', hid, 'foodEntries'))).forEach(d => { if (d.data().householdId !== hid) refs.push(d.ref); });
        // Month documents may not exist on their own (only their bills sub-collection), so look at the last 36 months.
        const now = new Date();
        for (let i = 0; i < 36; i++) {
          const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
          const m = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
          (await getDocs(collection(db, 'households', hid, 'months', m, 'bills'))).forEach(b => { if (b.data().householdId !== hid) refs.push(b.ref); });
        }
        for (let i = 0; i < refs.length; i += 400) {
          const batch = writeBatch(db); const part = refs.slice(i, i + 400);
          part.forEach(r => batch.update(r, { householdId: hid })); await batch.commit(); updated += part.length;
        }
        await updateDoc(H(hid), { schemaVersion: SCHEMA_VERSION });
      } catch (e) { throw mapError(e); }
      return updated;
    },

    async createHousehold(name, displayName) {
      need(); const hname = cleanName(name, 'Household name'); const dname = cleanName(displayName || user.displayName, 'Your name');
      const hid = doc(collection(db, 'households')).id; const batch = writeBatch(db);
      batch.set(H(hid), { name: hname, ownerUid: user.uid, schemaVersion: SCHEMA_VERSION, createdAt: serverTimestamp(), settings: { electricityRatePaise: 800, actCycleMonths: 3, internetProvider: 'ACT Fibre', currency: 'INR', locale: 'en-IN', defaultSplit: 'everyone' } });
      batch.set(doc(db, 'households', hid, 'members', user.uid), { displayName: dname, role: 'owner', status: 'active', joinedMonth: monthNow(), joinedAt: serverTimestamp() });
      batch.set(doc(db, 'users', user.uid), { householdId: hid, householdIds: arrayUnion(hid) }, { merge: true });
      batch.set(auditRef(hid), auditData('household.create', hname));
      try { await batch.commit(); } catch (e) {
        if (e && e.code === 'permission-denied') throw new PermissionError('New households are limited to the pilot for now. Ask the organiser to add your email, or join a household with an invite link.');
        throw mapError(e);
      }
      return hid;
    },

    // The owner chooses what the invited tenant may see (modules). Without a choice the tenant gets the defaults (bills yes, food no).
    async createInvite(hid, modules) {
      need(); const code = randomCode(24);
      if (modules !== undefined && !isValidModules(modules)) throw new ValidationError('Invalid access settings.');
      try {
        await setDoc(doc(db, 'households', hid, 'invites', code), {
          householdId: hid, createdBy: user.uid, createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 48 * 3600 * 1000), used: false,
          ...(modules ? { modules } : {}),
        });
      } catch (e) { throw mapError(e); }
      return code;
    },

    // Owner only: set what one tenant may see or change. The rules refuse anyone else, so this is not just a UI check.
    async setMemberModules(hid, uid, modules) {
      need();
      if (!isValidModules(modules)) throw new ValidationError('Invalid access settings.');
      if (uid === user.uid) throw new ValidationError('The owner always has full access.');
      const batch = writeBatch(db);
      batch.update(doc(db, 'households', hid, 'members', uid), { modules });
      batch.set(auditRef(hid), auditData('access.update', uid + ' ' + MODULES.map(m => m[0] + ':' + (modules[m] || '-')).join(' ')));
      try { await batch.commit(); } catch (e) { throw mapError(e); }
    },

    async joinHousehold(hid, code, displayName) {
      need(); const dname = cleanName(displayName || user.displayName, 'Your name');
      // Copy the access the owner put on the invite; the rules refuse anything different.
      let invMods;
      try { const inv = await getDoc(doc(db, 'households', hid, 'invites', code)); invMods = inv.exists() ? inv.data().modules : undefined; }
      catch (e) { throw mapError(e); }
      const batch = writeBatch(db);
      batch.update(doc(db, 'households', hid, 'invites', code), { used: true, usedBy: user.uid });
      batch.set(doc(db, 'households', hid, 'members', user.uid), { displayName: dname, role: 'member', status: 'active', joinedMonth: monthNow(), joinedAt: serverTimestamp(), inviteCode: code, ...(invMods ? { modules: invMods } : {}) });
      batch.set(doc(db, 'users', user.uid), { householdId: hid, householdIds: arrayUnion(hid) }, { merge: true });
      try { await batch.commit(); } catch (e) { throw mapError(e); }
      return hid;
    },

    // Hand the household to another active member. Both roles change in one batch, so there is never zero or two owners.
    async transferOwnership(hid, newOwnerUid) {
      need();
      if (newOwnerUid === user.uid) throw new ValidationError('You already own this household.');
      const batch = writeBatch(db);
      batch.update(H(hid), { ownerUid: newOwnerUid });
      batch.update(doc(db, 'households', hid, 'members', newOwnerUid), { role: 'owner' });
      batch.update(doc(db, 'households', hid, 'members', user.uid), { role: 'member' });
      batch.set(auditRef(hid), auditData('owner.transfer', newOwnerUid));
      try { await batch.commit(); } catch (e) { throw mapError(e); }
    },

    // A member leaves. The owner cannot leave without handing the household over first.
    async leaveHousehold(hid) {
      need();
      try {
        const me = await getDoc(doc(db, 'households', hid, 'members', user.uid));
        if (me.exists() && me.data().role === 'owner') throw new ValidationError('Hand the household to another member before you leave.');
        await updateDoc(doc(db, 'households', hid, 'members', user.uid), { status: 'removed', removedAt: serverTimestamp() });
      } catch (e) { throw mapError(e); }
    },

    // Everything the app holds about the signed-in person, as plain JSON (to download).
    // Pilot feedback: one note per person, topic and month. Sending again in the same month replaces the earlier note.
    async sendFeedback(hid, f) {
      need(); const c = cleanFeedback(f); const month = monthNow();
      try { await setDoc(doc(db, 'feedback', user.uid + '_' + c.topic + '_' + month), { householdId: hid, ...c, month, createdBy: user.uid, createdAt: serverTimestamp() }); }
      catch (e) { throw mapError(e); }
    },
    async exportMyData() {
      need(); const out = { exportedAt: new Date().toISOString(), uid: user.uid, displayName: user.displayName, households: [], meals: [], billColumns: [], billAmounts: [], preferences: [], feedback: [] };
      try {
        const ids = await this.getMyHouseholds();
        for (const hid of ids) {
          const mem = await ownMember(hid);
          if (!mem || mem.status !== 'active') { out.households.push({ id: hid, membership: mem }); continue; }
          const hh = await getDoc(H(hid));
          const mine = [];
          try { (await getDocs(query(collection(db, 'households', hid, 'foodEntries'), where('createdBy', '==', user.uid)))).forEach(d => mine.push({ id: d.id, ...d.data() })); }
          catch (e) { /* no food access in this household: nothing to export from it */ }
          out.households.push({ id: hid, name: hh.exists() ? hh.data().name : '', membership: mem, foodEntriesYouAdded: mine });
        }
        (await getDocs(collection(db, 'users', user.uid, 'meals'))).forEach(d => out.meals.push({ date: d.id, ...d.data() }));
        for (const [name, into] of [['billColumns', out.billColumns], ['billAmounts', out.billAmounts], ['prefs', out.preferences]]) {
          (await ownDocs(name)).forEach(d => into.push({ id: d.id, ...d.data() }));
        }
        (await getDocs(query(collection(db, 'feedback'), where('createdBy', '==', user.uid)))).forEach(d => out.feedback.push({ id: d.id, ...d.data() }));
      } catch (e) { throw mapError(e); }
      return JSON.parse(JSON.stringify(out, (k, v) => (v && typeof v.toMillis === 'function' ? new Date(v.toMillis()).toISOString() : v)));
    },

    // Leave every household, delete personal meal ticks and the pointer document, then delete the sign-in account.
    // Shared expenses you added stay (the other members need them for settling up); they keep your name.
    // The owner of a household with other active members must transfer ownership first.
    async deleteMyAccount() {
      const { uid } = need();   // "user" is already null once the account is gone
      try {
        // Firebase deletes an account only after a recent sign-in, so check that before touching any data. Both times
        // come from a freshly issued token, so a wrong clock on this device does not matter.
        const t = (await auth.currentUser.getIdTokenResult(true)).claims;
        if (t.iat - t.auth_time > 4 * 60) throw new ValidationError(SIGN_IN_AGAIN);
        // Read and check every household before the first write, so a refusal leaves everything as it was.
        const leaving = [];
        for (const hid of await this.getMyHouseholds()) {
          const mem = await ownMember(hid);
          if (!mem || mem.status !== 'active') continue;
          if (mem.role === 'owner') {
            const all = await getDocs(collection(db, 'households', hid, 'members'));
            if (all.docs.some(d => d.id !== user.uid && d.data().status === 'active')) throw new ValidationError('Hand over ownership of your household first.');
            continue; // sole member: nothing to hand over
          }
          leaving.push(hid);
        }
        for (const hid of leaving) await updateDoc(doc(db, 'households', hid, 'members', user.uid), { status: 'removed', removedAt: serverTimestamp() });
        const own = [...(await getDocs(collection(db, 'users', user.uid, 'meals'))).docs];
        for (const name of ['billColumns', 'billAmounts', 'prefs']) own.push(...await ownDocs(name));
        for (let i = 0; i < own.length; i += 400) { const b = writeBatch(db); own.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
        const notes = await getDocs(query(collection(db, 'feedback'), where('createdBy', '==', user.uid)));
        for (const d of notes.docs) await fs.deleteDoc(d.ref);
        await fs.deleteDoc(doc(db, 'users', user.uid));
        await authMod.deleteUser(auth.currentUser);
        window.dispatchEvent(new CustomEvent('account-deleted', { detail: { uid } }));   // meals-sync frees this device
      } catch (e) {
        if (e && e.code === 'auth/requires-recent-login') throw new Error(SIGN_IN_AGAIN);
        if (e && e.code === 'auth/network-request-failed') throw new Error('You appear to be offline. Try again when connected.');
        throw mapError(e);
      }
    },

    // Households this person is an active member of, with their names (for the switcher).
    async getMyHouseholdsDetailed() {
      need(); const out = [];
      for (const id of await this.getMyHouseholds()) {
        try {
          const m = await getDoc(doc(db, 'households', id, 'members', user.uid)); if (!m.exists() || m.data().status !== 'active') continue;
          const h = await getDoc(H(id)); if (h.exists()) out.push({ id, name: h.data().name });
        } catch (e) { /* not readable: skip */ }
      }
      return out;
    },

    // Owner only: lock or unlock a finished month (no new or changed food entries or bills while locked).
    async setMonthLocked(hid, month, locked) {
      need(); if (!isMonth(month)) throw new ValidationError('Invalid month.');
      const batch = writeBatch(db);
      batch.set(doc(db, 'households', hid, 'months', month), { householdId: hid, locked: !!locked, lockedBy: user.uid, lockedAt: serverTimestamp() });
      batch.set(auditRef(hid), auditData(locked ? 'month.lock' : 'month.unlock', month));
      try { await batch.commit(); } catch (e) { throw mapError(e); }
    },

    // Owner only: household name and defaults (internet provider label, electricity rate, internet cycle months).
    async updateSettings(hid, p) {
      need(); const upd = {};
      if (p.name !== undefined) upd.name = cleanName(p.name, 'Household name');
      const ch = cleanChoices(p); for (const k of Object.keys(ch)) upd['settings.' + k] = ch[k];
      if (p.internetProvider !== undefined) upd['settings.internetProvider'] = cleanName(p.internetProvider, 'Internet provider').slice(0, 40);
      if (p.electricityRatePaise !== undefined) { if (!Number.isInteger(p.electricityRatePaise) || p.electricityRatePaise <= 0 || p.electricityRatePaise > 100000) throw new ValidationError('Enter a valid electricity rate.'); upd['settings.electricityRatePaise'] = p.electricityRatePaise; }
      if (p.actCycleMonths !== undefined) { if (!Number.isInteger(p.actCycleMonths) || p.actCycleMonths < 1 || p.actCycleMonths > 12) throw new ValidationError('Billing cycle must be 1 to 12 months.'); upd['settings.actCycleMonths'] = p.actCycleMonths; }
      if (!Object.keys(upd).length) return;
      try { await updateDoc(H(hid), upd); } catch (e) { throw mapError(e); }
    },

    async removeMember(hid, uid) {
      need();
      try { await updateDoc(doc(db, 'households', hid, 'members', uid), { status: 'removed', removedAt: serverTimestamp() }); }
      catch (e) { throw mapError(e); }
    },

    // Owner settings. Each save bumps the version of settings/app so two devices cannot silently overwrite each other.
    async setMenuEnabled(hid, menu, on) {
      need(); cleanMenu(menu, on);
      const ref = doc(db, 'households', hid, 'settings', 'app');
      try {
        await runTransaction(db, async tx => {
          const s = await tx.get(ref); const cur = s.exists() ? s.data() : { version: 0, menus: {}, labels: {} };
          tx.set(ref, { householdId: hid, version: cur.version + 1, menus: { ...cur.menus, [menu]: on }, labels: cur.labels, updatedBy: user.uid, updatedAt: serverTimestamp() });
          tx.set(auditRef(hid), auditData('settings.update', 'menu ' + menu + (on ? ' on' : ' off')));
        });
      } catch (e) { throw mapError(e); }
    },

    async saveFields(hid, month, labels, amounts, expectedVersion) {
      need(); if (!isMonthKey(month)) throw new ValidationError('Choose the month the amounts start from.');
      const names = cleanLabels(labels); const values = cleanAmounts(amounts);
      const ref = doc(db, 'households', hid, 'settings', 'app'); const rateRef = doc(db, 'households', hid, 'rates', month);
      try {
        await runTransaction(db, async tx => {
          const s = await tx.get(ref); const cur = s.exists() ? s.data() : { version: 0, menus: {} };
          if (cur.version !== expectedVersion) throw new ConflictError();
          tx.set(ref, { householdId: hid, version: cur.version + 1, menus: cur.menus, labels: names, updatedBy: user.uid, updatedAt: serverTimestamp() });
          if (Object.keys(values).length) tx.set(rateRef, { householdId: hid, ...values, updatedBy: user.uid, updatedAt: serverTimestamp() }, { merge: true });
          tx.set(auditRef(hid), auditData('settings.update', 'fields ' + month + ' ' + Object.keys(values).join(' ')));
        });
      } catch (e) { throw await lostRace(e, ref, expectedVersion); }
    },

    // One live listener per collection. Any change anywhere is pushed to cb() as a fresh merged snapshot.
    subscribe(hid, months, cb, onStatus) {
      const state = { household: null, members: [], food: [], bills: {}, locks: {}, app: { version: 0, menus: {}, labels: {}, rates: {} } };
      const pending = new Set(); let denied = false; let queued = false;
      let householdLoaded = false, membersLoaded = false;
      const dyn = {};            // listeners that depend on this person's access: key -> unsubscribe
      const answered = new Set();   // listeners the server has answered: until all have, a view is only partly loaded
      const unavailable = {};    // modules whose listener was refused: only that part is blank, the household keeps working
      const emit = () => {
        // Nothing to report until both are known: a half-loaded view reads as "you are not a member" or "no access".
        if (!denied && !(householdLoaded && membersLoaded)) return;
        if (queued) return; queued = true;
        Promise.resolve().then(() => {
          queued = false;
          if (denied || !state.household) { cb(null); return; }
          const ready = ['h', 'm', 'l', ...Object.keys(dyn)].every(k => answered.has(k));
          cb({ ready, household: state.household, members: state.members, food: state.food, bills: state.bills, locks: state.locks, app: { ...state.app }, unavailable: { ...unavailable } });
          onStatus && onStatus(!navigator.onLine ? 'offline' : pending.size ? 'pending' : 'live');
        });
      };
      const track = (key, snap) => { if (!snap.metadata.fromCache || !navigator.onLine) answered.add(key); if (snap.metadata.hasPendingWrites || (snap.metadata.fromCache && !navigator.onLine)) pending.add(key); else pending.delete(key); };
      const fail = () => { denied = true; emit(); };
      const unsubs = [];
      const ms10 = months.slice(0, 10);
      // Start or stop the food and bill listeners to match what the owner currently allows this person.
      // Nothing is requested before the first members snapshot, so a tenant never triggers refused reads.
      const stopDyn = key => { if (dyn[key]) { dyn[key](); delete dyn[key]; pending.delete(key); answered.delete(key); } };
      const applyAccess = () => {
        const me = user && state.members.find(m => m.uid === user.uid); if (!me || !state.household) return;
        const owner = state.household.ownerUid === user.uid;
        const lv = m => levelOf(me, m, owner);
        const wantFood = lv('food') !== 'off';
        if (wantFood && !dyn.f) {
          delete unavailable.food;
          dyn.f = onSnapshot(query(collection(db, 'households', hid, 'foodEntries'), where('month', 'in', ms10)), { includeMetadataChanges: true }, s => {
            track('f', s);
            state.food = s.docs.map(d => { const x = d.data(); return { id: d.id, ...x, createdAt: ms(x.createdAt), updatedAt: ms(x.updatedAt) }; });
            emit();
          }, () => { unavailable.food = true; state.food = []; stopDyn('f'); emit(); });
        } else if (!wantFood && dyn.f) { stopDyn('f'); state.food = []; }
        ['rent', 'water', 'electricity', 'act'].forEach(cat => {
          const want = lv(moduleOfBill(cat)) !== 'off';
          ms10.forEach(m => {
            const key = 'b' + m + '/' + cat;
            if (want && !dyn[key]) {
              delete unavailable[moduleOfBill(cat)];
              dyn[key] = onSnapshot(doc(db, 'households', hid, 'months', m, 'bills', cat), { includeMetadataChanges: true }, s => {
                track(key, s);
                if (s.exists()) { const x = s.data(); state.bills[m + '/' + cat] = { ...x, updatedAt: ms(x.updatedAt) }; } else delete state.bills[m + '/' + cat];
                emit();
              }, () => { unavailable[moduleOfBill(cat)] = true; stopDyn(key); delete state.bills[m + '/' + cat]; emit(); });
            } else if (!want && dyn[key]) { stopDyn(key); delete state.bills[m + '/' + cat]; }
          });
        });
      };
      unsubs.push(onSnapshot(H(hid), { includeMetadataChanges: true }, s => {
        track('h', s); householdLoaded = true;
        state.household = s.exists() ? { id: hid, name: s.data().name, ownerUid: s.data().ownerUid, settings: s.data().settings || {} } : null;
        applyAccess(); emit();
      }, fail));
      unsubs.push(onSnapshot(collection(db, 'households', hid, 'members'), { includeMetadataChanges: true }, s => {
        track('m', s); membersLoaded = true; state.members = s.docs.map(d => ({ uid: d.id, ...d.data() })); applyAccess(); emit();
      }, fail));
      unsubs.push(onSnapshot(collection(db, 'households', hid, 'months'), { includeMetadataChanges: true }, s => {
        track('l', s); state.locks = {}; s.docs.forEach(d => { state.locks[d.id] = d.data().locked === true; }); emit();
      }, fail));
      // Owner settings are optional: if they cannot be read (older rules), the app keeps its built-in values.
      const soft = () => {};
      unsubs.push(onSnapshot(doc(db, 'households', hid, 'settings', 'app'), s => {
        const x = s.exists() ? s.data() : {}; state.app = { ...state.app, version: x.version || 0, menus: x.menus || {}, labels: x.labels || {} }; emit();
      }, soft));
      unsubs.push(onSnapshot(collection(db, 'households', hid, 'rates'), s => {
        const rates = {}; s.docs.forEach(d => { rates[d.id] = d.data(); }); state.app = { ...state.app, rates }; emit();
      }, soft));
      const net = () => emit();
      window.addEventListener('online', net); window.addEventListener('offline', net);
      return () => { unsubs.forEach(u => u()); Object.keys(dyn).forEach(stopDyn); window.removeEventListener('online', net); window.removeEventListener('offline', net); };
    },

    // Adds are plain writes with a client-made id, so they work offline and a retry cannot duplicate.
    async addFood(hid, entry) {
      need(); const e = cleanFood(entry); const id = entry.id || crypto.randomUUID();
      const batch = writeBatch(db);
      batch.set(doc(db, 'households', hid, 'foodEntries', id), { ...e, householdId: hid, version: 1, deleted: false, createdBy: user.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      batch.set(auditRef(hid), auditData('food.add', id));
      try { await batch.commit(); } catch (err) { throw mapError(err); }
      return id;
    },

    // Edits are transactions that check the version, so two people editing at once cannot silently overwrite each other.
    async updateFood(hid, id, expectedVersion, patch) {
      need(); const ref = doc(db, 'households', hid, 'foodEntries', id);
      try {
        await runTransaction(db, async tx => {
          const snap = await tx.get(ref);
          if (!snap.exists()) throw new ConflictError('This entry no longer exists.');
          const cur = snap.data();
          if (cur.version !== expectedVersion) throw new ConflictError();
          const e = cleanFood({ ...cur, ...patch });
          const next = { ...cur, ...e, householdId: hid, version: cur.version + 1, updatedAt: serverTimestamp() };
          if (!e.weights) delete next.weights;     // edited back to an equal split
          tx.set(ref, next);
          tx.set(auditRef(hid), auditData('food.update', id));
        });
      } catch (err) { throw await lostRace(err, ref, expectedVersion); }
    },
    async deleteFood(hid, id, expectedVersion) {
      need(); const ref = doc(db, 'households', hid, 'foodEntries', id);
      try {
        await runTransaction(db, async tx => {
          const snap = await tx.get(ref);
          if (!snap.exists()) throw new ConflictError('This entry no longer exists.');
          const cur = snap.data();
          if (cur.version !== expectedVersion) throw new ConflictError();
          const next = { ...cur, householdId: hid, deleted: true, version: cur.version + 1, updatedAt: serverTimestamp() };
          // Share weights written outside the app (not 1..20) are refused by the rules; do not let them block the delete.
          if (next.weights && !Object.values(next.weights).every(v => Number.isInteger(v) && v >= 1 && v <= MAX_WEIGHT)) delete next.weights;
          tx.set(ref, next);
          tx.set(auditRef(hid), auditData('food.delete', id));
        });
      } catch (err) { throw await lostRace(err, ref, expectedVersion); }
    },

    // Personal meal ticks (private to the signed-in user): users/{uid}/meals/{YYYY-MM-DD}. One small document per day.
    // Writes work offline (queued by the local cache) and a retry just overwrites the same day, so it cannot duplicate.
    subscribeMeals(cb, onError) {
      need();
      return onSnapshot(collection(db, 'users', user.uid, 'meals'), { includeMetadataChanges: true }, s => {
        const list = s.docs.map(d => { const x = d.data(); return { date: d.id, afternoon: x.afternoon === true, evening: x.evening === true, pending: d.metadata.hasPendingWrites }; });
        cb(list, { pending: s.metadata.hasPendingWrites, fromCache: s.metadata.fromCache });
      }, e => onError && onError(mapError(e)));
    },
    // Your own bill columns, amounts and menu name (household/personal-sync.js): three lists, handed over together.
    subscribePersonal(cb, onError) {
      const { uid } = need();
      const lists = { c: ['billColumns', ['name', 'order', 'hidden', 'every']], a: ['billAmounts', ['paise']], p: ['prefs', ['actName']] };
      const got = {}, kinds = Object.keys(lists);
      const stops = kinds.map(kind => onSnapshot(collection(db, 'users', uid, lists[kind][0]), { includeMetadataChanges: true }, s => {
        got[kind] = { fromCache: s.metadata.fromCache, items: s.docs.map(d => ({ kind, id: d.id, value: Object.fromEntries(lists[kind][1].map(f => [f, d.data()[f]])) })) };
        if (kinds.every(k => got[k])) cb(kinds.flatMap(k => got[k].items), { fromCache: kinds.some(k => got[k].fromCache) });
      }, e => onError && onError(mapError(e))));
      return () => stops.forEach(f => f());
    },
    // fields: null writes the whole item; a list ('name', 'every.2027-01') writes only those parts of a column,
    // so a device that was away does not undo what another one changed.
    async savePersonal(kind, id, value, fields) {
      need();
      const name = { c: 'billColumns', a: 'billAmounts', p: 'prefs' }[kind];
      if (!name) throw new ValidationError('Unknown setting.');
      const data = fields ? {} : { ...value };
      (fields || []).forEach(f => {
        if (f.startsWith('every.')) (data.every || (data.every = {}))[f.slice(6)] = value.every[f.slice(6)];
        else data[f] = value[f];
      });
      try { await setDoc(doc(db, 'users', user.uid, name, id), { ...data, updatedAt: serverTimestamp() }, { merge: !!fields }); }
      catch (e) { throw mapError(e); }
    },

    async saveMeal(dateKey, rec) {
      need();
      if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(dateKey)) throw new ValidationError('Invalid date.');
      try {
        await setDoc(doc(db, 'users', user.uid, 'meals', dateKey), { date: dateKey, month: dateKey.slice(0, 7), afternoon: !!rec.afternoon, evening: !!rec.evening, updatedAt: serverTimestamp() });
      } catch (e) { throw mapError(e); }
    },

    async saveBill(hid, month, category, data, expectedVersion) {
      need(); if (!isMonth(month)) throw new ValidationError('Invalid month.');
      const clean = cleanBill(category, data); const ref = doc(db, 'households', hid, 'months', month, 'bills', category);
      try {
        await runTransaction(db, async tx => {
          const snap = await tx.get(ref); const cur = snap.exists() ? snap.data() : null;
          if ((cur ? cur.version : 0) !== expectedVersion) throw new ConflictError();
          tx.set(ref, { householdId: hid, category, month, ...clean, version: (cur ? cur.version : 0) + 1, updatedBy: user.uid, updatedAt: serverTimestamp() });
          tx.set(auditRef(hid), auditData('bill.save', month + '/' + category));
        });
      } catch (err) { throw await lostRace(err, ref, expectedVersion); }
    },
  };
}
