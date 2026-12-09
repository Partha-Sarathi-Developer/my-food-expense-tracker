// Feature flags for the current environment (see household/env.js and household/config/*.js).
import { ENV, activeFlags } from './env.js';
export const flags = activeFlags;
export { ENV };
