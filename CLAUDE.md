# House status: notes for Claude

See `README.md` for what this is and how it is laid out.

- **Never commit or publish `data/local.json`.** It holds three people's real, personal check-ins. Use `data/sample.json` (fictional) for tests, screenshots and demos.
- **Keep it feeling like a plain document.** Luke's direction: simplicity wins, minimal copy, no helper text, no app chrome. The motto is a small aside, not a headline. One person is on screen at a time, because the house updates in turn. The highlighter stroke on the current name is the one flourish; don't add others.
- No build step. Dependencies are vendored in `vendor/`. Discuss before adding one.
- `src/model.js` stays free of DOM and storage code.
- Backends implement `start({ onData, onStatus })` and `save(table, id, patch, data)`.
- Weekly goals ("objectives") are set at check-in `weekId` and scored at the next check-in, on the same row.
- `score` is 0 to 1, blank means not scored. The three box states are a UI choice, not a data limit.
- New fields go at the end of a list in `TABLES`; the Sheets backend adds missing columns by itself.
- Run `npm test` before finishing.
