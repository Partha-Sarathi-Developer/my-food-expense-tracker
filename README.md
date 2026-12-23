# TenantTrack (my-food-expense-tracker)

A single-file weekday food tracker, plus a shared household mode for roommates (shared food, rent, water, electricity and ACT Fibre split, live sync). See [HOUSEHOLD-SETUP.md](HOUSEHOLD-SETUP.md).

## Your own bill columns

On **Home**, the **Monthly bills** table shows the last six months up to the month you pick: rent and water, electricity, ACT Fibre, other expenses, your own columns and a bills total (food is not a bill, so it is not in this table).

- **+ Add column**: type a name such as Maintenance or Water charges (up to 30 characters, 12 columns at most). You can give an amount that repeats every month from the month you are viewing.
- Choose an amount in your column to type what that month cost. Leave it empty for nothing.
- Choose a column heading to rename it, change its monthly amount (from the viewed month on; earlier months keep theirs) or hide it. Hiding keeps the amounts, and **Show** brings it back.
- Your columns are added to the Home totals and charts.
- They are yours only: roommates do not see them and they are not split in Settle up.

## Your own menu name

**Settings > Your menu name** changes what the ACT Fibre menu, headings, totals and charts are called for you, for example "Airtel". **Use default** goes back to the household owner's name, or "ACT Fibre".

## Where these are kept

Both are saved on your device first. When you sign in with Google they are copied to your account (`users/{your id}/billColumns`, `billAmounts` and `prefs`), so your other devices show them, and only you can read them. **Download my data** includes them and **Delete my account** removes them from the account. Syncing needs `firestore.rules` version 9 to be published; until then they stay on the device.
