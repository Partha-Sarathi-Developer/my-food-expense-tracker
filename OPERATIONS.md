# Operations runbook

How TenantTrack is deployed, watched and recovered. Items marked **needs your account** can only be done by someone signed in to the Firebase console, Google Cloud console or GitHub settings. Nothing in this file has been run against a real staging project yet, because none exists.

## 1. Environments

| | Development | Staging | Production |
|---|---|---|---|
| Served from | `localhost` | a host containing `staging` | your real domain |
| Firebase project | none (Demo mode) | its own project (**needs your account**) | `roomate-expenses-3f5b4` |
| App config | `household/config/development.js` | `household/config/staging.js` | `household/config/production.js` |
| GitHub environment | none | `staging` | `production` (with required reviewers) |

### Create the staging project (needs your account)
1. Firebase console > Add project (for example `tenanttrack-staging`). Do not reuse the production project.
2. Build > Firestore Database > Create database. Build > Authentication > Sign-in method > turn on Google (and Email link if you want it).
3. Project settings > Your apps > add a Web app > copy its config into `household/config/staging.js`.
4. Authentication > Settings > **Authorized domains**: add only the staging site's domains (`<project>.web.app`, `<project>.firebaseapp.com`, any custom staging domain). Keep `localhost` only on projects you test locally against.
5. Do the same checks for production: its Authorized domains list should hold only production domains.

## 2. Hosting over https

`firebase.json` has a `hosting` block. Firebase Hosting serves only https and redirects http to https. The block adds:
- `Strict-Transport-Security` (browsers refuse plain http for a year), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Permissions-Policy`.
- `Referrer-Policy: no-referrer`, so an invite link (`?join=<household>.<code>`) is never sent to another site.
- `Content-Security-Policy-Report-Only`: violations show in the browser console but nothing is blocked. After one clean pass on staging (sign in, add food, save a bill, lock a month, leave and rejoin) rename the header to `Content-Security-Policy` in `firebase.json` and redeploy. If you set `errorReportUrl`, add that origin to `connect-src` first.
- `Cache-Control: no-cache`, so a deploy takes effect at the next load.

## 3. Deploying from the command line

Deploys run from GitHub: Actions > **Deploy** > Run workflow > pick `staging` or `production` (production only runs from `main` and waits for a reviewer). The workflow runs the unit and rules tests first, checks that the environment's config points at its own project (`tests/check-env-config.cjs`), then runs `firebase deploy --only firestore:rules,hosting`.

One-time setup per environment (**needs your account**):
1. Google Cloud console > IAM > Service accounts > create `tenanttrack-deployer` in that environment's project with roles **Firebase Rules Admin** and **Firebase Hosting Admin**. Create a JSON key.
2. GitHub > Settings > Environments > create `staging` and `production`. In each add the secret `FIREBASE_SERVICE_ACCOUNT` (the JSON key) and the variable `FIREBASE_PROJECT_ID`. On `production` add Required reviewers.
3. Delete the downloaded key file from your computer.

To deploy by hand instead: `npx firebase-tools login`, then `npx firebase-tools deploy --only firestore:rules,hosting --project <id>`.

**Rollback:** run the Deploy workflow from an earlier commit or tag (Run workflow > choose that ref; production still needs `main`, so revert on `main` instead). Firebase console > Firestore > Rules > history also lets you re-publish an earlier version.

## 4. Budget alerts and quotas (needs your account)

Budgets need the Blaze (pay as you go) plan. The Spark plan has no billing, so it cannot overspend but has hard daily limits (about 50,000 reads and 20,000 writes) and Firestore stops serving when they are hit.

1. Google Cloud console > Billing > Budgets & alerts > Create budget, scoped to the project, with alerts at 50%, 90% and 100%, e-mailed to at least two people. Command line equivalent (check flags with `gcloud billing budgets create --help`):
   `gcloud billing budgets create --billing-account=<ID> --display-name="TenantTrack production" --budget-amount=10USD --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 --filter-projects=projects/<PROJECT_NUMBER>`
2. A budget only alerts; it does not stop spending. To cap it, wire the budget to a Pub/Sub topic and a small function that disables billing (Google's "Disable billing with notifications" guide), and test it on staging first.
3. Quotas: Google Cloud console > IAM & Admin > Quotas. Lower the per-user and per-minute API quotas for the Firestore and Identity Toolkit APIs to a few times your normal traffic so a runaway client cannot run up a bill.
4. Firebase console > App Check: register the web app (reCAPTCHA Enterprise) and monitor before enforcing. This is also what makes invite-code guessing expensive (Phase 1 left that open).

## 5. Backups and restore (needs your account, Blaze plan)

Schedule (daily, keep 14 days) and optional point-in-time recovery (7 days of any-second restore):
```
gcloud firestore backups schedules create --database="(default)" --recurrence=daily --retention=14d --project=<id>
gcloud firestore databases update --database="(default)" --enable-pitr --project=<id>
```
Check the exact flags with `gcloud firestore backups schedules create --help` for your gcloud version.

**Restore rehearsal (do this once on staging, then every quarter):**
1. Create some households, food entries and bills on staging. Note one household's total and member list.
2. `gcloud firestore backups list --project=<id>` and pick a backup.
3. Restore into a NEW database, never over the live one: `gcloud firestore databases restore --source-backup=projects/<id>/locations/<loc>/backups/<backup-id> --destination-database=restore-test --project=<id>`
4. Check the restored data in the console: the household, members, a food entry and a bill are present and the totals match step 1.
5. Delete the `restore-test` database, then write the date and the result below.

| Date | Environment | Result | Who |
|---|---|---|---|
| not yet run | | | |

Each member can also download their own data (Household > Download my data). That is a convenience copy, not a backup of the household.

## 6. Error monitoring without personal data

`household/monitor.js` is off until `flags.errorReportUrl` is set in the environment's config file to an https endpoint you control. When on, a failed page sends one small beacon containing only: error kind (for example `TypeError`), a short error code (for example `permission-denied`), the file name and line, the environment, and the schema and rules versions. It never sends the error message, a stack, the page address, ids, names, notes or amounts, and it sends at most 5 distinct reports per page load. `tests/monitor.test.js` checks this. Pick a receiver that does not log IP addresses or user agents beyond what you need (for example a small Cloud Function that writes the five fields to a log), and do not add a third-party SDK that collects more.

## 7. Versions: rules and data schema move together

`household/version.js` holds `SCHEMA_VERSION` (what households are stamped with) and `RULES_VERSION`. The first lines of `firestore.rules` say `Rules version: N (data schema M)`. `tests/ops-config.test.js` fails if the three disagree or if the changelog below has no row for the current version. To change either: bump both numbers, edit the rules header, add a row here, run `npm run test:all`, deploy.

| Rules | Schema | Change |
|---|---|---|
| 1 | 1 | Original household rules: members, invites, versioned writes |
| 2 | 2 | Tenant isolation: `householdId` on every document, owner backfill of old data, `users/{uid}` index |
| 3 | 2 | Accounts and interface: ownership transfer, leave, delete account, month lock, share weights, owner settings |
| 4 | 2 | Settings validated: currency, number format and default split rule limited to the supported lists |
| 5 | 2 | Rollout: optional pilot gate on creating households (config/rollout, pilotEmails), pilot feedback notes |
| 9 | 3 | Your own bill columns, their monthly amounts and your internet menu name: `users/{uid}/billColumns`, `billAmounts` and `prefs`, readable and writable only by that person |
| 8 | 3 | Bug fixes: View-only Food still lets a person save their own meal ticks; a returning member needs a text display name; the owner can remove but not re-activate a member; share weights limited to whole numbers 1 to 20 |
| 7 | 3 | Owner Settings screen: households/{id}/settings/app (menu switches, field names) and households/{id}/rates/{month} (standard amounts), owner-only writes; a switched-off menu refuses new or changed entries |
| 6 | 3 | Owner-based access control: per-tenant modules (food, rent, water, electricity, internet = off/view/edit) on members/{uid}.modules and on invites; owner-only writes; food and each bill gated by level; personal meal sync follows the food setting |

## 8. If something goes wrong

- **People see "Not allowed" after an update:** the rules and the app are out of step. Deploy rules first, then hosting (the Deploy workflow does both in that order).
- **Sign-in fails with "unauthorized domain":** add the site's domain under Authentication > Settings > Authorized domains for that project.
- **A household owner left or lost access:** only that household's members can change it. Do not edit data by hand in the console; ask a remaining member to be made owner by the current owner, or restore from a backup into a new database and compare.
- **Rules deployed by mistake:** re-publish the previous version from the Rules history (Firebase console), then fix forward in a new commit.
