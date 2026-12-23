import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.WebSocketRequestResponsePair ??= class {};
const { default: worker, Room } = await import('../relay/worker.js');

const socket = (state) => {
  const s = { sent: [], closed: null, state };
  return Object.assign(s, {
    send: (m) => s.sent.push(JSON.parse(m)),
    close: (code) => { s.closed = code; },
    serializeAttachment: (v) => { s.state = v; },
    deserializeAttachment: () => s.state,
  });
};
const room = (...sockets) => new Room({
  setWebSocketAutoResponse() {}, getWebSockets: () => sockets, storage: { setAlarm() {} },
}, { SHEET_ID: 'sheet' });
const google = (t) => t.mock.method(globalThis, 'fetch', async (url, init) => {
  assert.match(url, /spreadsheets\/sheet\?/);
  return new Response('{}', { status: init.headers.Authorization === 'Bearer good' ? 200 : 403 });
});
const fresh = () => ({ joined: Date.now(), until: 0 });
const say = (r, s, msg) => r.webSocketMessage(s, JSON.stringify(msg));
const edit = { type: 'edit', table: 'goals', id: 'g', patch: { title: 'x' } };

test('passes edits only between people who can open the Sheet', async (t) => {
  google(t);
  const [a, b, stranger] = [fresh(), fresh(), fresh()].map(socket);
  const r = room(a, b, stranger);
  await say(r, a, { type: 'hello', token: 'good' });
  await say(r, b, { type: 'hello', token: 'good' });
  await say(r, a, edit);
  assert.deepEqual(a.sent, [{ type: 'ready' }]);
  assert.deepEqual(b.sent, [{ type: 'ready' }, edit]);
  assert.deepEqual(stranger.sent, []);
});

test('turns away a bad sign-in, and edits sent before hello', async (t) => {
  google(t);
  const [a, bad, eager] = [{ until: Date.now() + 1e6 }, fresh(), fresh()].map(socket);
  const r = room(a, bad, eager);
  await say(r, bad, { type: 'hello', token: 'nope' });
  await say(r, eager, edit);
  assert.equal(bad.closed, 4401);
  assert.equal(eager.closed, 4401);
  assert.deepEqual(a.sent, []);
});

test('checks people again after an hour, and drops silent connections', async () => {
  const [a, old, silent] = [{ until: Date.now() + 1e6 }, { until: Date.now() - 1 }, { joined: Date.now() - 60_000, until: 0 }].map(socket);
  const r = room(a, old, silent);
  await say(r, a, edit);
  assert.deepEqual(old.sent, []);
  assert.equal(old.closed, 4401);
  await r.alarm();
  assert.equal(silent.closed, 4401);
  assert.equal(a.closed, null);
});

test('refuses pages from other addresses', async () => {
  const env = { SHEET_ID: 'sheet', ALLOWED_ORIGINS: 'http://localhost:5178, https://me.github.io' };
  const req = (Origin) => ({ headers: new Headers({ Upgrade: 'websocket', Origin }) });
  assert.equal((await worker.fetch(req('https://evil.example'), env)).status, 403);
  assert.equal((await worker.fetch(req('https://me.github.io'), { ...env, SHEET_ID: '' })).status, 403);
});
