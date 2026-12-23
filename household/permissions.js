// Owner-based access control: which modules a person may see or change in a household.
// Pure functions, no browser or Firebase needed, so the same logic is tested on its own and used by the UI and the demo store.
// The REAL protection is firestore.rules (same defaults, same levels). This file only decides what to show.

export const MODULES = ['food', 'rent', 'water', 'electricity', 'internet'];
export const LEVELS = ['off', 'view', 'edit'];
export const MODULE_LABELS = { food: 'Food', rent: 'Rent', water: 'Water', electricity: 'Electricity', internet: 'Internet' };

// A tenant with no settings yet: bills stay editable, but the owner's food is hidden (food is private to the owner by default).
export const DEFAULT_MODULES = { food: 'off', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' };
// Quick presets for the owner's Access panel and invites.
export const PRESETS = {
  'bills-only': { food: 'off', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' },
  'view-only': { food: 'off', rent: 'view', water: 'view', electricity: 'view', internet: 'view' },
  'everything': { food: 'edit', rent: 'edit', water: 'edit', electricity: 'edit', internet: 'edit' },
};

import { menuOn } from './appsettings.js';

// The bill category stored in Firestore ('act') belongs to the internet module.
export const moduleOfBill = cat => (cat === 'act' ? 'internet' : cat);

// Is this a well-formed modules map (known keys, known levels)? Mirrors okModules() in firestore.rules.
export function isValidModules(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  return Object.keys(m).every(k => MODULES.includes(k) && LEVELS.includes(m[k]));
}

// Fill gaps with the defaults. Unknown or wrong values are ignored (treated as the default), never as extra access.
export function normalizeModules(m) {
  const out = { ...DEFAULT_MODULES };
  if (m && typeof m === 'object') MODULES.forEach(k => { if (LEVELS.includes(m[k])) out[k] = m[k]; });
  return out;
}

// member: a members/{uid} record ({ role, status, modules }). Returns 'off' | 'view' | 'edit'.
export function levelOf(member, module, isOwner) {
  if (!member || member.status !== 'active' || !MODULES.includes(module)) return 'off';
  if (isOwner || member.role === 'owner') return 'edit';
  return normalizeModules(member.modules)[module];
}
export const can = (member, module, need, isOwner) => {
  const l = levelOf(member, module, isOwner);
  return need === 'edit' ? l === 'edit' : l === 'view' || l === 'edit';
};
// Is this a person who can see at least one of the modules for a screen?
export const canSeeAny = (member, modules, isOwner) => modules.some(m => can(member, m, 'view', isOwner));

// Which app screens (menu ids) the person may open. Home, Other expenses and Household are always available.
// `app` holds the owner's menu switches (see appsettings.js). The Settings screen itself is for the owner only.
export function visibleScreens(member, isOwner, app) {
  const v = m => can(member, m, 'view', isOwner);
  const out = ['home', 'other', 'household'];
  if (v('food')) out.push('food');
  if (v('rent') || v('water')) out.push('rent');
  if (v('electricity')) out.push('electricity');
  if (v('internet')) out.push('act');
  const shown = out.filter(id => menuOn(app, id));
  if (member && member.status === 'active' && (isOwner || member.role === 'owner')) shown.push('settings');
  return shown;
}
