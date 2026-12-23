import { cleanRow, emptyData, TABLES } from './model.js';

// Keeps everything in this browser. Other tabs of the same browser update live.
export function localBackend({ key, seedUrls }) {
  let cb;
  const write = (data) => localStorage.setItem(key, JSON.stringify(data));
  const clean = (raw) => {
    const d = emptyData();
    for (const t of Object.keys(TABLES)) d[t] = (raw[t] || []).map((r) => cleanRow(t, r));
    return d;
  };
  return {
    kind: 'local',
    async start(callbacks) {
      cb = callbacks;
      addEventListener('storage', (e) => {
        if (e.key === key && e.newValue) cb.onData(clean(JSON.parse(e.newValue)));
      });
      const saved = localStorage.getItem(key);
      if (saved) cb.onData(clean(JSON.parse(saved)));
      else {
        for (const url of seedUrls) {
          const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
          if (!res?.ok) continue;
          const data = clean(await res.json());
          write(data);
          cb.onData(data);
          break;
        }
      }
      cb.onStatus({ state: 'saved', message: '' });
    },
    save(_table, _id, _patch, data) { write(data); },
    reset() { localStorage.removeItem(key); location.reload(); },
  };
}
