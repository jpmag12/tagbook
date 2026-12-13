# Tagbook

A phone app for running a small clothing resale business: log what you buy, track listings and sales, pair matching sets, import bank statements, and see profit, trends and an estimated tax set-aside.

- **No account, no server.** Everything is saved on the phone (in the browser's storage). Nothing is sent anywhere.
- **Works offline** after the first visit, and installs to the iPhone Home Screen like an app.
- **Backups** are files you save to Files or iCloud Drive from Settings. They are the only copy if the phone is lost.

## What's in this repo

```
public/                 ← the app itself; this is the folder Vercel publishes
  index.html            page structure
  styles.css            look and feel (light and dark mode)
  app.js                everything the app does
  sw.js                 service worker: makes the app open offline
  manifest.webmanifest  name and icons for "Add to Home Screen"
  icons/                app icons
tests/                  automated checks (see "Running the tests")
vercel.json             Vercel settings: which folder to publish, security headers
package.json            test commands
```

There is no build step. The files in `public/` are served exactly as they are.

## Deploying with Vercel (one-time setup)

1. Sign in at [vercel.com](https://vercel.com) with your GitHub account (the free Hobby plan is enough).
2. Choose **Add New… → Project**, find this repository in the list and click **Import**.
   If it isn't listed, use **Adjust GitHub App Permissions** to give Vercel access to it.
3. Leave every setting as it is. `vercel.json` already tells Vercel to publish the `public/` folder and that there's nothing to install or build.
4. Click **Deploy**. After about a minute you get a link like `tagbook-xyz.vercel.app`. That's the app.

On the iPhone: open the link in **Safari**, tap **Share**, then **Add to Home Screen**.

## Making changes after that

Vercel watches this repository. You never upload files by hand:

| You do this on GitHub                    | Vercel does this                                                |
| ---------------------------------------- | --------------------------------------------------------------- |
| Push (or commit) to the `main` branch    | Updates the live app, usually within a minute                   |
| Push to any other branch, or open a pull request | Makes a separate **preview** link to try the change first, without touching the live app |

A safe routine for changes:

1. Make the change on a new branch (for example `price-hints`).
2. Open the preview link Vercel posts on the pull request, and try it on your phone.
3. Merge the pull request into `main` when it looks right. The live app updates.

If something goes wrong after a release, open the project in Vercel and use **Instant Rollback** to go back to the previous version, then fix the problem on a branch. Rolling back doesn't touch anyone's data, because the data lives on the phone, not on Vercel.

### When the phone picks up an update

The app checks for a newer version each time it opens with an internet connection, so the next launch after a deploy shows the change. If you add or rename a file in `public/`, also add it to the list at the top of `public/sw.js` and change `CACHE_VERSION` (for example to `tagbook-v2`) so the offline copy is refreshed.

## Running the tests

The tests open the app in a real browser at iPhone size and check the main flows: adding items and sales, matching sets, bank CSV import, backup and restore, the tax math, offline mode, and that the security headers in `vercel.json` don't break anything.

You need [Node.js](https://nodejs.org) 20 or newer. Then, in this folder:

```bash
npm install
npx playwright install chromium   # one-time download of the test browser
npm test
```

To try the app on your computer: `npm run serve`, then open the address it prints.

## Notes

- **Tax estimates** follow Ohio rules as of 2026 (federal self-employment and income tax, Ohio's business income deduction, local city or village tax). They are a planning guide, not tax advice.
- **Sample data:** the first time the app opens it shows a few months of example sales so it can be explored. **Start with my data** (in the banner, Guide or Settings) clears it.
