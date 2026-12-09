// Error monitoring that cannot carry personal data.
// A report holds only: the error kind (e.g. "TypeError"), a Firebase/app error code (e.g. "permission-denied"),
// the source file name and line, the environment and app version. It NEVER includes the error message, stack text,
// page address, user id, household id, names, notes or amounts, because messages can echo whatever was being typed.
// Nothing is sent unless the environment sets flags.errorReportUrl (https only). Reports are limited per page load.
import { SCHEMA_VERSION, RULES_VERSION } from './version.js';

const MAX_REPORTS = 5;
let sent = 0; const seen = new Set();

// Keep only a plain file name and line, e.g. "app.js:123". Anything else becomes "unknown".
export function whereFrom(file, line) {
  const base = String(file || '').split(/[?#]/)[0].split('/').pop();
  if (!/^[A-Za-z0-9._-]{1,60}\.(js|html)$/.test(base)) return 'unknown';
  const n = Number(line);
  return Number.isInteger(n) && n > 0 && n < 100000 ? base + ':' + n : base;
}

const safeToken = (v, max) => (typeof v === 'string' && /^[A-Za-z0-9_./-]{1,}$/.test(v) ? v.slice(0, max) : undefined);

// Build the report from an error-like value. The message is deliberately ignored.
export function describeError(err, file, line, ctx = {}) {
  const e = err && typeof err === 'object' ? err : {};
  const rep = { kind: safeToken(e.name, 40) || 'Error', where: whereFrom(file, line), env: safeToken(ctx.env, 20) || 'unknown', schema: SCHEMA_VERSION, rules: RULES_VERSION };
  const code = safeToken(e.code, 60); if (code) rep.code = code;
  return rep;
}

export function shouldSend(url, rep) {
  if (!url || !/^https:\/\//.test(url)) return false;
  if (sent >= MAX_REPORTS) return false;
  const key = rep.kind + '|' + rep.code + '|' + rep.where;
  if (seen.has(key)) return false;
  seen.add(key); sent++; return true;
}

export function report(url, rep, nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!shouldSend(url, rep) || !nav || typeof nav.sendBeacon !== 'function') return false;
  try { return nav.sendBeacon(url, JSON.stringify(rep)); } catch (e) { return false; }
}

// Test helper: forget what was sent so a test can start clean.
export function _reset() { sent = 0; seen.clear(); }

export function installMonitor({ url, env } = {}, target = typeof window !== 'undefined' ? window : null) {
  if (!target || !url) return false;                                  // no endpoint configured: do nothing at all
  target.addEventListener('error', ev => report(url, describeError(ev && ev.error, ev && ev.filename, ev && ev.lineno, { env })));
  target.addEventListener('unhandledrejection', ev => report(url, describeError(ev && ev.reason, '', 0, { env })));
  return true;
}
