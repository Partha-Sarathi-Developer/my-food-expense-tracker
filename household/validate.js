// Shared validation and error types. The same checks are repeated server-side in firestore.rules.
import { CATEGORIES } from './split.js';

export class ConflictError extends Error {
  constructor(msg) { super(msg || 'This was changed by someone else. Review the latest values and try again.'); this.code = 'conflict'; }
}
export class PermissionError extends Error {
  constructor(msg) { super(msg || 'You do not have permission to do that.'); this.code = 'permission'; }
}
export class ValidationError extends Error {
  constructor(msg) { super(msg); this.code = 'invalid'; }
}

export const MAX_PAISE = 1000000000; // Rs 1 crore: a sanity limit, not a business rule
const isPaise = v => Number.isInteger(v) && v >= 0 && v <= MAX_PAISE;
const isDate = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
export const isMonth = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

function checkPeople(paidBy, participants) {
  if (typeof paidBy !== 'string' || !paidBy) throw new ValidationError('Choose who paid.');
  if (!Array.isArray(participants) || participants.length < 1 || participants.length > 20) throw new ValidationError('Choose at least one person to split with.');
  if (participants.some(p => typeof p !== 'string' || !p)) throw new ValidationError('Invalid participant list.');
}

import { CURRENCIES, LOCALES, SPLIT_RULES } from './split.js';

// Household display choices (currency, locale, default split rule). Returns only the keys that were given.
export function cleanChoices(p) {
  const out = {};
  if (p.currency !== undefined) { if (!CURRENCIES.includes(p.currency)) throw new ValidationError('Choose a supported currency.'); out.currency = p.currency; }
  if (p.locale !== undefined) { if (!LOCALES.includes(p.locale)) throw new ValidationError('Choose a supported number format.'); out.locale = p.locale; }
  if (p.defaultSplit !== undefined) { if (!SPLIT_RULES.includes(p.defaultSplit)) throw new ValidationError('Choose a supported default split.'); out.defaultSplit = p.defaultSplit; }
  return out;
}

export const FEEDBACK_TOPICS = ['roles', 'splits', 'other'];
// Pilot feedback: a topic, a 1 to 5 rating and a short optional comment (at most 500 characters).
export function cleanFeedback(f) {
  const x = f || {};
  if (!FEEDBACK_TOPICS.includes(x.topic)) throw new ValidationError('Choose what your feedback is about.');
  const rating = Number(x.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ValidationError('Choose a rating from 1 to 5.');
  const comment = String(x.comment === undefined || x.comment === null ? '' : x.comment).trim();
  if (comment.length > 500) throw new ValidationError('Please keep your comment to 500 characters.');
  return { topic: x.topic, rating, comment };
}

export const MAX_WEIGHT = 20;
// Optional unequal split: whole-number weights 1..20 per participant. Returns undefined when everyone counts equally,
// so a plain equal split never stores a weights field.
export function cleanWeights(w, participants) {
  if (w === undefined || w === null) return undefined;
  if (typeof w !== 'object' || Array.isArray(w)) throw new ValidationError('Invalid share weights.');
  const out = {}; let uneven = false;
  for (const id of participants) {
    const v = w[id] === undefined ? 1 : w[id];
    if (!Number.isInteger(v) || v < 1 || v > MAX_WEIGHT) throw new ValidationError('Share weights must be whole numbers from 1 to ' + MAX_WEIGHT + '.');
    out[id] = v; if (v !== 1) uneven = true;
  }
  return uneven ? out : undefined;
}

// Returns the cleaned food entry (only known fields) or throws ValidationError.
export function cleanFood(e) {
  if (!e || typeof e !== 'object') throw new ValidationError('Missing food entry.');
  if (!isDate(e.date)) throw new ValidationError('Enter a valid date.');
  if (!Number.isInteger(e.amountPaise) || e.amountPaise <= 0 || e.amountPaise > MAX_PAISE) throw new ValidationError('Enter an amount greater than zero.');
  checkPeople(e.paidBy, e.participants);
  const note = typeof e.note === 'string' ? e.note.trim().slice(0, 120) : '';
  const participants = [...new Set(e.participants)];
  const weights = cleanWeights(e.weights, participants);
  return { date: e.date, month: e.date.slice(0, 7), amountPaise: e.amountPaise, paidBy: e.paidBy, participants, note, ...(weights ? { weights } : {}) };
}

// Returns the cleaned bill (only the fields its category uses) or throws ValidationError.
export function cleanBill(category, d) {
  if (!CATEGORIES.includes(category)) throw new ValidationError('Unknown bill type.');
  if (!d || typeof d !== 'object') throw new ValidationError('Missing bill data.');
  checkPeople(d.paidBy, d.participants);
  const out = { paidBy: d.paidBy, participants: [...new Set(d.participants)] };
  const weights = cleanWeights(d.weights, out.participants); if (weights) out.weights = weights;
  if (category === 'act') {
    if (!isPaise(d.quarterPaise) || d.quarterPaise === 0) throw new ValidationError('Enter the ACT Fibre amount.');
    const c = d.cycleMonths === undefined ? 3 : d.cycleMonths;
    if (!Number.isInteger(c) || c < 1 || c > 12) throw new ValidationError('Billing cycle must be 1 to 12 months.');
    out.quarterPaise = d.quarterPaise; out.cycleMonths = c;
    return out;
  }
  if (!isPaise(d.totalPaise)) throw new ValidationError('Enter a valid amount.');
  out.totalPaise = d.totalPaise;
  if (category === 'electricity') {
    const prev = Number(d.prevReading), curr = Number(d.currReading);
    if (!Number.isFinite(prev) || !Number.isFinite(curr) || prev < 0 || curr < prev) throw new ValidationError('Current reading must not be lower than the previous reading.');
    if (!isPaise(d.ratePaise) || d.ratePaise === 0) throw new ValidationError('Enter a valid rate per unit.');
    out.prevReading = prev; out.currReading = curr; out.ratePaise = d.ratePaise;
  }
  return out;
}

export function cleanName(n, what) {
  const s = typeof n === 'string' ? n.trim() : '';
  if (!s || s.length > 60) throw new ValidationError((what || 'Name') + ' must be 1 to 60 characters.');
  return s;
}
