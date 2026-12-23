import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeSheet } from './fake-sheet.mjs';
import { sheetsBackend } from '../src/sheets.js';
import { createStore } from '../src/store.js';

globalThis.document ??= { addEventListener() {}, hidden: false };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn) => { for (let i = 0; i < 100; i++) { if (fn()) return; await wait(50); } assert.fail(`Timed out: ${fn}`); };
const auth = { token: () => 'x', forget() {} };
const join = (sheet, fetchFn = sheet.fetch, a = auth, live = null) => createStore(sheetsBackend({ sheetId: 's', auth: a, fetchFn, live, pollMs: 100 }));
// Stands in for the relay: hands each edit straight to everyone else.
const bus = () => {
  const all = [];
  return () => { const me = { ready: true, connect() {}, listen(h) { me.h = h; }, send(e) { all.forEach((o) => o !== me && o.h.onEdit(structuredClone(e))); } }; all.push(me); return me; };
};
const row = (store, table, id) => store.data[table].find((r) => r.id === id);
process.on('exit', () => {});
test.after(() => setTimeout(() => process.exit(), 50));

test('sets up an empty Sheet and shares edits both ways', async () => {
  const sheet = fakeSheet();
  const a = join(sheet);
  await until(() => a.status.state === 'saved');
  assert.deepEqual(sheet.tabs.weeks[0], ['id', 'date', 'updatedAt', 'deleted']);
  const b = join(sheet);
  a.save('goals', 'g1', { title: 'Ship it', personId: 'p' });
  await until(() => row(b, 'goals', 'g1')?.title === 'Ship it');
  b.save('goals', 'g1', { status: 'done' });
  await until(() => row(a, 'goals', 'g1')?.status === 'done');
  assert.equal(sheet.tabs.goals.length, 2);
});

test('two people can edit different parts of one row at once', async () => {
  const sheet = fakeSheet();
  const a = join(sheet);
  await until(() => a.status.state === 'saved');
  a.save('entries', 'w|p', { motto: 'one' });
  const b = join(sheet);
  await until(() => row(b, 'entries', 'w|p'));
  a.save('entries', 'w|p', { motto: 'two' });
  b.save('entries', 'w|p', { comingUp: 'trip' });
  for (const s of [a, b]) await until(() => row(s, 'entries', 'w|p').motto === 'two' && row(s, 'entries', 'w|p').comingUp === 'trip');
});

test('still finds the right row after someone sorts the Sheet', async () => {
  const sheet = fakeSheet();
  const a = join(sheet);
  await until(() => a.status.state === 'saved');
  a.save('goals', 'g1', { title: 'first' });
  a.save('goals', 'g2', { title: 'second' });
  await until(() => sheet.tabs.goals.length === 3);
  const [head, r1, r2] = sheet.tabs.goals;
  sheet.tabs.goals.splice(0, 3, head, r2, r1);
  a.save('goals', 'g1', { title: 'changed' });
  await until(() => sheet.tabs.goals[2][2] === 'changed');
  assert.equal(sheet.tabs.goals[1][2], 'second');
});

test('keeps edits made while signed out and sends them after', async () => {
  const sheet = fakeSheet();
  let ok = true;
  const a = join(sheet, sheet.fetch, { token: () => (ok ? 'x' : null), forget() {}, signIn: async () => { ok = true; } });
  await until(() => a.status.state === 'saved');
  ok = false;
  a.save('goals', 'g1', { title: 'offline' });
  assert.equal(a.status.state, 'signed-out');
  assert.equal(a.backend.unsaved, true);
  await a.backend.signIn();
  await until(() => sheet.tabs.goals.length === 2);
  assert.equal(a.backend.unsaved, false);
});

test('retries after a failed save without losing or repeating it', async () => {
  const sheet = fakeSheet();
  let fail = false;
  const a = join(sheet, async (url, init) => (fail && init.method === 'POST' ? new Response('{"error":{"message":"busy"}}', { status: 503 }) : sheet.fetch(url, init)));
  await until(() => a.status.state === 'saved');
  fail = true;
  a.save('goals', 'g1', { title: 'try' });
  await until(() => a.status.state === 'error');
  assert.equal(row(a, 'goals', 'g1').title, 'try');
  fail = false;
  await until(() => a.status.state === 'saved' && sheet.tabs.goals.length === 2);
});

test('live edits show at once and stay while the Sheet catches up', async () => {
  const sheet = fakeSheet();
  const live = bus();
  let hold = false;
  const a = join(sheet, async (u, i) => (hold ? new Promise(() => {}) : sheet.fetch(u, i)), auth, live());
  const b = join(sheet, sheet.fetch, auth, live());
  for (const s of [a, b]) await until(() => s.status.state === 'saved');
  a.save('goals', 'g1', { title: 'old', personId: 'p' });
  await until(() => sheet.tabs.goals.length === 2);
  hold = true; // a's saves are now stuck, so only the relay can carry this
  a.save('goals', 'g1', { title: 'new' });
  assert.equal(row(b, 'goals', 'g1').title, 'new');
  await wait(400); // b reads the Sheet several times, which still says "old"
  assert.equal(sheet.tabs.goals[1][2], 'old');
  assert.equal(row(b, 'goals', 'g1').title, 'new');
});

test('editing a row someone else just made does not create it twice', async () => {
  const sheet = fakeSheet();
  const live = bus();
  const [a, b] = [join(sheet, sheet.fetch, auth, live()), join(sheet, sheet.fetch, auth, live())];
  for (const s of [a, b]) await until(() => s.status.state === 'saved');
  a.save('entries', 'w|p', { weekId: 'w', personId: 'p' });
  b.save('entries', 'w|p', { motto: 'quick' });
  await until(() => sheet.tabs.entries[1]?.[3] === 'quick');
  await wait(300);
  assert.equal(sheet.tabs.entries.length, 2);
  assert.equal(row(a, 'entries', 'w|p').personId, 'p');
});

test('our newer edit beats a live one for the same field', async () => {
  const sheet = fakeSheet();
  const live = bus();
  const [a, b] = [join(sheet, sheet.fetch, auth, live()), join(sheet, sheet.fetch, auth, live())];
  for (const s of [a, b]) await until(() => s.status.state === 'saved');
  a.save('goals', 'g1', { title: 'a' });
  await until(() => sheet.tabs.goals.length === 2);
  a.save('goals', 'g1', { title: 'a again' });
  b.save('goals', 'g1', { title: 'b last' });
  assert.equal(row(b, 'goals', 'g1').title, 'b last');
  await until(() => a.status.state === 'saved' && b.status.state === 'saved');
  await wait(300);
  assert.equal(row(a, 'goals', 'g1').title, row(b, 'goals', 'g1').title);
});

test('ignores malformed live edits', async () => {
  const sheet = fakeSheet();
  const me = { ready: true, connect() {}, listen(h) { me.h = h; }, send() {} };
  const a = join(sheet, sheet.fetch, auth, me);
  await until(() => a.status.state === 'saved');
  for (const bad of [{}, { table: 'nope', id: 'x', patch: {} }, { table: 'goals', id: 3, patch: {} }, { table: 'goals', id: 'x' }]) me.h.onEdit(bad);
  me.h.onEdit({ table: 'goals', id: 'g', patch: { title: 5, sneaky: 'no' } });
  assert.equal(row(a, 'goals', 'g').title, '5');
  assert.equal('sneaky' in row(a, 'goals', 'g'), false);
});

test('renews an expired or rejected sign-in without asking', async () => {
  const sheet = fakeSheet();
  let token = null, renewals = 0, reject = true;
  const a = join(sheet, async (u, i) => {
    if (reject) { reject = false; return new Response('{}', { status: 401 }); }
    return sheet.fetch(u, i);
  }, { token: () => token, forget() { token = null; }, renew: async () => { renewals++; return (token = 'x'); } });
  await until(() => a.status.state === 'saved');
  assert.equal(renewals, 2);
});
