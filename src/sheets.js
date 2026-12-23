import { cleanRow, dedupe, emptyData, isBlank, TABLES } from './model.js';

const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const POLL_MS = 4000; // well inside Google's 60 reads per minute per person
const names = Object.keys(TABLES);
const letter = (i) => String.fromCharCode(65 + i);

class AuthError extends Error {}

// ---- Google sign-in. The token lasts about an hour and is only kept in this tab. ----
export function googleAuth(clientId) {
  const KEY = 'house-status-token';
  let saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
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
    forget() { saved = null; sessionStorage.removeItem(KEY); },
    async signIn() {
      await load;
      await new Promise((resolve, reject) => {
        google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPE,
          callback: (r) => {
            if (r.error) return reject(new Error(r.error_description || r.error));
            saved = { token: r.access_token, expires: Date.now() + (r.expires_in - 60) * 1000 };
            sessionStorage.setItem(KEY, JSON.stringify(saved));
            resolve();
          },
          error_callback: (e) => reject(new Error(e.type === 'popup_closed' ? 'Sign-in was closed before it finished.' : e.message)),
        }).requestAccessToken();
      });
    },
  };
}

export function sheetsBackend({ sheetId, auth, fetchFn = (...a) => fetch(...a), pollMs = POLL_MS }) {
  let cb, timer, ready = false, running = false;
  let columns = {};          // table -> header names in Sheet order
  let pending = new Map();   // "table\nid" -> changed fields not yet in the Sheet
  let latest = emptyData();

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

  const overlay = (data) => {
    const out = { ...data };
    for (const [key, patch] of pending) {
      const [table, id] = key.split('\n');
      const i = out[table].findIndex((r) => r.id === id);
      out[table] = i < 0 ? [...out[table], { id, ...patch }] : out[table].with(i, { ...out[table][i], ...patch });
    }
    return out;
  };

  async function flush() {
    if (!pending.size) return;
    const sending = pending;
    pending = new Map();
    try {
      const tables = [...new Set([...sending.keys()].map((k) => k.split('\n')[0]))];
      // Look up row numbers right before writing, in case someone sorted the Sheet.
      const idCols = await readRanges(tables.map((t) => { const c = letter(columns[t].indexOf('id')); return `${t}!${c}:${c}`; }));
      const rowOf = Object.fromEntries(tables.map((t, i) => [t, new Map(idCols[i].map((r, n) => [String(r[0] ?? ''), n + 1]))]));
      const updates = [], appends = {};
      for (const [key, patch] of sending) {
        const [table, id] = key.split('\n');
        const row = rowOf[table].get(id);
        if (row) {
          for (const [f, v] of Object.entries(patch)) {
            updates.push({ range: `${table}!${letter(columns[table].indexOf(f))}${row}`, values: [[v ?? '']] });
          }
        } else {
          (appends[table] ||= []).push(columns[table].map((f) => (f === 'id' ? id : patch[f] ?? '')));
        }
      }
      for (const [table, values] of Object.entries(appends)) {
        await call(`/values/${table}!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values });
        for (const key of [...sending.keys()]) if (key.startsWith(table + '\n') && !rowOf[table].has(key.split('\n')[1])) sending.delete(key);
      }
      if (updates.length) await writeRanges(updates);
    } catch (e) {
      // Put unsent edits back, underneath anything typed since.
      for (const [k, patch] of sending) pending.set(k, { ...patch, ...pending.get(k) });
      throw e;
    }
  }

  async function pull() {
    const ranges = await readRanges(names.map((n) => `${n}!A:Z`));
    const data = emptyData();
    names.forEach((n, i) => {
      const [head = [], ...rows] = ranges[i];
      columns[n] = head.map(String);
      data[n] = dedupe(rows
        .map((r) => cleanRow(n, Object.fromEntries(head.map((h, c) => [h, r[c]]))))
        .filter((r) => !isBlank(r.id)));
    });
    latest = data;
    cb.onData(overlay(latest));
  }

  // One loop does everything in order, so reads and writes never cross.
  async function tick() {
    if (running) return;
    running = true;
    clearTimeout(timer);
    let wait = pollMs;
    try {
      if (!ready) await setUp();
      await flush();
      await pull();
      cb.onStatus({ state: pending.size ? 'saving' : 'saved', message: '' });
      if (pending.size) wait = 300;
    } catch (e) {
      if (e instanceof AuthError) { cb.onStatus({ state: 'signed-out', message: '' }); wait = 0; }
      else { cb.onStatus({ state: 'error', message: e.message }); wait = pollMs * 3; }
    } finally {
      running = false;
    }
    if (wait) timer = setTimeout(tick, document.hidden && !pending.size ? wait * 5 : wait);
  }

  return {
    kind: 'sheets',
    get unsaved() { return pending.size > 0; },
    start(callbacks) {
      cb = callbacks;
      document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
      return tick();
    },
    save(table, id, patch) {
      const key = `${table}\n${id}`;
      pending.set(key, { ...pending.get(key), ...patch });
      if (!auth.token()) return cb.onStatus({ state: 'signed-out', message: '' });
      cb.onStatus({ state: 'saving', message: '' });
      if (!running) { clearTimeout(timer); timer = setTimeout(tick, 600); }
    },
    async signIn() {
      try { await auth.signIn(); cb.onStatus({ state: 'loading', message: '' }); await tick(); }
      catch (e) { cb.onStatus({ state: 'signed-out', message: e.message }); }
    },
  };
}
