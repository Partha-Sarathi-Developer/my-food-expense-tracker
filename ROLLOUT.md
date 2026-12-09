# Rollout plan: pilot, feedback, wider access

Nothing in this plan has been run with real households yet. The numbers in section 5 are proposed defaults; change them before you start so the decision is made against targets you chose in advance.

## 1. Before the pilot starts

- [ ] `npm run test:all` passes on `main`, and the CI run on GitHub is green.
- [ ] The current `firestore.rules` is published to the production project (`Rules version` in its first lines matches the Firebase console history) and the app is deployed (OPERATIONS.md section 3).
- [ ] You have walked the OPERATIONS.md checklist for staging at least once: sign in, create a household, invite, add food and a bill, lock a month, transfer ownership, leave, delete the test account.
- [ ] Backups: either the schedule from OPERATIONS.md section 5 is on, or you accept that pilot data is only protected by each member's "Download my data" copy.
- [ ] Decide whether error reports are on (`errorReportUrl`). Off is fine for a pilot of three households.
- [ ] Tell participants what the pilot is, that their household's amounts are visible to the organiser only if they paste them into feedback, and how to export or delete their data (Household > Download my data / Delete my account).

## 2. Choose two or three households

Pick households that exercise different things, not three identical flats:
1. Two people who split almost everything equally (the simple case).
2. Three or more people where someone pays more or less (uses share weights).
3. A household where someone joins or leaves during the pilot (uses invites, leaving, removal and ownership transfer).

Each household needs one person who will be its owner and who answers the weekly check-in.

## 3. Turn on the pilot gate

By default anyone signed in can create a household. For a pilot, close that so only people you name can start one. This is done in the Firebase console, because the app can never read or write these documents.

1. Firestore Database > Start collection `config` > document id `rollout` > field `open` (boolean) = `false`.
2. Start collection `pilotEmails`. For each household owner add a document whose **id is their Google account email in lower case** (for example `owner@example.com`) with any field (for example `note` = `pilot 1`). The email must be a verified Google account.
3. Owners start their households as usual. Everyone else joins with the owner's invite link, which is never gated.
4. Check it works: sign in with an account that is not on the list and try to create a household. The app says new households are limited to the pilot.

Closing the gate does not touch existing households. Reopening later is one field: set `open` to `true` (or delete the `config/rollout` document).

## 4. What participants try, and how they send feedback

Ask each household to do this in the first week:
- Owner creates the household, names it, invites everyone, and checks everyone shows as Member.
- Add three food expenses (one with an unequal split), save rent, water, electricity and internet, and compare Settle up with their own calculation.
- Owner locks last month and confirms nobody can change it, then unlocks it.
- Owner hands the household to someone else and back (or tries to leave as a member).

Feedback comes in two ways:
- **In the app:** Household > Send feedback. A topic (roles, splits, other), a 1 to 5 rating and an optional comment of up to 500 characters. One note per person, topic and month; sending again replaces it. Ask people not to type names or amounts.
- **A short weekly check-in** with the owner, with these questions: Did anyone not understand what they could or could not do? Did a split come out different from what you expected, and why? What did you do outside the app that you wished the app did?

Read the in-app notes with `tools/summarize-feedback.cjs` (instructions at the top of that file). Only you, signed in to Google Cloud, can read them all; the app lets each person see and delete only their own.

## 5. Go / no-go for widening (proposed defaults)

Widen only if all of these hold after at least two full weeks:
- **Safety:** no case of one household seeing another's data, and no unexplained "Not allowed".
- **Money:** in every pilot household the Settle up matches the household's own calculation to the paisa, or the difference is explained and fixed.
- **Roles:** average roles rating at least 4 out of 5, and nobody rating it 1 or 2 without a fix or a written reason.
- **Splits:** average splits rating at least 4 out of 5, with the same rule for low ratings.
- **Use:** at least 80% of pilot members used the app in both of the last two weeks.
- **Operations:** one restore rehearsal done (OPERATIONS.md section 5) and the first error or deploy problem handled using the runbook.

| Check | Target | Result | Date |
|---|---|---|---|
| No cross-household exposure | none | not yet run | |
| Settle up matches by hand | all households | not yet run | |
| Roles rating | 4 or more | not yet run | |
| Splits rating | 4 or more | not yet run | |
| Active members, last two weeks | 80% or more | not yet run | |
| Restore rehearsal | done | not yet run | |

## 6. Widening in steps

1. **Pilot:** `open` = `false`, only the pilot owners listed.
2. **Invite-only wave:** keep `open` = `false`. Add the next owners' emails to `pilotEmails` (ten or so at a time) and watch the Firebase usage and the budget alert for a week.
3. **Open:** set `open` = `true` once steps 1 and 2 were quiet. Announce it. Keep the budget alert and quotas from OPERATIONS.md section 4 in place before this step.

After each step, wait a week, re-read the feedback summary, and look at the Firebase usage page and the error reports (if on) before taking the next step.

**Going back:** set `open` back to `false` to stop new households (existing ones keep working); redeploy the previous version from the Deploy workflow if the app is the problem; re-publish the previous rules from the console history if the rules are the problem. Say plainly to participants what happened.

## 7. Feedback log and decisions

| Date | Household | Topic | What we heard | Decision |
|---|---|---|---|---|
| | | | | |
