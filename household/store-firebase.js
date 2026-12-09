// Firebase store: central storage in Firestore with push updates through live listeners.
// Same interface as store-demo.js. The Firebase SDK is loaded from Google's CDN only when a config is present.
import { ConflictError, PermissionError, ValidationError, cleanFood, cleanBill, cleanName, isMonth } from './validate.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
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
  const { doc, collection, query, where, onSnapshot, setDoc, getDoc, updateDoc, writeBatch, runTransaction, serverTimestamp, Timestamp } = fs;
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
  const H = hid => doc(db, 'households', hid);
  const auditRef = hid => doc(collection(db, 'households', hid, 'audit'));
  const auditData = (action, detail) => ({ actor: user.uid, action, detail: String(detail || '').slice(0, 200), at: serverTimestamp() });

  return {
    mode: 'firebase',
    label: 'Live sync with Firebase.',
    getUser: () => user,
    onAuthChange(cb) { authListeners.add(cb); cb(user); return () => authListeners.delete(cb); },
    async signIn() { await authMod.signInWithPopup(auth, new authMod.GoogleAuthProvider()); },
    async signOut() { await authMod.signOut(auth); },

    async getMyHouseholdId() {
      need();
      try { const s = await getDoc(doc(db, 'users', user.uid)); return s.exists() ? s.data().householdId || null : null; }
      catch (e) { throw mapError(e); }
    },

    async createHousehold(name, displayName) {
      need(); const hname = cleanName(name, 'Household name'); const dname = cleanName(displayName || user.displayName, 'Your name');
      const hid = doc(collection(db, 'households')).id; const batch = writeBatch(db);
      batch.set(H(hid), { name: hname, ownerUid: user.uid, schemaVersion: 1, createdAt: serverTimestamp(), settings: { electricityRatePaise: 800, actCycleMonths: 3 } });
      batch.set(doc(db, 'households', hid, 'members', user.uid), { displayName: dname, role: 'owner', status: 'active', joinedMonth: monthNow(), joinedAt: serverTimestamp() });
      batch.set(doc(db, 'users', user.uid), { householdId: hid });
      batch.set(auditRef(hid), auditData('household.create', hname));
      try { await batch.commit(); } catch (e) { throw mapError(e); }
      return hid;
    },

    async createInvite(hid) {
      need(); const code = randomCode(24);
      try {
        await setDoc(doc(db, 'households', hid, 'invites', code), {
          createdBy: user.uid, createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 48 * 3600 * 1000), used: false,
        });
      } catch (e) { throw mapError(e); }
      return code;
    },

    async joinHousehold(hid, code, displayName) {
      need(); const dname = cleanName(displayName || user.displayName, 'Your name');
      const batch = writeBatch(db);
      batch.update(doc(db, 'households', hid, 'invites', code), { used: true, usedBy: user.uid });
      batch.set(doc(db, 'households', hid, 'members', user.uid), { displayName: dname, role: 'member', status: 'active', joinedMonth: monthNow(), joinedAt: serverTimestamp(), inviteCode: code });
      batch.set(doc(db, 'users', user.uid), { householdId: hid });
      try { await batch.commit(); } catch (e) { throw mapError(e); }
      return hid;
    },

    async removeMember(hid, uid) {
      need();
      try { await updateDoc(doc(db, 'households', hid, 'members', uid), { status: 'removed', removedAt: serverTimestamp() }); }
      catch (e) { throw mapError(e); }
    },

    // One live listener per collection. Any change anywhere is pushed to cb() as a fresh merged snapshot.
    subscribe(hid, months, cb, onStatus) {
      const state = { household: null, members: [], food: [], bills: {} };
      const pending = new Set(); let denied = false; let queued = false;
      const emit = () => {
        if (queued) return; queued = true;
        Promise.resolve().then(() => {
          queued = false;
          if (denied || !state.household) { cb(null); return; }
          cb({ household: state.household, members: state.members, food: state.food, bills: state.bills });
          onStatus && onStatus(!navigator.onLine ? 'offline' : pending.size ? 'pending' : 'live');
        });
      };
      const track = (key, snap) => { if (snap.metadata.hasPendingWrites || (snap.metadata.fromCache && !navigator.onLine)) pending.add(key); else pending.delete(key); };
      const fail = () => { denied = true; emit(); };
      const unsubs = [];
      unsubs.push(onSnapshot(H(hid), { includeMetadataChanges: true }, s => {
        track('h', s);
        state.household = s.exists() ? { id: hid, name: s.data().name, ownerUid: s.data().ownerUid, settings: s.data().settings || {} } : null;
        emit();
      }, fail));
      unsubs.push(onSnapshot(collection(db, 'households', hid, 'members'), { includeMetadataChanges: true }, s => {
        track('m', s); state.members = s.docs.map(d => ({ uid: d.id, ...d.data() })); emit();
      }, fail));
      const ms10 = months.slice(0, 10);
      unsubs.push(onSnapshot(query(collection(db, 'households', hid, 'foodEntries'), where('month', 'in', ms10)), { includeMetadataChanges: true }, s => {
        track('f', s);
        state.food = s.docs.map(d => { const x = d.data(); return { id: d.id, ...x, createdAt: ms(x.createdAt), updatedAt: ms(x.updatedAt) }; });
        emit();
      }, fail));
      ms10.forEach(m => unsubs.push(onSnapshot(collection(db, 'households', hid, 'months', m, 'bills'), { includeMetadataChanges: true }, s => {
        track('b' + m, s);
        Object.keys(state.bills).forEach(k => { if (k.startsWith(m + '/')) delete state.bills[k]; });
        s.docs.forEach(d => { const x = d.data(); state.bills[m + '/' + d.id] = { ...x, updatedAt: ms(x.updatedAt) }; });
        emit();
      }, fail)));
      const net = () => emit();
      window.addEventListener('online', net); window.addEventListener('offline', net);
      return () => { unsubs.forEach(u => u()); window.removeEventListener('online', net); window.removeEventListener('offline', net); };
    },

    // Adds are plain writes with a client-made id, so they work offline and a retry cannot duplicate.
    async addFood(hid, entry) {
      need(); const e = cleanFood(entry); const id = entry.id || crypto.randomUUID();
      const batch = writeBatch(db);
      batch.set(doc(db, 'households', hid, 'foodEntries', id), { ...e, version: 1, deleted: false, createdBy: user.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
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
          tx.set(ref, { ...cur, ...e, version: cur.version + 1, updatedAt: serverTimestamp() });
          tx.set(auditRef(hid), auditData('food.update', id));
        });
      } catch (err) { throw mapError(err); }
    },
    async deleteFood(hid, id, expectedVersion) {
      need(); const ref = doc(db, 'households', hid, 'foodEntries', id);
      try {
        await runTransaction(db, async tx => {
          const snap = await tx.get(ref);
          if (!snap.exists()) throw new ConflictError('This entry no longer exists.');
          const cur = snap.data();
          if (cur.version !== expectedVersion) throw new ConflictError();
          tx.set(ref, { ...cur, deleted: true, version: cur.version + 1, updatedAt: serverTimestamp() });
          tx.set(auditRef(hid), auditData('food.delete', id));
        });
      } catch (err) { throw mapError(err); }
    },

    // Personal meal ticks (private to the signed-in user): users/{uid}/meals/{YYYY-MM-DD}. One small document per day.
    // Writes work offline (queued by the local cache) and a retry just overwrites the same day, so it cannot duplicate.
    subscribeMeals(cb, onError) {
      need();
      return onSnapshot(collection(db, 'users', user.uid, 'meals'), { includeMetadataChanges: true }, s => {
        const list = s.docs.map(d => { const x = d.data(); return { date: d.id, afternoon: x.afternoon === true, evening: x.evening === true }; });
        cb(list, { pending: s.metadata.hasPendingWrites, fromCache: s.metadata.fromCache });
      }, e => onError && onError(mapError(e)));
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
          tx.set(ref, { category, month, ...clean, version: (cur ? cur.version : 0) + 1, updatedBy: user.uid, updatedAt: serverTimestamp() });
          tx.set(auditRef(hid), auditData('bill.save', month + '/' + category));
        });
      } catch (err) { throw mapError(err); }
    },
  };
}
