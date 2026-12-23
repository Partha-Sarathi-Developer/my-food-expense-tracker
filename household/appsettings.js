// Owner settings: which menus are on, custom field names and monthly standard amounts.
// Pure functions (no browser, no Firebase) shared by the stores and the UI. firestore.rules repeats the same limits.

export const MENUS = [['food', 'Food'], ['rent', 'Rent & Water'], ['electricity', 'Electricity'], ['act', 'ACT Fibre'], ['other', 'Other']];
export const MENU_IDS = MENUS.map(m => m[0]);

// Money is integer paise. `def` is the app's built-in value; `whole` means whole rupees only.
export const FIELDS = [
  { key: 'rent', label: 'Rent', unit: '₹ per month', def: 700000, min: 0, max: 100000000 },
  { key: 'water', label: 'Water charge', unit: '₹ per month', def: 30000, min: 0, max: 100000000 },
  { key: 'electricityRate', label: 'Rate per unit', unit: '₹ per unit', def: 800, min: 1, max: 10000 },
  { key: 'actQuarter', label: 'ACT Fibre', unit: '₹ per plan period', def: 247446, min: 0, max: 100000000 },
  { key: 'afternoon', label: 'Afternoon', unit: '₹ per meal', def: 7000, min: 0, max: 10000000, whole: true },
  { key: 'evening', label: 'Evening', unit: '₹ per meal', def: 8000, min: 0, max: 10000000, whole: true },
];
export const FIELD_KEYS = FIELDS.map(f => f.key);
export const fieldOf = key => FIELDS.find(f => f.key === key);

export const menuOn = (app, id) => !(app && app.menus && app.menus[id] === false);
// Which menu switch covers an access module (see permissions.js).
export const menuOfModule = m => (m === 'water' ? 'rent' : m === 'internet' ? 'act' : m);

// The value in force for a month: the newest saved month on or before it. null = not set, use the built-in value.
export function amountFor(app, month, key) {
  const rates = (app && app.rates) || {};
  const hit = Object.keys(rates).filter(m => m <= month && Number.isInteger(rates[m][key])).sort().pop();
  return hit ? rates[hit][key] : null;
}
export const labelFor = (app, key) => (app && app.labels && app.labels[key]) || null;

const fail = msg => { const e = new Error(msg); e.name = 'ValidationError'; e.code = 'validation'; throw e; };

export const isMonthKey = m => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

export function parseRupees(text, key) {
  const f = fieldOf(key); const s = String(text).trim();
  const pattern = f.whole ? /^\d{1,9}$/ : /^\d{1,9}(\.\d{1,2})?$/;
  const paise = pattern.test(s) ? Math.round(Number(s) * 100) : NaN;
  if (!(paise >= f.min && paise <= f.max)) fail(`${f.label}: enter ${f.whole ? 'a whole amount' : 'an amount'} from ${f.min / 100} to ${(f.max / 100).toLocaleString('en-IN')}.`);
  return paise;
}

// Keep only real overrides: trimmed, 1-40 characters, not equal to the built-in name, and no two fields sharing a name.
export function cleanLabels(labels) {
  const out = {}; const seen = new Set();
  FIELDS.forEach(f => {
    const raw = labels && labels[f.key];
    const v = raw === undefined || raw === null ? '' : String(raw).trim();
    if (v.length > 40) fail(`${f.label}: a name can be at most 40 characters.`);
    const shown = (v || f.label).toLowerCase();
    if (seen.has(shown)) fail(`Two fields cannot share the name "${v || f.label}".`);
    seen.add(shown);
    if (v && v !== f.label) out[f.key] = v;
  });
  return out;
}

export function cleanAmounts(amounts) {
  const out = {};
  Object.keys(amounts || {}).forEach(k => {
    const f = fieldOf(k); const v = amounts[k];
    if (!f) fail('Unknown field.');
    if (!Number.isInteger(v) || v < f.min || v > f.max || (f.whole && v % 100 !== 0)) fail(`${f.label}: that amount is not allowed.`);
    out[k] = v;
  });
  return out;
}

export function cleanMenu(id, on) {
  if (!MENU_IDS.includes(id) || typeof on !== 'boolean') fail('Unknown menu setting.');
  return { id, on };
}
