# Finance Hub: setup (about 20 minutes, zero cost)

## Part 1: Backend (your Google Sheet)
1. Create a new Google Sheet (or open the one you want to hold the data). Name it "Finance Hub Data".
2. Extensions > Apps Script. Delete the sample code and paste all of `apps-script/Code.gs`. Save.
3. Pick `setup` in the function dropdown and click Run. Approve the permissions. This creates four tabs: App_Transactions, App_Bills, App_Debts, App_Payments.
4. Run `showKeys`, then View > Logs. Copy the OWNER key (yours) and the HOUSEHOLD key (for Paolo).
5. Deploy > New deployment > type Web app. Execute as: Me. Who has access: Anyone. Deploy, then copy the Web app URL ending in `/exec`.
6. Run `installTriggers` once. You get a daily 8am email for bills due within 3 days.
   Optional: Project Settings > Script properties > add REMINDER_EMAIL to send reminders to another address.

The URL does nothing without a key. If a key leaks, run `rotateKeys` and re-enter the new key on your devices.

## Part 2: Put the app on GitHub Pages
1. On GitHub, create a repository (for example `finance-hub`). Upload everything except the `apps-script` folder: index.html, app.js, styles.css, sw.js, manifest.webmanifest and the icons folder.
2. Settings > Pages > Deploy from branch > main > / (root). Wait a minute for your URL: `https://<username>.github.io/finance-hub/`.
3. The repository is public, but it contains no data or keys. Your data stays in your Sheet.

## Part 3: Install on your devices
- iPhone: open the URL in Safari > Share > Add to Home Screen.
- Laptop: open the URL in Chrome or Edge > the install icon in the address bar > Install.
- First launch: paste the /exec URL and your key. Give Paolo the URL and the HOUSEHOLD key. He sees shared items only.

## Using it
- Add tab: log an expense or income in seconds. Works offline and syncs later.
- Spending on a credit card: choose the card name in "Paid with" and the card balance goes up automatically.
- Bills tab: add rent, utilities, subscriptions and tuition once. Tap Paid each month and it logs the expense.
- Debts tab: add loans and cards with the current balance. Log payments there. Payments are append-only, never edited.
- "Left (cash basis)" = income minus cash out. Card spending counts as cash out when you pay the card, so nothing is counted twice.

## Moving your old data
Paste old rows into the matching App_ tabs, keeping the header row. Dates must be text like 2026-12-05, and each row needs a unique id in column A.
