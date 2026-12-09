// Keeps your personal meal ticks in your own Firebase account, in addition to this device.
// Local-first: the tracker always works and saves on the device; when you are signed in, every tick is also
// written to users/{uid}/meals/{YYYY-MM-DD} and ticks from your other devices arrive live.
// Hooks provided by index.html: getLocalMeal, getLocalMeals, applyRemoteMeals. Event: 'meal-saved'.
const OWNER_KEY = 'weekday_food_meals_sync_uid';   // which account this device's ticks belong to

export function startMealSync(store) {
  const chip = document.getElementById('mealSync');
  if (!store || store.mode !== 'firebase') { if (chip) chip.style.display = 'none'; return; }   // Demo mode: nothing to sync
  const setChip = (text, state) => { if (chip) { chip.textContent = text; chip.dataset.state = state; } };
  const OFF = 'Saved on this device. Sign in on the Household screen to keep your ticks in your account.';

  let unsub = null, uid = null, ready = false, paused = false;

  const stop = () => { if (unsub) { try { unsub(); } catch (e) { /* ignore */ } } unsub = null; ready = false; paused = false; uid = null; };
  const fail = e => setChip('Could not sync your meals: ' + (e && e.message ? e.message : 'unknown error') + ' Ticks are still saved on this device.', 'error');

  function onData(remoteList, meta) {
    if (paused) return;
    if (!ready) {
      // Wait for the first answer from the server before merging, so an old cached copy never overwrites newer data.
      if (meta.fromCache) { setChip(navigator.onLine ? 'Connecting to your account...' : 'Offline. Ticks are saved on this device and will sync later.', 'busy'); return; }
      ready = true;
      const remote = new Map(remoteList.map(r => [r.date, r]));
      const merged = [], uploads = [];
      window.getLocalMeals().forEach(l => {            // first sync: keep every tick from both sides, lose nothing
        const r = remote.get(l.date);
        const a = l.afternoon || !!(r && r.afternoon), e = l.evening || !!(r && r.evening);
        const rec = { date: l.date, afternoon: a, evening: e };
        merged.push(rec);
        if (!r || r.afternoon !== a || r.evening !== e) uploads.push(rec);
        remote.delete(l.date);
      });
      remote.forEach(r => merged.push(r));
      window.applyRemoteMeals(merged);
      uploads.forEach(rec => store.saveMeal(rec.date, rec).catch(fail));
    } else {
      window.applyRemoteMeals(remoteList);             // later changes (from your other devices) apply as they are
    }
    if (!navigator.onLine) setChip('Offline. Ticks are saved on this device and will sync when you reconnect.', 'busy');
    else if (meta.pending) setChip('Syncing your meals...', 'busy');
    else setChip('Synced to your account', 'ok');
  }

  store.onAuthChange(u => {
    stop();
    if (!u) { setChip(OFF, 'off'); return; }
    let owner = null; try { owner = localStorage.getItem(OWNER_KEY); } catch (e) { /* ignore */ }
    if (owner && owner !== u.uid) {                    // a different account used this browser before: never mix their ticks
      paused = true;
      setChip('This device already holds another account\'s ticks, so sync is paused for this account.', 'error');
      return;
    }
    try { localStorage.setItem(OWNER_KEY, u.uid); } catch (e) { /* ignore */ }
    uid = u.uid;
    setChip('Connecting to your account...', 'busy');
    try { unsub = store.subscribeMeals(onData, fail); } catch (e) { fail(e); }
  });

  window.addEventListener('meal-saved', ev => {
    if (!uid || paused || !ready) return;              // before the first merge, the merge uploads it
    const date = ev.detail && ev.detail.date;
    store.saveMeal(date, window.getLocalMeal(date)).catch(fail);
  });
}
