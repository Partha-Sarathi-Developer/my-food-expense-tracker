// Pure money logic for the household feature. No DOM, no network, no Firebase.
// All amounts are integer paise (1 rupee = 100 paise) so shares always add up exactly.

export const CATEGORIES = ['rent', 'water', 'electricity', 'act'];
export const DEFAULTS = { rentPaise: 700000, waterPaise: 30000, electricityRatePaise: 800, actQuarterPaise: 247446, actCycleMonths: 3 };

// Rupees (number or string such as "2,474.46" or "12,50") -> integer paise, or NaN when invalid.
// The shape decides, not the chosen number format: a final "." or "," followed by one or two digits is the decimal mark,
// and the other character may only group thousands (1,234.50, 1.234,50, 1,00,000). Anything else is refused.
export function toPaise(value) {
  if (value === null || value === undefined) return NaN;
  const s = String(value).replace(/[\s₹$€£]/g, '');
  const [, whole, mark, decimals = ''] = /^(.*?)(?:([.,])(\d{1,2}))?$/.exec(s);
  const sep = mark === ',' ? '\\.' : ',';
  if (!new RegExp(`^(\\d+|\\d{1,3}(${sep}\\d{3})+|\\d{1,2}(${sep}\\d{2})+${sep}\\d{3})$`).test(whole)) return NaN;
  return Number(whole.replace(/[.,]/g, '')) * 100 + Number((decimals + '00').slice(0, 2));
}

// Household display settings. Money is always stored as integer minor units (paise); only the display changes.
// Only two-decimal currencies and Latin-digit locales are offered, so amounts always read as 1,234.50.
export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD'];
export const LOCALES = ['en-IN', 'en-US', 'en-GB', 'en-AU', 'en-CA', 'de-DE', 'fr-FR', 'es-ES'];
export const SPLIT_RULES = ['everyone', 'payer'];   // default people ticked on a new entry: everyone, or just the payer

let nf = null, cfg = { currency: 'INR', locale: 'en-IN' };
export function setFormat({ currency, locale } = {}) {
  cfg = { currency: CURRENCIES.includes(currency) ? currency : 'INR', locale: LOCALES.includes(locale) ? locale : 'en-IN' };
  nf = new Intl.NumberFormat(cfg.locale, { style: 'currency', currency: cfg.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
setFormat();
export function currencySymbol() {
  const part = nf.formatToParts(0).find(x => x.type === 'currency');
  return part ? part.value : cfg.currency;
}

// Integer paise -> "₹1,234.50" (symbol, grouping and decimal mark follow the household's currency and locale).
export function fmt(paise) {
  const n = Number(paise) || 0;
  const abs = Math.abs(Math.round(n));
  return (n < 0 ? '-' : '') + nf.format(abs / 100);
}

// Split totalPaise among memberIds in proportion to weights (default 1 each) using the
// largest-remainder method: floor each share, then hand the leftover paise out one at a time
// to the biggest fractional remainders (ties broken by id order). Sum always equals total.
export function splitPaise(totalPaise, memberIds, weights = {}) {
  const ids = [...new Set(memberIds)].sort();
  const out = {};
  if (!ids.length) return out;
  const total = Math.max(0, Math.round(totalPaise));
  const w = ids.map(id => (Number.isInteger(weights[id]) && weights[id] > 0 ? weights[id] : 1));
  const sumW = w.reduce((a, b) => a + b, 0);
  const parts = ids.map((id, i) => {
    const num = total * w[i];
    return { id, base: Math.floor(num / sumW), rem: num % sumW };
  });
  let leftover = total - parts.reduce((a, p) => a + p.base, 0);
  [...parts].sort((a, b) => b.rem - a.rem || (a.id < b.id ? -1 : 1)).forEach(p => {
    if (leftover > 0) { p.base += 1; leftover -= 1; }
  });
  parts.forEach(p => { out[p.id] = p.base; });
  return out;
}

// Electricity: units used x rate (paise per unit). Readings may be decimals.
export function electricityTotalPaise(prevReading, currReading, ratePaise) {
  if (prevReading === '' || currReading === '' || prevReading === null || currReading === null) return NaN;
  const prev = Number(prevReading), curr = Number(currReading);
  if (!Number.isFinite(prev) || !Number.isFinite(curr) || prev < 0 || curr < prev) return NaN;
  return Math.round((curr - prev) * ratePaise);
}

// ACT Fibre is billed per quarter; one month's share of it.
export function actMonthlyPaise(quarterPaise, cycleMonths = 3) {
  return Math.round(quarterPaise / cycleMonths);
}

// The amount a bill document contributes this month (the amount that is split between roommates).
export function billAmountPaise(category, data) {
  if (!data) return 0;
  if (category === 'act') return actMonthlyPaise(data.quarterPaise || 0, data.cycleMonths || 3);
  return Number(data.totalPaise) || 0;
}

// Per-member paid / share / balance for a list of items. Each item is
// { amountPaise, paidBy, participants, weights? } and is split on its own.
// balance = paid - share: positive means the household owes this member.
export function ledger(items) {
  const res = {};
  const row = id => (res[id] = res[id] || { paid: 0, share: 0, balance: 0 });
  items.forEach(it => {
    if (!it || !(it.amountPaise > 0) || !it.participants || !it.participants.length) return;
    row(it.paidBy).paid += it.amountPaise;
    const shares = splitPaise(it.amountPaise, it.participants, it.weights || {});
    Object.keys(shares).forEach(id => { row(id).share += shares[id]; });
  });
  Object.values(res).forEach(r => { r.balance = r.paid - r.share; });
  return res;
}

// Add ledgers together (for the combined position). Food and bills are still computed separately first.
export function mergeLedgers(...ledgers) {
  const res = {};
  ledgers.forEach(l => Object.keys(l).forEach(id => {
    const r = (res[id] = res[id] || { paid: 0, share: 0, balance: 0 });
    r.paid += l[id].paid; r.share += l[id].share; r.balance += l[id].balance;
  }));
  return res;
}

// Greedy settle-up: debtors pay creditors until all balances are zero. Deterministic.
export function suggestSettlements(ledgerMap) {
  const cred = [], debt = [];
  Object.keys(ledgerMap).sort().forEach(id => {
    const b = ledgerMap[id].balance;
    if (b > 0) cred.push({ id, amt: b }); else if (b < 0) debt.push({ id, amt: -b });
  });
  cred.sort((a, b) => b.amt - a.amt || (a.id < b.id ? -1 : 1));
  debt.sort((a, b) => b.amt - a.amt || (a.id < b.id ? -1 : 1));
  const out = [];
  let i = 0, j = 0;
  while (i < debt.length && j < cred.length) {
    const pay = Math.min(debt[i].amt, cred[j].amt);
    if (pay > 0) out.push({ from: debt[i].id, to: cred[j].id, amountPaise: pay });
    debt[i].amt -= pay; cred[j].amt -= pay;
    if (debt[i].amt === 0) i++;
    if (cred[j].amt === 0) j++;
  }
  return out;
}

export function prevMonthKey(key) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
