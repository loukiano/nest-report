# Nest Report

The weekly roommate check-in, laid out like the old doc but one person at a time, plus goals that last longer than a week. A static page with no build step that can share one Google Sheet between everyone.

```sh
npm run dev      # http://localhost:5178
npm test
```

`?sample` on the end of the address shows made-up data. Opening `index.html` as a file won't work; it has to be served.

## Using it

- One person is shown at a time. Click a name, or **Next** at the bottom.
- Click a box under **Last week** to step through done, half done and empty. Hover a goal there to add a note, or to carry it over if it isn't done.
- Weekly goals work like a doc: Enter for the next line or to split one, Tab and Shift+Tab to nest and un-nest, Backspace at the start to un-nest or join the line above, Shift+Enter for a line break. In other lists, Backspace on an empty bullet removes it.
- Sub-goals get their own box the next week, and carry over with the goal they are under.
- Weeks run Monday to Sunday and start by themselves. Check in on any day; everything lands in that week.
- Longer goals sit on one timeline at the top. A new one runs to the end of the month. Open its row to change its dates or mark it finished, add a note for the week, set milestones, score past weekly goals, and plan weekly goals for this week or a later one. Planned goals are waiting under **This week** when that week comes.
- A longer goal's progress is its milestones ticked off, like "2 of 5". Without milestones, it counts the linked weekly goals you finished. A milestone's date has to fall within its goal; one left outside when the goal's dates change turns red. Milestones with a date are marked and named on the timeline; hover one for its date and full name. The timeline always shows how things stand today, even when you open an older week.
- Notes on a goal: Enter for another, and empty it to remove it.
- Hover a bullet under **Last week** or **This week** to link it to a longer goal. Hover a milestone to give it a date.
- Click the week at the top to open another one.
- **↔** at the top sets how wide the page is, for this browser only: thin, default, wide, or filling the window.

## Sharing it

One person does steps 1 to 6 once. Your roommates only do step 7.

**1. Make the Sheet.** Create a blank Google Sheet and share it with your roommates as editors. Leave general access on Restricted. Its id is the part of the address between `/d/` and `/edit`.

**2. Make a Google Cloud project.** At [console.cloud.google.com](https://console.cloud.google.com/), create a project (no billing needed), search for **Google Sheets API** and click **Enable**.

**3. Set up the sign-in screen.** Go to **Google Auth Platform > Branding > Get started**. Any app name works. Choose **External** for the audience. Then under **Audience > Test users > Add users**, add all of your Google addresses, including your own.

**4. Make a client ID.** Go to **Clients > Create client** and pick **Web application**. Under **Authorized JavaScript origins** add `http://localhost:5178`. Copy the client ID. You don't need the client secret or a redirect URI.

**5. Connect it on your computer.** Put both values in `config.js`:

```js
export const GOOGLE_CLIENT_ID = '1234-abc.apps.googleusercontent.com';
export const SHEET_ID = '1AbC...';
```

Run `npm run dev`, open the page and click **Sign into Google**. Google warns that the app is unverified, which is expected since it's yours: continue, and allow access to Sheets. The page creates its tabs in the Sheet and offers to copy in the check-ins imported from the old doc. Do this on `localhost`, since the imported file is only on your computer.

**6. Put it online.** With GitHub Pages (on a free plan the repo has to be public):

```sh
git add . && git commit -m "Connect the Sheet"
git ls-files data      # should list only data/sample.json
gh repo create nest-report --public --source . --push
```

On GitHub: **Settings > Pages > Deploy from a branch > main, / (root)**. The page appears at `https://YOUR-NAME.github.io/nest-report/`. Go back to your client ID from step 4 and add `https://YOUR-NAME.github.io` as a second origin, with no path or trailing slash. It can take a few minutes to start working.

**7. Everyone else** opens that address and signs in with the Google account you added in steps 1 and 3.

## Live typing (optional)

With just the Sheet, other people's edits show up every few seconds. The relay in `relay/` is a small Cloudflare Worker that passes edits between open pages as they are typed. The Sheet is still where everything is saved, and if the relay is ever down the page carries on without it.

Set up the Sheet first (steps 1 to 5), then:

1. Put the Sheet's id in `relay/wrangler.jsonc` as `SHEET_ID`.
2. Run `cd relay && npx wrangler@4 login`, then `npm run relay:deploy` from the main folder. It prints an address like `https://nest-report-relay.YOUR-SUBDOMAIN.workers.dev`.
3. Put that address in `config.js` as `RELAY_URL`, starting with `wss://` instead of `https://`.
4. Refresh. The top corner says "Saved, live" when it is connected.

Once the page is online, add `https://YOUR-NAME.github.io` to `ALLOWED_ORIGINS` in `relay/wrangler.jsonc` and deploy again.

Only people whose Google sign-in can open the Sheet can connect, checked again every hour. The relay stores no check-in data. A new bullet appears for others once it is added with Enter.

## Staying signed in (optional)

Google's sign-in lasts an hour. The relay can renew it for 90 days, if the page is on your own domain and that domain is on Cloudflare.

1. In `relay/wrangler.jsonc` set `routes` to a subdomain next to the page (such as `relay.example.com`), and fill in `GOOGLE_CLIENT_ID`, `APP_URL` and `ALLOWED_ORIGINS`.
2. In Google Cloud, under your client ID, add `https://relay.example.com/callback` as an **Authorized redirect URI** and copy the **client secret**. Then click **Audience > Publish app**, or the sign-in dies after 7 days.
3. From `relay/`, run `npx wrangler@4 secret put GOOGLE_CLIENT_SECRET`, then `npx wrangler@4 secret put SEAL_KEY` with a long random value (`openssl rand -base64 32`).
4. Run `npm run relay:deploy`.
5. Only then set `LOGIN_URL` in `config.js` to `https://relay.example.com` and publish the page.

The long-lived sign-in sits encrypted in a cookie that page scripts can't read. To end everyone's, change `SEAL_KEY`. On `localhost` sign-in still lasts an hour.

## Good to know

- The page is public but your check-ins aren't. They live only in the Sheet, and only people it is shared with can read them. The two values in `config.js` aren't secrets.
- Without the step above, sign-in lasts about an hour. While the app is in testing, Google also asks everyone to approve it again every 7 days. **Audience > Publish app** should stop the weekly approval; the "unverified" warning stays the first time.
- The permission covers all of a person's Sheets, though the code only touches the one in `config.js`. Limiting it to a single Sheet is possible but needs a Google file picker, which isn't built yet.

| If you see | Check |
| --- | --- |
| "origin_mismatch" | The origin in step 4 or 6 must match the address exactly |
| "Access blocked" or "access_denied" | That person isn't a test user (step 3) |
| "Google refused access" | The Sheet isn't shared with them (step 1), or the Sheets API is off (step 2) |
| "Saved" but never "Saved, live" | `RELAY_URL`, and that `SHEET_ID` and `ALLOWED_ORIGINS` in `relay/wrangler.jsonc` are filled in and deployed |
| "No Sheet has the id" | `SHEET_ID` in `config.js` |

## Import from the old doc

In the doc: File > Download > Markdown, then:

```sh
npm run import -- ~/Downloads/Status\ Report.md
```

This writes `data/local.json`, which is loaded the first time the page opens in a browser with nothing saved. To load it again, run `localStorage.removeItem('house-status')` in the browser console and refresh. That erases check-ins saved in that browser.

The old doc only recorded results when a goal was crossed out, so most past goals import with an empty box, and old notes all land in the notes under Last week.

## Layout

```
config.js         Google client ID and Sheet id
src/model.js      tables, dates, queries (no DOM)
src/store.js      in-memory data, sends changed fields to a backend
src/local.js      backend: this browser
src/sheets.js     backend: Google Sheets, sign-in, reads every 4 seconds
src/live.js       the page's connection to the relay
relay/            the relay itself, deployed separately to Cloudflare
src/app.js        the screens (Preact + htm, vendored)
tools/            doc importer
test/             includes a small in-memory fake of the Sheets API
```

## Known limits

- Tested against a fake Sheets API, not yet a real Google Sheet. The relay is tested in Cloudflare's local runtime, not yet deployed.
- If two people edit the same field at the same moment, the last save wins. Different fields are safe.
- Rows are marked `deleted` rather than removed. Sorting the Sheet by hand is fine; renaming columns or tabs isn't.
