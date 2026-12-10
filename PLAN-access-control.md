# Owner-based customization and access control: technical plan

Status: APPROVED AND BUILT. One decision changed at approval: the owner food is hidden from other tenants by default, including existing members with no setting (D4, as built). The tests are tests/permissions.test.js, the "access:" cases in tests/firestore-rules.test.js, tests/e2e-access.cjs (Demo mode) and tests/e2e-access-firebase.cjs (real store and rules in the emulators).

## 1. Where the code stands today

A household is a tenant. Already in place (multi-tenant phases 1-7): owner and member roles, one household per data tree, data isolation between households in `firestore.rules`, live listeners, invites, month lock, personal meal ticks private to their owner.

Gaps against this request:

| # | Gap | Evidence in the current code |
|---|-----|------------------------------|
| G1 | No per-tenant modules. Every active member sees everything. | `foodEntries` and `months/*/bills/*` rules use only `isMember(hid)` |
| G2 | Food entries and every bill are readable by every member | `allow read: if isMember(hid)` |
| G3 | Any member can create or edit any bill | bill `create/update` only needs `isMember(hid)` |
| G4 | The app menu is not permission-aware (Food, Rent & Water, Electricity, ACT Fibre are always shown) | `menu/menu.js` has a fixed list |
| G5 | The owner has no screen to configure access | no UI, no field |
| G6 | A listener that loses access blanks the whole household view | `subscribe()` sets one `denied` flag for all collections |
| G7 | Personal meal sync ignores the household's rules | `users/{uid}/meals` has no household check |

## 2. Decisions and assumptions (please confirm or change)

| ID | Decision | Why |
|----|----------|-----|
| D1 | **Modules**: `food`, `rent`, `water`, `electricity`, `internet` (the ACT Fibre bill). The other-expenses screen stays personal and always visible. | These are the items named in the request |
| D2 | **Three access levels per module**: `off` (invisible, no access), `view` (read only), `edit` (read and write). The owner always has `edit` on everything and cannot change their own. | "Appropriate access for each tenant" needs more than on/off |
| D3 | **Stored on the member document**: `households/{hid}/members/{uid}.modules = { food, rent, water, electricity, internet }`. Only the owner can write it. | Real-time already works for member documents; no extra document lookup in the rules |
| D4 | **Defaults**: AS BUILT (changed at approval): a tenant with no `modules` field gets the four bills at `edit` and food `off`. New invites carry modules chosen by the owner; the suggested preset is `food: off`, bills `edit`. The owner always has everything. Existing tenants therefore lose sight of the owner food the day the rules ship, which is the intent. | No surprise lockout; matches "other tenants do not need my food" for new tenants |
| D5 | **Self-grant is impossible**: a tenant cannot write `modules`, and a joining tenant's `modules` must equal what the invite says. | Closes the main bypass |
| D6 | **The menu follows the signed-in user's active household.** Signed out or Demo mode: everything is visible (personal use, no tenancy). | The personal screens run on the user's own device, so another tenant never sees the owner's data; what must be hidden is the feature |
| D7 | **No custom server.** The stack is static hosting plus Firebase, so Firestore security rules are the backend authorization layer. They are enforced for the app, REST calls and any script holding a valid token. No Cloud Functions are added (they need the paid plan and are not required). | Constraint: no new stack |
| D8 | **History is kept.** Switching a module off hides it from that tenant but does not delete past entries. Past food shares stay in the owner's settle-up. | Never destroy financial history |

## 3. Architecture

```
 Owner device                      Firestore (rules = authorization)               Tenant device
 Access panel  --write modules-->  households/{hid}/members/{uid}.modules  --push-->  permissions.js
                                   foodEntries/*   (needs food >= view/edit)          |  hides menu items, tabs, cards
                                   months/*/bills/rent|water|electricity|act          |  route guard on #food, #rent ...
                                   (needs that module >= view/edit)                   |  stops/starts per-collection listeners
```

Three layers, each tested on its own:

1. **Rules (the security boundary).** Decide who may read or write each collection.
2. **Permissions module (`household/permissions.js`, new).** One pure function set: `levelOf(member, module)`, `can(member, module, 'view'|'edit')`, `visibleScreens(member)`. Used by the UI and by the Demo store, and tested without a browser.
3. **UI.** Hides what the user cannot use and guards routes. Hiding is for usability only; it is never the protection.

## 4. Data model changes (schema 2 to 3, rules 5 to 6)

- `members/{uid}.modules`: map of module name to `'off' | 'view' | 'edit'`. Optional on old documents (defaults in D4).
- `invites/{code}.modules`: same map, set by the owner, copied to the member document on joining and checked by the rules.
- Audit actions added: `access.update` (detail: uid and a short summary, no amounts).
- `household/version.js`: `SCHEMA_VERSION = 3`, `RULES_VERSION = 6`; changelog row in `OPERATIONS.md`; `tests/ops-config.test.js` already fails if these drift.
- Migration: `migrateHousehold` writes an explicit `modules` map for members that lack one (owner-only, one time). Until it runs, defaults apply, so nothing breaks.

## 5. Rules changes (`firestore.rules`)

New helper functions:

```
function modLevel(hid, m) {          // 'off' | 'view' | 'edit'
  return isOwner(hid) ? 'edit'
    : get(memberPath(hid, request.auth.uid)).data.get('modules', {}).get(m, 'edit');
}
function canRead(hid, m)  { return isMember(hid) && modLevel(hid, m) in ['view', 'edit']; }
function canWrite(hid, m) { return isMember(hid) && modLevel(hid, m) == 'edit'; }
function billModule(cat)  { return cat == 'act' ? 'internet' : cat; }
function okModules(mm) {             // a well-formed modules map, nothing else
  return mm is map && mm.keys().hasOnly(['food','rent','water','electricity','internet'])
    && (!('food' in mm) || mm.food in ['off','view','edit']) ... (same for each key);
}
```

Changes per collection:

| Collection | Read | Create / update |
|------------|------|-----------------|
| `foodEntries/{id}` | `canRead(hid,'food')` | `canWrite(hid,'food')` plus existing checks |
| `months/{m}/bills/{cat}` | `canRead(hid, billModule(cat))` | `canWrite(hid, billModule(cat))` plus existing checks |
| `members/{uid}` | unchanged (every member sees names and module levels; see risk R2) | `modules` may be changed only by the owner, only for another active member, only with `okModules`, only that key in `affectedKeys()` |
| `members/{uid}` create (join) | n/a | `modules` must equal the invite's `modules` (or both absent) |
| `members/{uid}` rejoin (removed to active) | n/a | same equality check against the fresh invite |
| `invites/{code}` create | n/a | owner only; optional `modules` must pass `okModules` |
| `users/{uid}/meals/{day}` | owner of the data (unchanged) | additionally refused when the user's active household sets `food: 'off'` (reads the pointer in `users/{uid}`, then the member document) |
| ownership transfer | n/a | the new owner gets implicit full access; the previous owner keeps a member document with default modules |

The owner can never lock themselves out: owners bypass `modLevel`.

## 6. Backend authorization

- No server code. Every request, from the app, the REST API or a script, passes through the rules above using the caller's Firebase ID token.
- Token handling: ID tokens expire in 1 hour and refresh automatically. Rules re-read the member document on every request, so a revoked or downgraded tenant is refused on their next call, not at token expiry.
- Not covered (stated plainly): no App Check, no rate limiting, no server-side validation beyond rules. These are listed in `TASKS.md` already.

## 7. Frontend changes

| File | Change |
|------|--------|
| `household/permissions.js` (new) | pure `levelOf / can / visibleScreens / defaultModules / presets` |
| `household/store-firebase.js`, `store-demo.js` | `setModules(hid, uid, modules)`, `createInvite(hid, modules)`, per-collection listener errors, listener stop/start per module |
| `household/app.js` | Access panel (owner only, see below); Food / Home Bills / Settle up tabs filtered by modules; bill cards filtered per category; read-only (view) state disables inputs and Save; "No access" notice if a deep link needs a hidden module |
| `menu/menu.js` | menu items and screens filtered by the permission snapshot; route guard on hash changes and first load; hidden screen opened by URL goes to Home with a short message |
| `menu/dashboard.js` | skips figures from hidden modules (no food tiles for a tenant without food) |
| `index.html` | no new sections except the Access panel container inside the household section |

**Access panel (owner, Household screen):** one row per active tenant, five selectors (Off, View, Edit), a "Copy from" preset button, and presets for new invites. Saving writes the member document and one audit entry. Read-back confirms the saved level before showing "Saved".

## 8. Real-time synchronization

- Member documents already stream through the household listener. A change to `modules` reaches every signed-in device of that tenant in under a second (same path as the existing "member joined" toast).
- On each snapshot, `permissions.js` recomputes the snapshot, then:
  1. the menu and tabs re-render (item disappears or appears),
  2. if the open screen is now forbidden, the app moves to Home with a notice,
  3. listeners for a module that turned `off` are stopped (no permission-denied noise); listeners for a module that turned on are started.
- Fix for G6: each collection listener has its own error handler. A denial on `foodEntries` marks only Food as unavailable; the household itself keeps working.
- Offline: queued writes made while allowed are rejected by the rules on reconnect if the permission was revoked meanwhile; the UI shows "not saved: access changed" and keeps the draft locally.

## 9. Rollout and safety

1. Ship rules v6 first. Old clients keep working for the bills; a tenant without a `modules` field stops seeing the owner food (D4, as built). No data migration is needed because the defaults do the work.
2. Ship the UI. Owners set access per tenant. Run the one-time migration to make levels explicit.
3. Staging first (OPERATIONS.md): run the emulator suites, then a two-device manual check, then production.
4. Rollback: re-publish rules v5. Data written in v6 only adds optional fields, so v5 ignores them.

## 10. Test plan

Layers: **R** = Firestore rules test in the emulator, **U** = unit test of `permissions.js` and the Demo store, **B** = Playwright browser test (Demo mode, several pages), **E** = browser test against the Auth and Firestore emulators (real store, real rules), **M** = manual two-device check on staging.

### A. Owner and tenant permissions

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| A1 | Owner sets Ravi `food: off` | member document updated; audit entry written | R, E |
| A2 | Ravi (member) writes his own `modules` to `edit` | refused | R |
| A3 | Ravi writes another member's `modules` | refused | R |
| A4 | Owner writes `modules` with an unknown key, or level `admin` | refused | R |
| A5 | Owner writes `modules` and `role` together | refused (only `modules` may change) | R |
| A6 | Owner changes their own `modules` | refused (owner is always full) | R |
| A7 | Owner sets a removed member's modules | refused | R |
| A8 | Member creates an invite | refused (unchanged) | R |
| A9 | Ownership transfer: new owner has full access at once; old owner follows defaults | as stated | R, E |

### B. Feature visibility and access restrictions

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| B1 | Tenant with `food: off` opens the app | no Food menu item, no Food tab, no food tiles on Home | B, E |
| B2 | Same tenant opens `#food` directly | redirected to Home with a notice | B |
| B3 | Same tenant opens old `#history` link | redirected the same way | B |
| B4 | Tenant with `food: view` | food entries visible, Add/Edit/Delete controls disabled or absent | B |
| B5 | Tenant with `electricity: off`, `rent: edit` | Electricity screen hidden, Rent screen usable | B |
| B6 | Rent and Water screen when only one of the two is on | only that card shows | B |
| B7 | Settle-up for a tenant | shows only modules the tenant can see | B |
| B8 | Owner sees every module and every tenant's setting | yes | B |
| B9 | Signed-out or Demo user | everything visible (no tenancy) | B |
| B10 | Dashboard for a tenant with `food: off` | no food figure, no meals count, totals exclude food | B |

### C. Multiple tenants, different configurations

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| C1 | Owner, Ravi (food off, bills edit), Mia (food view, electricity off) in one household | each sees exactly their own set | B, E |
| C2 | Ravi edits rent; Mia (rent view) tries to edit | Ravi saves; Mia's save refused in the rules and disabled in the UI | R, B |
| C3 | Two households with different configurations for the same person | the active household's modules apply; switching household switches the menu | B, E |
| C4 | Preset applied to an invite | joiner arrives with exactly those levels | R, B |

### D. Cross-device synchronization

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| D1 | Owner turns Ravi's food `off` while Ravi is on the Food screen | within 2 s Ravi's Food item disappears and he lands on Home with a notice, no reload | E, B |
| D2 | Owner turns it back `on` | the item reappears, entries load | E, B |
| D3 | Ravi has the app open on two devices | both update | E |
| D4 | Owner changes `edit` to `view` mid-edit | Save becomes disabled; draft kept; no data written | B |
| D5 | Ravi offline during the change, reconnects | state converges to the new levels | E |
| D6 | Queued offline write made before revocation | refused after reconnect, shown as "not saved: access changed" | E |

### E. Unauthorized API access (REST and SDK, with a valid tenant token)

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| E1 | `GET foodEntries` as Ravi (food off) | 403 | R, E |
| E2 | `list` foodEntries with a `where month in` query | denied | R |
| E3 | Read `bills/electricity` when electricity is off | denied; `bills/rent` allowed | R |
| E4 | Write a food entry or a bill when the level is `view` | denied | R |
| E5 | `PATCH` own member document adding `modules` | denied | R |
| E6 | Join with an invite but a different `modules` than the invite | denied | R |
| E7 | Rejoin after removal with `modules: edit` while the new invite says off | denied | R |
| E8 | Write `users/{uid}/meals` while own household says food off | denied | R |
| E9 | Read another user's `users/{other}/meals` | denied (unchanged) | R |
| E10 | Read `audit` as a tenant | denied (unchanged) | R |

### F. Session and authentication handling

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| F1 | Signed-out user calls any household path | denied | R |
| F2 | Tenant signs out; the next account signs in on the same browser | menu and screens recompute; nothing from the first account stays visible | B, E |
| F3 | Removed tenant keeps the tab open | listener errors; app shows signed-out-of-household state, no data | E |
| F4 | Token refresh mid-session | permissions unchanged | E |
| F5 | Account deleted | household reads denied | R |
| F6 | Permissions are never cached across sign-in (not in localStorage) | no module state in storage | B |

### G. Data isolation between tenants

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| G1 | Member of household A reads or writes anything in household B | denied for every collection | R |
| G2 | A tenant's module settings are never visible to another household | yes | R |
| G3 | Personal meals of the owner and of each tenant stay private | yes | R, E |
| G4 | Export my data includes only data the tenant may see | yes | B |
| G5 | Deep link or invite from household A while signed in to B | no cross-read | B |

### H. Edge cases and loopholes

| ID | Case | Expected | Layer |
|----|------|----------|-------|
| H1 | `modules` missing on an old member | defaults apply (full access), no crash | R, U |
| H2 | `modules` present but with a missing key | missing key means `edit` default; documented | U |
| H3 | Owner removes a module from a tenant who is a participant in past food entries | history intact; tenant cannot see it; owner's settle-up still includes it | B |
| H4 | New food entry lists a tenant without food access as a participant | client prevents it; rule limit noted (see R1) | B |
| H5 | Month locked and a module set to `edit` | lock still wins | R |
| H6 | Owner leaves/transfer in the same batch as a modules change | refused (one concern per write) | R |
| H7 | Concurrent owner edits on two devices | last write wins, both confirmed by audit | E |
| H8 | Direct URL, devtools edit of the in-page state | no data appears, because the server refuses the reads | E |
| H9 | Modules written as huge or wrongly-typed values | refused | R |
| H10 | Tenant removes the permission UI with devtools and sends a write | refused by rules | E |
| H11 | Switching to `off` while a listener is active | listener stops cleanly, no error banner | B |
| H12 | Mutation check: weaken each new rule | at least one test fails for each | R |

## 11. Work breakdown and done criteria

| Step | Work | Output |
|------|------|--------|
| 1 | `permissions.js` and unit tests | pure logic, no UI |
| 2 | Rules v6 and the rules tests (A, E, G, H1, H5, H9, H12) | emulator suite green, mutation check |
| 3 | Stores: `setModules`, invites with modules, per-collection listeners | Demo store and Firebase store in step |
| 4 | UI: menu filter, route guard, tabs, view-only state, dashboard | browser tests B, C |
| 5 | Access panel and presets | owner flow |
| 6 | Emulator end-to-end (Auth and Firestore) for D, F | live sync, session, offline |
| 7 | Docs: HOUSEHOLD-SETUP.md, OPERATIONS.md changelog, TASKS.md | updated |
| 8 | Version bump and migration | `version.js`, rules header |

Done means: every test above that is marked R, U, B or E passes on a clean install, the mutation check fails on every weakened rule, and the existing suites (unit 14+, household 48, menu 26, layout 49, dashboard 35, rules 20+, meals sync 23) still pass. Items marked M need two real devices and the staging project; they are reported separately and are not claimed as done until run.

## 12. Risks and open points

| ID | Risk | Mitigation |
|----|------|-----------|
| R1 | Rules cannot cheaply check that every name in `participants` has the module (list iteration with lookups is limited). | The client excludes disabled tenants; the owner can audit; accepted as a limit and stated in the docs. |
| R2 | Every member can see other members' module levels (they read the members list). | Judged harmless. If you prefer, module levels move to an owner-and-self-readable document, at the cost of one more lookup per request. |
| R3 | Each guarded read adds one document lookup in the rules (counted against the per-request limit and billed). | The member document is already read for `isMember`, so it is counted once. |
| R4 | No App Check or rate limiting. | Out of scope; already tracked. |
| R5 | A tenant can always see their own personal screens' data on their own device. | By design (D6); only the module features are hidden. |
