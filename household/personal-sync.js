// Copies your own bill columns and menu name (menu/personal.js) to your account, so your other devices have them.
// Local-first, like the meal ticks: a change is saved on the device, listed as "dirty", and uploaded when signed in.
// Stored under users/{uid}/billColumns, billAmounts and prefs. Only you can read them.
// Nothing is ever deleted: a column is hidden and an amount is emptied, so there is no deletion to pass on.
// Items are named 'c/id' (column), 'a/month_id' (amount) and 'p/app' (menu name). The dirty list, written by
// menu/personal.js, holds what still has to be sent: a whole item, or one part of a column ('c/id:name').
const DIRTY_KEY = 'tt_personal_dirty_v1';
const BLOCKED_KEY = 'tt_personal_blocked_v1';        // changed by another account: never upload
const LEFT_KEY = 'tt_personal_left_v1';              // left from a deleted account: uploaded only if used again
const OWNER_KEY = 'weekday_food_meals_sync_uid';     // which account this device belongs to (set by meals-sync.js)

const read = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };
const readSet = key => { try { const v = JSON.parse(read(key) || '[]'); return new Set(Array.isArray(v) ? v : []); } catch (e) { return new Set(); } };
const changeSet = (key, add, remove = []) => {
  const set = readSet(key); add.forEach(k => set.add(k)); remove.forEach(k => set.delete(k));
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch (e) { /* storage off or full */ }
};

const keyOf = mark => mark.split(':')[0];
const columnOf = key => (key.startsWith('c/') ? key.slice(2) : key.startsWith('a/') ? key.slice(key.indexOf('_') + 1) : null);
const marksOf = key => [...readSet(DIRTY_KEY)].filter(m => keyOf(m) === key);
const drop = keys => changeSet(DIRTY_KEY, [], [...readSet(DIRTY_KEY)].filter(m => keys.includes(keyOf(m))));
const block = keys => { changeSet(BLOCKED_KEY, keys); drop(keys); };

// The account's copy of a column, with the parts still waiting to be sent from this device laid over it.
function overlay(remote, local, fields) {
  const out = { ...remote, every: { ...remote.every } };
  fields.forEach(f => {
    if (f.startsWith('every.')) out.every[f.slice(6)] = (local.every || {})[f.slice(6)];
    else out[f] = local[f];
  });
  return out;
}

export function startPersonalSync(store) {
  const note = document.getElementById('personalSync');
  const mine = window.personal;
  if (!store || store.mode !== 'firebase' || !mine) return;   // Demo mode: nothing to sync
  const say = text => { if (note) { note.textContent = text; note.hidden = !text; } };
  const problem = e => say(e && e.code === 'permission'
    ? 'Your columns are saved on this device. They will sync once the new database rules are published.'
    : 'Could not sync your columns: ' + (e && e.message ? e.message : 'unknown error') + ' They are still saved on this device.');

  let unsub = null, uid = null, lastUid = null, ready = false, paused = false, session = 0, first = true;
  const stop = () => { if (unsub) { try { unsub(); } catch (e) { /* ignore */ } } unsub = null; session++; uid = null; ready = false; paused = false; };

  // A mark leaves the dirty list only when the account has taken what is on this device now.
  function upload(key) {
    const current = session, value = mine.get(key), marks = marksOf(key);
    if (value === undefined) { drop([key]); return; }
    if (!marks.length) return;
    const [kind, id] = key.split('/');
    // Only the parts that changed, unless the account may not have the item at all.
    const fields = marks.includes(key) ? null : marks.map(m => m.slice(key.length + 1));
    const part = () => { const v = mine.get(key); return mine.flat(fields ? fields.map(f => (f.startsWith('every.') ? v.every[f.slice(6)] : v[f])) : v); };
    const sent = part();
    store.savePersonal(kind, id, value, fields).then(() => {
      if (part() === sent) changeSet(DIRTY_KEY, [], marks);
      if (current === session) say('');
    }, e => { if (current === session) problem(e); });
  }

  function onData(items, meta) {
    if (paused || (!ready && meta.fromCache)) return;     // wait for the server's first answer before deciding anything
    const dirty = [...readSet(DIRTY_KEY)];
    // A change waiting here is not overwritten: a whole item is skipped, single parts of a column are kept.
    mine.apply(items.filter(i => !dirty.includes(i.kind + '/' + i.id)).map(i => {
      const key = i.kind + '/' + i.id, local = mine.get(key);
      const fields = dirty.filter(m => m.startsWith(key + ':')).map(m => m.slice(key.length + 1));
      return fields.length && local ? { ...i, value: overlay(i.value, local, fields) } : i;
    }));
    if (ready) return;
    ready = true;
    const remote = new Set(items.map(i => i.kind + '/' + i.id)), held = new Set([...readSet(BLOCKED_KEY), ...readSet(LEFT_KEY)]);
    changeSet(DIRTY_KEY, mine.keys().filter(k => !remote.has(k) && !held.has(k)));
    new Set([...readSet(DIRTY_KEY)].map(keyOf)).forEach(k => { if (!held.has(k)) upload(k); });
  }

  store.onAuthChange(u => {
    stop();
    if (!u) { say(''); return; }
    const owner = read(OWNER_KEY), initial = first; first = false;
    if (owner && owner !== u.uid) {
      paused = true;
      // Changes made while this account was still loading are theirs too.
      if (initial) block([...readSet(DIRTY_KEY)].filter(m => !mine.dirtyAtLoad.includes(m)).map(keyOf));
      say('This device already holds another account\'s data, so your columns are not synced for this account.');
      return;
    }
    uid = lastUid = u.uid;
    const current = session;
    try { unsub = store.subscribePersonal(onData, e => { if (current === session) problem(e); }); } catch (e) { problem(e); }
  });

  window.addEventListener('personal-change', ev => {
    const { keys, remote } = ev.detail || {};
    if (remote || !keys) return;
    if (paused) { block(keys); return; }                  // someone else's change
    // An amount needs its column in the account, and a column kept from a deleted account is taken over whole.
    const left = readSet(LEFT_KEY), held = new Set([...readSet(BLOCKED_KEY), ...left]);
    const used = new Set(keys.map(columnOf).filter(Boolean));
    const all = [...new Set([...keys, ...mine.keys().filter(k => used.has(columnOf(k)) && (left.has(k) || (k.startsWith('c/') && held.has(k))))])];
    changeSet(DIRTY_KEY, all.filter(k => held.has(k)));   // the account lacks these, so they go whole
    changeSet(BLOCKED_KEY, [], all); changeSet(LEFT_KEY, [], all);
    if (uid && ready) all.forEach(upload);                // otherwise the first answer uploads from the dirty list
  });

  // The account was deleted: what is left on this device must not be copied into the next one.
  window.addEventListener('account-deleted', ev => {
    if (!ev.detail || ev.detail.uid !== lastUid) return;
    changeSet(LEFT_KEY, mine.keys());
    try { localStorage.removeItem(DIRTY_KEY); } catch (e) { /* ignore */ }
  });
}
