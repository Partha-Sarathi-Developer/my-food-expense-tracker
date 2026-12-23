// Keeps your personal meal ticks in your own Firebase account, in addition to this device.
// Local-first: the tracker always works and saves on the device; when you are signed in, every tick is also
// written to users/{uid}/meals/{YYYY-MM-DD} and ticks from your other devices arrive live.
// Hooks provided by index.html: getLocalMeal, getLocalMeals, applyRemoteMeals. Event: 'meal-saved'.
// tt_meals_dirty_v1 lists the days changed on this device that the server has not confirmed yet (index.html and
// menu.js add to it on every tick and untick). Those days are taken from this device; all others from the account.
const OWNER_KEY = 'weekday_food_meals_sync_uid';     // which account this device's ticks belong to
const LINKED_KEY = 'weekday_food_meals_sync_linked'; // that account, once its first "keep both" merge is done
const DIRTY_KEY = 'tt_meals_dirty_v1';
const BLOCKED_KEY = 'tt_meals_blocked_v1';           // days never to upload until the linked account changes them itself
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const read = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };
const write = (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (e) { /* storage off or full */ } };
const readDays = key => { try { return new Set(JSON.parse(read(key) || '[]').filter(d => DAY_RE.test(d))); } catch (e) { return new Set(); } };
const changeDays = (key, add, remove = []) => { const days = readDays(key); add.forEach(d => days.add(d)); remove.forEach(d => days.delete(d)); write(key, JSON.stringify([...days])); };
const dirtyAtLoad = readDays(DIRTY_KEY);

export function startMealSync(store) {
  const chip = document.getElementById('mealSync');
  if (!store || store.mode !== 'firebase') { if (chip) chip.style.display = 'none'; return; }   // Demo mode: nothing to sync
  const setChip = (text, state) => { if (chip) { chip.textContent = text; chip.dataset.state = state; } };
  const OFF = 'Saved on this device. Sign in on the Household screen to keep your ticks in your account.';

  let unsub = null, uid = null, ready = false, paused = false, session = 0;
  let meta = {}, listenError = null, saving = 0, firstAccount = true, known = false;
  const latest = new Map();    // day -> number of its newest save
  const refused = new Map();   // day -> why its newest save failed

  const stop = () => { if (unsub) { try { unsub(); } catch (e) { /* ignore */ } } unsub = null; session++; ready = false; paused = false; uid = null; meta = {}; listenError = null; saving = 0; refused.clear(); };
  const fail = e => setChip('Could not sync your meals: ' + (e && e.message ? e.message : 'unknown error') + ' Ticks are still saved on this device.', 'error');
  // Days that belong to someone else, or to a deleted account.
  const block = days => { changeDays(BLOCKED_KEY, days); changeDays(DIRTY_KEY, [], days); };

  function paint() {
    if (paused || !uid) return;
    const error = listenError || [...refused.values()].pop();
    if (error) fail(error);                                        // never say "Synced" over a change the account refused
    else if (!navigator.onLine) setChip(ready ? 'Offline. Ticks are saved on this device and will sync when you reconnect.' : 'Offline. Ticks are saved on this device and will sync later.', 'busy');
    else if (!ready) setChip('Connecting to your account...', 'busy');
    else if (meta.pending || saving) setChip('Syncing your meals...', 'busy');
    else setChip('Synced to your account', 'ok');
  }

  // A day leaves the dirty list only when the server has taken the newest version of it.
  function save(date) {
    const mine = session, n = (latest.get(date) || 0) + 1, sent = window.getLocalMeal(date);
    latest.set(date, n); refused.delete(date); changeDays(DIRTY_KEY, [date]); saving++;
    store.saveMeal(date, sent).then(() => {
      const now = window.getLocalMeal(date);
      if (latest.get(date) === n && now.afternoon === sent.afternoon && now.evening === sent.evening) changeDays(DIRTY_KEY, [], [date]);
      if (mine !== session) return;
      saving--;
      [...refused.keys()].forEach(save);                           // writing works again (access given back): retry
      paint();
    }, e => {
      if (mine !== session) return;
      saving--; if (latest.get(date) === n) refused.set(date, e);
      paint();
    });
  }

  // The first server answer of a session. The first time for this account on this device, keep every tick from both
  // sides. After that the account wins, except for days changed here that it has not confirmed.
  function reconcile(remoteList) {
    const remote = new Map(remoteList.map(r => [r.date, r]));
    // A day on the dirty list was changed by this account (or signed out) since it was blocked: it is theirs again.
    changeDays(BLOCKED_KEY, [], [...readDays(DIRTY_KEY)]);
    const blocked = readDays(BLOCKED_KEY);
    const upload = readDays(DIRTY_KEY);    // includes days unticked completely, which getLocalMeals leaves out
    const local = window.getLocalMeals().filter(l => !blocked.has(l.date));
    const merged = [];
    if (read(LINKED_KEY) !== uid) {
      // A device that synced this account before the linked marker existed: what was changed here still wins.
      if (known) upload.forEach(d => remote.delete(d));
      local.forEach(l => {
        const r = remote.get(l.date);
        const rec = { date: l.date, afternoon: l.afternoon || !!(r && r.afternoon), evening: l.evening || !!(r && r.evening) };
        if (!r || r.afternoon !== rec.afternoon || r.evening !== rec.evening) upload.add(l.date);
        remote.delete(l.date); merged.push(rec);
      });
    } else {
      upload.forEach(d => remote.delete(d));
      local.forEach(l => { if (!remote.has(l.date)) upload.add(l.date); });
    }
    window.applyRemoteMeals([...merged, ...remote.values()]);
    upload.forEach(d => save(d));
    write(LINKED_KEY, uid);                // safe now: whatever is not confirmed yet stays on the dirty list
  }

  function onData(remoteList, m) {
    if (paused) return;
    meta = m;
    if (!ready) {
      // Wait for the first answer from the server before merging, so an old cached copy never overwrites newer data.
      if (!m.fromCache) { ready = true; reconcile(remoteList); }
    } else {
      // Later changes (from your other devices) apply as they are, but an unconfirmed change made here is not
      // overwritten by an older server value, for example when a refused write is rolled back.
      const dirty = readDays(DIRTY_KEY);
      window.applyRemoteMeals(remoteList.filter(r => r.pending || !dirty.has(r.date)));
    }
    paint();
  }

  store.onAuthChange(u => {
    stop();
    if (!u) { setChip(OFF, 'off'); return; }
    const owner = read(OWNER_KEY), first = firstAccount; firstAccount = false;
    if (owner && owner !== u.uid) {                    // a different account used this browser before: never mix their ticks
      paused = true;
      // Ticks made while this account was still loading are theirs too.
      if (first) block([...readDays(DIRTY_KEY)].filter(d => !dirtyAtLoad.has(d)));
      setChip('This device already holds another account\'s ticks, so sync is paused for this account.', 'error');
      return;
    }
    known = owner === u.uid;
    write(OWNER_KEY, u.uid);
    uid = u.uid;
    paint();
    const mine = session;
    const broken = e => { if (mine === session) { listenError = e; paint(); } };
    try { unsub = store.subscribeMeals(onData, broken); } catch (e) { broken(e); }
  });

  window.addEventListener('meal-saved', ev => {
    const date = ev.detail && ev.detail.date;
    if (!DAY_RE.test(date)) return;
    if (paused) { block([date]); return; }              // someone else's tick: never send it to the linked account
    if (!uid) return;                                   // signed out: it waits on the dirty list
    changeDays(BLOCKED_KEY, [], [date]);                // changed by the linked account itself
    if (ready) save(date);                              // before the first answer, the merge sends it from the dirty list
  });

  // This device's account was deleted: free the device for another one, but never copy the old ticks into it.
  window.addEventListener('account-deleted', ev => {
    if (!ev.detail || read(OWNER_KEY) !== ev.detail.uid) return;
    block([...window.getLocalMeals().map(r => r.date), ...readDays(DIRTY_KEY)]);
    write(OWNER_KEY, null); write(LINKED_KEY, null);
  });
}
