// Decides which environment this page is running in and exposes its config and feature flags.
//   localhost, 127.0.0.1, [::1], *.localhost  -> development
//   a host name containing "staging"          -> staging
//   anything else                             -> production
// On localhost only, ?env=development|staging|production picks another environment and ?mode=demo forces Demo mode.
import * as development from './config/development.js';
import * as staging from './config/staging.js';
import * as production from './config/production.js';

const ALL = { development, staging, production };
const isLocal = h => h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h.endsWith('.localhost');

export function pickEnv(hostname, search = '') {
  const host = String(hostname || '').toLowerCase();
  if (isLocal(host)) {
    const m = /[?&]env=(development|staging|production)\b/.exec(search);
    return m ? m[1] : 'development';
  }
  return host.includes('staging') ? 'staging' : 'production';
}

const loc = typeof location !== 'undefined' ? location : { hostname: 'localhost', search: '' };
export const ENV = pickEnv(loc.hostname, loc.search);
const demoForced = isLocal(String(loc.hostname).toLowerCase()) && /[?&]mode=demo\b/.test(loc.search || '');

export const active = ALL[ENV];
export const activeFlags = { ...active.flags, ...(demoForced ? { liveSync: false } : {}) };
