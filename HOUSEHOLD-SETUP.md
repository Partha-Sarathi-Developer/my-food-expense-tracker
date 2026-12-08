# Household sync: setup

The household feature (roommates, shared food, rent / water / electricity / ACT Fibre split, live sync) works in two modes:

- **Demo mode** (default, no setup): data stays in one browser. Each browser tab is a separate person, so you can try everything by opening the page in two tabs.
- **Live mode** (Firebase): data is stored centrally and pushed to every roommate's device in about a second.

To switch on Live mode you need a free Firebase project. The free (Spark) plan is enough; no Cloud Functions or billing are used.

## 1. Create the project

1. Open https://console.firebase.google.com and click **Add project**.
2. In **Project settings > General > Your apps**, add a **Web app** (the `</>` icon). Copy the `firebaseConfig` values it shows.
3. Paste them into `household/firebase-config.js` as `export const firebaseConfig = { ... };` (replace the `null`). This config is not a secret; the security rules protect your data.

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
- Offline: food entries you add are queued and sent when you reconnect. Editing a saved bill needs a connection.
- Removing a roommate cuts their access immediately; old expenses keep their name.

## Not included yet

- Custom (unequal) split percentages in the screen. The split logic and stored data already support weights.
- Locking a finished month.
- Moving your old single-browser data into a household (the personal tracker above keeps working as before).

## Tests

- `npm test` runs the split-logic unit tests.
- `node tests/e2e-household.cjs` runs the three-person Demo-mode flow in a browser (see the file header).
- `npm install` then `npm run test:rules` runs 16 tests of `firestore.rules` in the Firebase Firestore emulator (needs Java 17 or newer on your PATH). They cover who can read and write, the invite flow, validation of food and bills, version checks, and that the documents the app writes are accepted. The emulator needs no Firebase account or project.
