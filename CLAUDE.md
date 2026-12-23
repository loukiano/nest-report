# Nest Report: notes for Claude

See `README.md` for what this is and how it is laid out.

- **Never commit or publish `data/local.json`.** It holds three people's real, personal check-ins. Use `data/sample.json` (fictional) for tests, screenshots and demos. The sample must only ever load with `?sample`, so it can't end up in the Sheet.
- **Keep it feeling like a plain document.** Luke's direction: simplicity wins, minimal copy, no helper text, no app chrome. The motto is a small aside, not a headline. One person is on screen at a time, because the house updates in turn. The highlighter stroke on the current name is the one flourish; don't add others.
- No build step. Dependencies are vendored in `vendor/`. Discuss before adding one.
- `src/model.js` stays free of DOM and storage code.
- Backends implement `start({ onData, onStatus })` and `save(table, id, patch, data)`.
- Weekly goals ("objectives") are set at check-in `weekId` and scored at the next check-in, on the same row.
- Weeks run Monday to Sunday and exist without a row. `weekId` is the Monday, except for older check-ins, which keep the day they happened; always get it from `weekId()` in `src/model.js`. Nothing writes to the `weeks` table any more.
- Weekly goals nest by `indent`: a goal's sub-goals are the deeper rows right after it. Change lists through `editList` in `src/app.js` and the list functions in `src/model.js`, so order and nesting stay in step.
- Progress on a longer goal is counted (`progress()` in `src/model.js`), never typed in. The old `percent` column stays in the Sheet, unused.
- `score` is 0 to 1. The box shows three states: 1 or more is done, anything between is half done, and 0 or blank is empty.
- The Sheet is the only store. The relay (`relay/worker.js`) only passes edits along: keep it stateless about check-in data, and never let a socket send or receive before Google has confirmed its sign-in can open the Sheet.
- Sheets quota is 60 reads a minute per person. The loop in `src/sheets.js` does one read per round, at most every 2 seconds; keep it under that.
- `house-status` in `src/app.js` is the old project name, kept as the localStorage key so saved check-ins still load.
- New fields go at the end of a list in `TABLES`; the Sheets backend adds missing columns by itself.
- Run `npm test` before finishing.
