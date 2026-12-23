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
  const req = (Origin) => ({ url: 'https://relay.example/', headers: new Headers({ Upgrade: 'websocket', Origin }) });
  assert.equal((await worker.fetch(req('https://evil.example'), env)).status, 403);
  assert.equal((await worker.fetch(req('https://me.github.io'), { ...env, SHEET_ID: '' })).status, 403);
});

const env = {
  SHEET_ID: 'sheet', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', SEAL_KEY: 'key',
  APP_URL: 'https://app.example', ALLOWED_ORIGINS: 'https://app.example',
};
const get = (path, headers = {}, method = 'GET') => worker.fetch(new Request(`https://relay.example${path}`, { method, headers }), env);
const refresh = (Cookie, Origin = 'https://app.example') => get('/refresh', { Cookie, Origin }, 'POST');
const value = (res) => res.headers.get('Set-Cookie').split(';')[0];

test('signs in once, then renews from an encrypted cookie for 90 days', async (t) => {
  let canOpen = true;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (!String(url).includes('/token')) return new Response('{}', { status: canOpen ? 200 : 403 });
    const code = init.body.get('grant_type') === 'authorization_code';
    return Response.json({ access_token: 'access', expires_in: 3600, ...(code && { refresh_token: 'long-lived' }) });
  });
  const login = await get('/login');
  const state = new URL(login.headers.get('Location')).searchParams.get('state');
  assert.equal((await get(`/callback?code=c&state=forged`, { Cookie: value(login) })).status, 400);
  const done = await get(`/callback?code=c&state=${state}`, { Cookie: value(login) });
  assert.match(done.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Strict/);
  const session = value(done);
  assert.doesNotMatch(session, /long-lived/);

  assert.deepEqual(await (await refresh(session)).json(), { access_token: 'access', expires_in: 3600 });
  assert.equal((await refresh(session, 'https://evil.example')).status, 403);
  assert.equal((await refresh(`${session}x`)).status, 401);
  canOpen = false;
  assert.equal((await refresh(session)).status, 403);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 91 * 24 * 3600 * 1000 });
  assert.equal((await refresh(session)).status, 401);
});
