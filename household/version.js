// The data schema and the Firestore rules are versioned together. Bump both here when either changes, update the
// "Rules version" line at the top of firestore.rules, and add a row to the changelog in OPERATIONS.md.
// tests/ops-config.test.js fails if these drift apart.
export const SCHEMA_VERSION = 3;   // households/{id}.schemaVersion written on creation and by the owner's backfill
export const RULES_VERSION = 6;    // firestore.rules revision that understands that schema
