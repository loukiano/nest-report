import { emptyData, TABLES } from './model.js';

// In-memory copy of the data. Edits show at once and go to the backend as small
// patches: only the fields that changed, so two people can edit the same row.
export function createStore(backend) {
  let data = emptyData();
  let status = { state: 'loading', message: '' };
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  const applyPatch = (d, table, id, patch) => {
    const rows = d[table];
    const i = rows.findIndex((r) => r.id === id);
    return { ...d, [table]: i < 0 ? [...rows, { id, ...patch }] : rows.with(i, { ...rows[i], ...patch }) };
  };

  const store = {
    get data() { return data; },
    get status() { return status; },
    backend,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    save(table, id, fields) {
      if (!TABLES[table]) throw new Error(`Unknown table ${table}`);
      const patch = { ...fields, updatedAt: new Date().toISOString() };
      data = applyPatch(data, table, id, patch);
      backend.save(table, id, patch, data);
      notify();
    },
    // Rows are marked deleted, never removed, so Sheet row numbers stay put.
    remove(table, id) { store.save(table, id, { deleted: true }); },
  };

  backend.start({
    onData(next) { data = next; notify(); },
    onStatus(next) { status = next; notify(); },
  });
  return store;
}
