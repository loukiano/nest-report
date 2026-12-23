# House status

The weekly roommate check-in, laid out like the old doc but one person at a time, plus goals that last longer than a week. A static page with no build step that can share one Google Sheet between everyone.

```sh
npm run dev      # http://localhost:5178
npm test
```

`?sample` on the end of the address shows made-up data. Opening `index.html` as a file won't work; it has to be served.

## Using it

- One person is shown at a time. Click a name, or **Next** at the bottom.
- Click a box under **Last week** to step through done, partly, not done and blank.
- Bullets work like a doc: Enter for the next one, Backspace on an empty one to remove it, Shift+Enter for a line break.
- A new longer goal runs to the end of the month. Click its date to change that, or to mark it finished.
- Hover a bullet under **This week** to link it to a longer goal. Linked bullets show up on the **Longer goals** timeline.
- Click the date at the top to open an older check-in.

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

Run `npm run dev`, open the page and click **Sign in**. Google warns that the app is unverified, which is expected since it's yours: continue, and allow access to Sheets. The page creates its tabs in the Sheet and offers to copy in the check-ins from your browser. Do this in the same browser you've been using.

**6. Put it online.** With GitHub Pages (on a free plan the repo has to be public):

```sh
git add . && git commit -m "Connect the Sheet"
git ls-files data      # should list only data/sample.json
gh repo create house-status --public --source . --push
```

On GitHub: **Settings > Pages > Deploy from a branch > main, / (root)**. The page appears at `https://YOUR-NAME.github.io/house-status/`. Go back to your client ID from step 4 and add `https://YOUR-NAME.github.io` as a second origin, with no path or trailing slash. It can take a few minutes to start working.

**7. Everyone else** opens that address and signs in with the Google account you added in steps 1 and 3.

### Good to know

- The page is public but your check-ins aren't. They live only in the Sheet, and only people it is shared with can read them. The two values in `config.js` aren't secrets.
- Sign-in lasts about an hour. While the app is in testing, Google also asks everyone to approve it again every 7 days. **Audience > Publish app** should stop the weekly approval; the "unverified" warning stays the first time.
- The permission covers all of a person's Sheets, though the code only touches the one in `config.js`. Limiting it to a single Sheet is possible but needs a Google file picker, which isn't built yet.

| If you see | Check |
| --- | --- |
| "origin_mismatch" | The origin in step 4 or 6 must match the address exactly |
| "Access blocked" or "access_denied" | That person isn't a test user (step 3) |
| "Google refused access" | The Sheet isn't shared with them (step 1), or the Sheets API is off (step 2) |
| "No Sheet has the id" | `SHEET_ID` in `config.js` |

## Import from the old doc

In the doc: File > Download > Markdown, then:

```sh
npm run import -- ~/Downloads/Status\ Report.md
```

This writes `data/local.json`, which is loaded the first time the page opens in a browser with nothing saved. To load it again, run `localStorage.removeItem('house-status')` in the browser console and refresh. That erases check-ins saved in that browser.

The old doc only recorded results when a goal was crossed out, so most past goals import with an empty box, and old notes all land in Notes.

## Layout

```
config.js         Google client ID and Sheet id
src/model.js      tables, dates, queries (no DOM)
src/store.js      in-memory data, sends changed fields to a backend
src/local.js      backend: this browser
src/sheets.js     backend: Google Sheets, sign-in, reads every 4 seconds
src/app.js        the screens (Preact + htm, vendored)
tools/            doc importer
test/             includes a small in-memory fake of the Sheets API
```

## Known limits

- Tested against a fake Sheets API, not yet a real Google Sheet.
- If two people edit the same field at the same moment, the last save wins. Different fields are safe.
- Rows are marked `deleted` rather than removed. Sorting the Sheet by hand is fine; renaming columns or tabs isn't.
