import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeSheet } from './fake-sheet.mjs';
import { sheetsBackend } from '../src/sheets.js';
import { createStore } from '../src/store.js';

globalThis.document ??= { addEventListener() {}, hidden: false };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn) => { for (let i = 0; i < 100; i++) { if (fn()) return; await wait(50); } assert.fail(`Timed out: ${fn}`); };
const auth = { token: () => 'x', forget() {} };
const join = (sheet, fetchFn = sheet.fetch, a = auth) => createStore(sheetsBackend({ sheetId: 's', auth: a, fetchFn, pollMs: 100 }));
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
