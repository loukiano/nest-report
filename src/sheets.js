import { cleanRow, dedupe, emptyData, isBlank, TABLES } from './model.js';

const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const POLL_MS = 4000;     // how often to read the Sheet when nothing is happening
const LIVE_MS = 15_000;   // how long to trust a live edit that has not reached the Sheet
const names = Object.keys(TABLES);
const letter = (i) => String.fromCharCode(65 + i);

class AuthError extends Error {}

// ---- Google sign-in. The token lasts about an hour and is kept in this browser until then. ----
export function googleAuth(clientId) {
  const KEY = 'nest-report-token';
  let saved = JSON.parse(localStorage.getItem(KEY) || 'null');
  const load = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Google sign-in. Check your connection or ad blocker.'));
    document.head.append(s);
  });
  load.catch(() => {}); // reported when someone tries to sign in
  return {
    token: () => (saved && saved.expires > Date.now() ? saved.token : null),
    forget() { saved = null; localStorage.removeItem(KEY); },
    async signIn() {
      await load;
      await new Promise((resolve, reject) => {
        google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPE,
          prompt: '', // ask only the first time; the default shows the account picker every time
          callback: (r) => {
            if (r.error) return reject(new Error(r.error_description || r.error));
            saved = { token: r.access_token, expires: Date.now() + (r.expires_in - 60) * 1000 };
            localStorage.setItem(KEY, JSON.stringify(saved));
            resolve();
          },
          error_callback: (e) => reject(new Error(e.type === 'popup_closed' ? 'Sign-in was closed before it finished.' : e.message)),
        }).requestAccessToken();
      });
    },
  };
}

export function sheetsBackend({ sheetId, auth, live = null, fetchFn = (...a) => fetch(...a), pollMs = POLL_MS }) {
  const minGap = pollMs / 2; // each round is one read, and Google allows 60 a minute per person
  let cb, timer, due = Infinity, lastTick = 0, ready = false, running = false;
  let status = { state: 'loading', message: '' };
  let columns = {};          // table -> header names in Sheet order
  let rowOf = {};            // table -> Map of id -> row number, from the latest read
  let latest = emptyData();  // the Sheet as we last knew it
  // Edits the Sheet may not have yet, as "table\nid" -> changed fields:
  const incoming = new Map(); // live, from other people: { patch, until }
  let sending = new Map();    // ours, being written now
  let pending = new Map();    // ours, waiting
  const created = new Set();  // rows that began here, so ours to add to the Sheet

  const setStatus = (state, message = '') => { status = { state, message }; cb.onStatus(status); };

  async function call(path, body, method = body ? 'POST' : 'GET') {
    const token = auth.token();
    if (!token) throw new AuthError();
    const res = await fetchFn(`${API}/${sheetId}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (res.status === 401) { auth.forget(); throw new AuthError(); }
    if (!res.ok) {
      const detail = (await res.json().catch(() => null))?.error?.message || res.statusText;
      if (res.status === 403) throw new Error(`Google refused access. Is the Sheet shared with you as an editor? (${detail})`);
      if (res.status === 404) throw new Error('No Sheet has the id in config.js.');
      throw new Error(detail);
    }
    return res.json();
  }

  const readRanges = async (ranges) => {
    const q = ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
    return (await call(`/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE`)).valueRanges.map((v) => v.values || []);
  };
  const writeRanges = (data) => call('/values:batchUpdate', { valueInputOption: 'RAW', data });

  // Make any missing tabs and columns, so an empty Sheet is all anyone has to create.
  async function setUp() {
    const tabs = (await call('?fields=sheets.properties.title')).sheets.map((s) => s.properties.title);
    const missing = names.filter((n) => !tabs.includes(n));
    if (missing.length) {
      await call(':batchUpdate', {
        requests: missing.map((title) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })),
      });
    }
    const headers = await readRanges(names.map((n) => `${n}!1:1`));
    const updates = [];
    names.forEach((n, i) => {
      const have = (headers[i][0] || []).map(String);
      const add = TABLES[n].filter((f) => !have.includes(f));
      columns[n] = [...have, ...add];
      if (add.length) updates.push({ range: `${n}!${letter(have.length)}1`, values: [add] });
    });
    if (updates.length) await writeRanges(updates);
    ready = true;
  }

  const apply = (data, edits) => {
    const out = { ...data };
    for (const [key, patch] of edits) {
      const [table, id] = key.split('\n');
      const i = out[table].findIndex((r) => r.id === id);
      out[table] = i < 0 ? [...out[table], cleanRow(table, { id, ...patch })] : out[table].with(i, { ...out[table][i], ...patch });
    }
    return out;
  };
  const show = () => {
    const others = [...incoming].map(([key, { patch }]) => [key, patch]);
    cb.onData([others, sending, pending].reduce(apply, latest));
  };

  async function pull() {
    const ranges = await readRanges(names.map((n) => `${n}!A:Z`));
    const data = emptyData();
    names.forEach((n, i) => {
      const [head = [], ...rows] = ranges[i];
      columns[n] = head.map(String);
      const all = rows.map((r) => cleanRow(n, Object.fromEntries(head.map((h, c) => [h, r[c]]))));
      rowOf[n] = new Map(all.map((r, k) => [r.id, k + 2])); // row 1 is the header
      data[n] = dedupe(all.filter((r) => !isBlank(r.id)));
    });
    latest = data;
    // Forget live edits once the Sheet has them, or if they never got there.
    for (const [key, { patch, until }] of incoming) {
      const [table, id] = key.split('\n');
      const row = latest[table].find((r) => r.id === id);
      const arrived = row && Object.keys(patch).every((f) => f === 'updatedAt' || row[f] === patch[f]);
      if (arrived || Date.now() > until) incoming.delete(key);
    }
    show();
  }

  /** Write our edits, using the row numbers from the read that just finished. */
  async function flush() {
    const updates = [], appends = {};
    for (const [key, patch] of pending) {
      const [table, id] = key.split('\n');
      const row = rowOf[table].get(id);
      // Someone else just made this row and is about to save it. Wait, or there would be two.
      if (!row && incoming.has(key) && !created.has(key)) continue;
      sending.set(key, patch);
      pending.delete(key);
      if (row) {
        for (const [f, v] of Object.entries(patch)) {
          updates.push({ range: `${table}!${letter(columns[table].indexOf(f))}${row}`, values: [[v ?? '']] });
        }
      } else (appends[table] ||= []).push([key, columns[table].map((f) => (f === 'id' ? id : patch[f] ?? ''))]);
    }
    const saved = (keys) => {
      latest = apply(latest, keys.map((k) => [k, sending.get(k)]));
      keys.forEach((k) => { sending.delete(k); created.delete(k); });
    };
    try {
      for (const [table, rows] of Object.entries(appends)) {
        await call(`/values/${table}!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: rows.map(([, v]) => v) });
        saved(rows.map(([key]) => key));
      }
      if (updates.length) await writeRanges(updates);
      saved([...sending.keys()]);
    } catch (e) {
      // Put unsent edits back, underneath anything typed since.
      for (const [k, patch] of sending) pending.set(k, { ...patch, ...pending.get(k) });
      sending = new Map();
      throw e;
    }
  }

  const schedule = (delay) => {
    const at = Date.now() + delay;
    if (due <= at) return; // already coming sooner
    clearTimeout(timer);
    due = at;
    timer = setTimeout(tick, delay);
  };

  // One loop does everything in order, so reads and writes never cross.
  async function tick() {
    if (running) return;
    running = true;
    clearTimeout(timer);
    due = Infinity;
    lastTick = Date.now();
    let wait = pollMs;
    try {
      if (!ready) await setUp();
      await pull();
      await flush();
      live?.connect();
      setStatus(pending.size ? 'saving' : 'saved');
      if (pending.size) wait = minGap;
      else if (document.hidden) wait = pollMs * 5;
    } catch (e) {
      if (e instanceof AuthError) { setStatus('signed-out'); wait = null; }
      else { setStatus('error', e.message); wait = pollMs * 3; }
    } finally {
      running = false;
    }
    if (wait) schedule(wait);
  }

  /** An edit someone else is typing right now. */
  function receive({ table, id, patch }) {
    if (!TABLES[table] || typeof id !== 'string' || !id || !patch) return;
    const key = `${table}\n${id}`;
    const clean = cleanRow(table, patch);
    const old = incoming.get(key)?.patch;
    const next = { ...old };
    for (const f of TABLES[table]) {
      const ours = f in (pending.get(key) || {}) || f in (sending.get(key) || {});
      if (f !== 'id' && f in patch && !ours) next[f] = clean[f];
    }
    incoming.set(key, { patch: next, until: Date.now() + LIVE_MS });
    show();
  }

  return {
    kind: 'sheets',
    get unsaved() { return pending.size + sending.size > 0; },
    get live() { return Boolean(live?.ready); },
    start(callbacks) {
      cb = callbacks;
      live?.listen({ onEdit: receive, onChange: () => cb.onStatus(status) });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
      return tick();
    },
    save(table, id, patch) {
      const key = `${table}\n${id}`;
      pending.set(key, { ...pending.get(key), ...patch });
      // Our edit is newer than whatever we were told about the same fields.
      const other = incoming.get(key);
      if (!other && !rowOf[table]?.has(id)) created.add(key);
      if (other) for (const f of Object.keys(patch)) delete other.patch[f];
      live?.send({ table, id, patch });
      if (!auth.token()) return setStatus('signed-out');
      setStatus('saving');
      if (!running) schedule(Math.max(minGap / 8, lastTick + minGap - Date.now()));
    },
    async signIn() {
      try { await auth.signIn(); setStatus('loading'); await tick(); }
      catch (e) { setStatus('signed-out', e.message); }
    },
  };
}
