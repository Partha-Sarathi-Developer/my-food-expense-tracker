# Household sync: setup

The household feature (roommates, shared food, rent / water / electricity / ACT Fibre split, live sync) works in two modes:

- **Demo mode** (default, no setup): data stays in one browser. Each browser tab is a separate person, so you can try everything by opening the page in two tabs.
- **Live mode** (Firebase): data is stored centrally and pushed to every roommate's device in about a second.

To switch on Live mode you need a free Firebase project. The free (Spark) plan is enough; no Cloud Functions or billing are used.

## 1. Create the project

1. Open https://console.firebase.google.com and click **Add project**.
2. In **Project settings > General > Your apps**, add a **Web app** (the `</>` icon). Copy the `firebaseConfig` values it shows.
3. Paste them into `household/config/production.js` as `export const firebaseConfig = { ... };` (see **Environments and settings** below). Leave `household/firebase-config.js` as it is: it only picks the environment. This config is not a secret; the security rules protect your data.

## 2. Turn on sign-in

1. **Build > Authentication > Get started > Sign-in method > Google > Enable**.
2. **Authentication > Settings > Authorized domains**: add the address where you host the tracker (for example `partha-sarathi-developer.github.io`). `localhost` is already allowed.

## 3. Create the database and publish the rules

1. **Build > Firestore Database > Create database**, choose **Production mode** and a region near you (for example `asia-south1`).
2. Open the **Rules** tab, replace everything with the contents of `firestore.rules` from this repository, and click **Publish**.

Do not skip step 3. Without the rules your data is either closed to everyone (production default) or open to everyone (test mode).

## 4. Use it

1. Open the tracker over https (GitHub Pages) or `http://localhost`. Opening `index.html` directly from disk will not work because browsers block the modules.
2. Sign in, choose **Create household**, then **Add roommate** to get a single-use invite link (valid 48 hours). Send it only to the person you are inviting.
3. Roommates open the link, sign in, and join. Food and bills they add show up on everyone's screen live.

## How it behaves

- **Food** is separate from **Home Bills**; each is split on its own, then combined in **Settle up**.
- Splits use whole paise with the largest-remainder rule, so the shares always add up exactly (for example rent 7,000.00 among 3 is 2,333.34 / 2,333.33 / 2,333.33).
- Two people editing the same bill: the second save is refused with a message and the card reloads to the latest values; unsaved edits are never overwritten silently.
- Offline: food entries you add are saved on the device and sent when you reconnect. Changing an entry that is already saved needs a connection.
- Amounts accept a dot or a comma for decimals (`12.50` or `12,50`).
- Settle up counts everything you are allowed to see, including sections the owner has switched off in Settings (it says so), so switching a menu off never changes who owes whom.
- Internet and field names are shown as plain text on every device.
- Removing a roommate cuts their access immediately; old expenses keep their name.

## Your personal meal ticks (synced to your account)

- The personal tracker still saves on the device first and works with no sign-in.
- When you sign in with Google (Household screen), every tick is also stored in Firebase at `users/{your id}/meals/{YYYY-MM-DD}` (one small document per day: date, month, afternoon, evening, updatedAt). Ticks from your other devices arrive live. The Food screen shows the status: saved on this device, syncing, offline, or synced.
- The first sign-in on a device keeps every tick from both sides (nothing is lost). After that your account is the record: an unticked meal stays unticked on your other devices. Days you change while offline or signed out are uploaded when you are back. Unticking stores false; days are never deleted.
- These documents are private to you: the rules allow only your own account to read or write them, and household members and the owner cannot see them.
- If a different account signs in on a browser that already synced another account, sync is paused for it so one person's ticks are never copied into another account.
- **After updating, publish the new `firestore.rules` again** (Firestore > Rules > paste the whole file > Publish).

## Your own bill columns and menu name

Every person can add bill columns to the **Monthly bills** table on Home and rename the internet menu for themselves (**Settings > Your menu name**). They are stored at `users/{your id}/billColumns`, `billAmounts` and `prefs`, private to that account, never split with roommates. See [README.md](README.md).

## Who can see what (owner-based access)

- Only the household owner configures access. Open **Household > Who can see what (owner)** and choose, for each roommate, **Hidden**, **View only** or **Can edit** for Food, Rent, Water, Electricity and Internet. Changes are saved at once and reach the roommate's devices within about a second, with no reload.
- By default a roommate sees the home bills but **not the owner's food**. When you add a roommate you pick what they start with (home bills only, view home bills only, or everything).
- Hidden means the menu item, tab, card and dashboard figures disappear, a direct link such as `#food` goes to Home, and the server (`firestore.rules`) refuses their requests, so it cannot be bypassed from a script or the browser console.
- The owner always has full access. Turning something off keeps the history; the roommate just cannot see it.
- **After updating, publish the new `firestore.rules` (rules version 9).** Until the rules are published, the server does not enforce the newest checks, and your own bill columns and menu name stay on the device instead of syncing.
- The owner's standard amounts (Settings) can be read by every active member, even for a section that is hidden from them. Do not treat them as secret.
- Tests: `npm run test:rules` (rules), `npm run test:access` (real store and rules in the emulators), `node tests/e2e-access.cjs` (browser, Demo mode).

## Not included yet

- Moving your old single-browser data into a household (personal ticks sync to your own account, not into the household).

## Environments and settings

Every setting the app reads, and where it lives.

### Environments (one Firebase project each)

The page works out its environment from the address it is served from (`household/env.js`):

| Served from | Environment | Config file | Default |
|---|---|---|---|
| `localhost`, `127.0.0.1`, `*.localhost` | development | `household/config/development.js` | `null` = Demo mode (nothing leaves your browser) |
| a host name containing `staging` | staging | `household/config/staging.js` | `null` until a staging project exists (Phase 6) |
| anything else | production | `household/config/production.js` | the live Firebase project |

- To use a real Firebase project in an environment, paste its web config into that environment's file. The web config is not a secret; `firestore.rules` protects the data.
- On localhost only, `?env=staging` or `?env=production` loads another environment's config (for example `http://localhost:5173/?env=production` to try the live project from your machine). A public site ignores `?env=`, so it cannot be pushed into another environment.
- `household/firebase-config.js` only picks the active file. Edit the files in `household/config/`.

### Feature flags (`flags` in each config file)

| Flag | Meaning | Default |
|---|---|---|
| `liveSync` | `true` uses Firebase when the environment has a config; `false` always uses the local Demo store | `true` |
| `demoFallbackOnError` | If Firebase cannot start, fall back to Demo mode and say so on screen. `false` shows the failure instead | `true` |
| `emailLink` | Show email-link sign-in. Turn it on only after enabling Email link in Firebase Authentication | production `false`, others `true` |

On localhost, `?mode=demo` forces the Demo store whatever the flags say.

### Household settings (owner only: Household > Household settings)

Stored on the household document (`settings`). Every member sees them. `firestore.rules` rejects values outside these lists.

| Setting | Values | Default | Effect |
|---|---|---|---|
| Household name | 1 to 60 characters | what you typed at creation | Shown on every screen and in the switcher |
| Internet provider name | 1 to 40 characters | ACT Fibre | Label of the internet bill card and the settle-up line |
| Electricity rate per unit | a positive amount | 8.00 | Starting rate on the electricity card |
| Internet billing cycle (months) | 1 to 12 | 3 | Starting cycle on the internet card |
| Currency | INR, USD, EUR, GBP, AED, SGD, AUD, CAD | INR | Symbol on every amount. Money is always stored as whole minor units (paise or cents); only the display changes |
| Number format | en-IN, en-US, en-GB, en-AU, en-CA, de-DE, fr-FR, es-ES | en-IN | Digit grouping and decimal mark (12,34,567.89 or 1,234,567.89) |
| New entries are split between | Everyone, or Only the payer | Everyone | Who is ticked by default on a new food entry or bill |

Changing the currency does not convert existing amounts. It relabels them.

### Per-entry and per-month controls

- **Share weights** (1 to 20 per person) on a food entry or bill give an unequal split. 1 each is an equal split.
- **Month lock** (owner): a locked month takes no new, edited or deleted food entries or bills until it is unlocked.

## Tests

- `npm test` runs the unit tests: split maths, the Demo store, weights, month lock, settings, environments, edit conflicts and privacy checks.
- `npm run test:e2e` starts its own static server and runs the Playwright browser tests in Demo mode (run `npx playwright install chromium` once): two households side by side, an edit conflict between two members, currency settings, and a check that no names, notes or amounts appear in addresses, requests or the console.
- Rolling out to real households (pilot gate, feedback, go/no-go): see ROLLOUT.md. Deploying and operating it: see OPERATIONS.md.
- `npm run test:all` runs unit, rules and browser tests. GitHub Actions runs the same three on every push and pull request (`.github/workflows/ci.yml`).
- `node tests/e2e-household.cjs` runs the three-person Demo-mode flow in a browser (see the file header).
- `npm install` then `npm run test:rules` runs the tests of `firestore.rules` in the Firebase Firestore emulator (needs Java 17 or newer on your PATH). They cover who can read and write, the invite flow, validation of food and bills, version checks, that the documents the app writes are accepted, and that personal meal ticks are private and well-formed. The emulator needs no Firebase account or project.
- `node tests/e2e-meals-sync.cjs` (site on port 8765 and the Auth + Firestore emulators running; see the file header) checks in a real browser that ticks are stored in Firebase, sync live between two devices, queue offline, and never cross accounts.

## Owner Settings screen

- Everyone has a **Settings** menu for their own menu name. The household owner also sees two tabs there. **Menus** switches Food, Rent & Water, Electricity, ACT Fibre and Other on or off for everyone; a switched-off menu refuses new entries, and nothing is deleted.
- **Fields and amounts** renames fields and sets the standard rent, water, rate per unit, ACT Fibre and meal prices from a chosen month; earlier months keep their values. Once the owner sets meal prices, they replace each person's own price boxes.
- Publish the new `firestore.rules` (version 9) before using it.
