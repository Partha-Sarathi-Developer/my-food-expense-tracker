// The Firebase web config for the current environment. Edit household/config/production.js (live), staging.js or development.js,
// not this file. See HOUSEHOLD-SETUP.md ("Environments and settings"). Leave a config as null to run in Demo mode.
import { active } from './env.js';
export const firebaseConfig = active.firebaseConfig;
