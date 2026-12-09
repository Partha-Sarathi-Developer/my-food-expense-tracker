# Multi-tenant task list

A tenant is a household. Tasks are grouped by phase and ordered so each phase can ship on its own. Tick a box when the work is merged and tested.

## Phase 1: Data and security foundation
- [x] Add a household identifier to every household document and query.
- [x] Rename the Wi-Fi bill to a per-household internet bill with a configurable provider name. (setting and label done; editing screen is Phase 3)
- [x] Allow a user to belong to several households and store an "active household" choice. (rules and store; switcher is Phase 3)
- [x] Define roles (owner, member, former member) in the security rules.
- [~] Bind each invite to one household and limit invite creation and failed attempts. (bound, 3-day cap, no listing; real rate limiting needs App Check or a Cloud Function)
- [x] Add rules tests: a member of household A can never read or write household B.
- [x] Add rules tests for role changes, removed members and invite abuse.
- [x] Confirm personal meal ticks stay unreadable by household owners (test).
- [~] One-time migration: schema 1 to 2 upgrade of existing households is done and tested (migrateHousehold); importing the old single-browser personal tracker data into a household is not done.

## Phase 2: Accounts and membership
- [~] Add email-link sign-in for roommates without Google accounts. (code and sign-in form done; needs "Email link" enabled in Firebase Authentication and a real-inbox test)
- [x] Add ownership transfer so a household survives its owner leaving. (rules, store, "Make owner" button, tests)
- [x] Make member removal cut access immediately and keep their name on old expenses (test).
- [x] Add export-my-data and delete-my-account. (Download my data, Leave household, Delete my account)

## Phase 3: Interface
- [x] Add a household switcher and show the household name on every screen. (switcher, "Add another household", name and role badge on the household screen)
- [x] Build the onboarding flow: create or join, add members, add first bills. (create or join screen, then an owner checklist until a roommate is invited and a bill saved)
- [~] Make bill categories configurable per household. (internet provider name, electricity rate and internet cycle are configurable; the four category types are still fixed)
- [x] Add unequal splits with per-person weights in the screen. (weights 1 to 20 per person on food and bills)
- [x] Add a month lock for settled months. (owner locks or unlocks; enforced in the rules)
- [x] Show a role badge and hide owner-only actions from members.
- [~] Keep the offline queue and show clear sync status. (unchanged from before; not re-tested offline in this phase)

## Phase 4: Configuration
- [x] Split Firebase config into development, staging and production files. (household/config/*.js, chosen by host name in household/env.js; staging and development are Demo until their Firebase projects exist in Phase 6)
- [x] Move currency, locale and default split rule into household settings. (owner settings, validated by the rules)
- [x] Keep demo mode and live mode behind a feature flag. (flags.liveSync, demoFallbackOnError, emailLink per environment)
- [x] Document every setting in HOUSEHOLD-SETUP.md.

## Phase 5: Testing and CI
- [x] Add Playwright end-to-end tests with two households side by side. (tests/e2e-phase5.cjs, Demo mode)
- [x] Add a concurrency test for two members editing the same bill. (rules, Demo store and browser; found and fixed a stale-version bug after a first save)
- [~] Run the unit, rules and end-to-end suites in CI on every change. (.github/workflows/ci.yml written; it has not run on GitHub yet, so first-run problems are possible)
- [x] Make sure no names, emails or amounts appear in URLs, logs or analytics. (static scan plus browser check; verified in Demo mode, live Firebase traffic itself was not inspected)

## Phase 6: Deployment and operations
- [~] Create separate Firebase projects for staging and production. (repo side done: staging config slot, deploy guard that refuses a missing or shared project, setup steps in OPERATIONS.md; the staging project itself needs your Firebase account)
- [~] Publish rules from the command line in CI instead of pasting them by hand. (.github/workflows/deploy.yml, manual run with tests first and production approval; needs the service-account secret and has not run yet)
- [~] Host over https and set authorized domains per environment. (hosting block with HSTS and security headers, CSP in report-only mode; authorized domains are a console step listed in OPERATIONS.md)
- [~] Set budget alerts and quotas. (runbook and gcloud commands written; needs the Blaze plan and your Google Cloud account, nothing set yet)
- [~] Schedule Firestore backups and rehearse a restore. (schedule commands and a rehearsal checklist written; not run, needs Blaze and a staging database)
- [x] Add error monitoring that excludes personal data. (household/monitor.js, off until errorReportUrl is set; sends only kind, code, file:line, environment and versions)
- [x] Version the rules and data schema together. (household/version.js, rules header and OPERATIONS.md changelog, checked by a test)

## Phase 7: Rollout
- [~] Run a pilot with two or three households. (plan, pilot gate in the rules and go/no-go targets in ROLLOUT.md; the pilot itself needs real households and has not started)
- [~] Collect feedback on roles and splits. (in-app role explanation and feedback form, per-person export and delete, organiser summary tool; no feedback collected yet)
- [~] Widen access. (staged plan and the open/closed switch are ready; the decision depends on pilot results, so nothing is widened)
