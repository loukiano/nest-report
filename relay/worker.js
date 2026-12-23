// Passes edits between open Nest Report pages the moment they are typed.
// It stores nothing: the Google Sheet stays the only copy of the data.
//
// A browser connects, then sends { type: 'hello', token }, its Google sign-in.
// The relay asks Google whether that sign-in can open the Sheet. Until Google
// says yes, the connection can neither send edits nor receive them.
//
// It also keeps people signed in (see session below), still storing nothing.

const HOUR = 60 * 60 * 1000;
const HELLO_MS = 10_000; // how long a new connection has to say hello
const MAX_MESSAGE = 100_000;
const MAX_CONNECTIONS = 30;

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (['/login', '/callback', '/refresh'].includes(pathname)) return session(request, env);
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Nest Report relay\n');
    const allowed = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim());
    if (!env.SHEET_ID || !allowed.includes(request.headers.get('Origin'))) return new Response('Not allowed\n', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName(env.SHEET_ID)).fetch(request);
  },
};

// One room holds everyone's connection. It sleeps while nobody is typing, so
// what it knows about each connection is kept on the socket, not in memory.
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch() {
    if (this.ctx.getWebSockets().length >= MAX_CONNECTIONS) return new Response('Full\n', { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ joined: Date.now(), until: 0 });
    await this.ctx.storage.setAlarm(Date.now() + HELLO_MS + 1000);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return ws.close(1009, 'Message too large');
    let msg;
    try { msg = JSON.parse(raw); } catch { return ws.close(1007, 'Not JSON'); }

    if (msg?.type === 'hello') {
      if (!(await this.canOpenSheet(msg.token))) return ws.close(4401, 'No access to the Sheet');
      // Checked again every hour, so removing someone from the Sheet cuts them off here too.
      ws.serializeAttachment({ until: Date.now() + HOUR });
      return ws.send(JSON.stringify({ type: 'ready' }));
    }

    if (!isAllowed(ws)) return ws.close(4401, 'Say hello first');
    if (msg?.type !== 'edit') return;
    const { table, id, patch } = msg;
    const out = JSON.stringify({ type: 'edit', table, id, patch });
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      const { until } = other.deserializeAttachment();
      try {
        if (isAllowed(other)) other.send(out);
        else if (until) other.close(4401, 'Time to check in again');
      } catch { /* that connection is already closing */ }
    }
  }

  /** Drop connections that never said hello. */
  async alarm() {
    let waiting = false;
    for (const ws of this.ctx.getWebSockets()) {
      const { joined, until } = ws.deserializeAttachment();
      if (until) continue;
      if (Date.now() - joined >= HELLO_MS) ws.close(4401, 'No hello');
      else waiting = true;
    }
    if (waiting) await this.ctx.storage.setAlarm(Date.now() + HELLO_MS);
  }

  canOpenSheet(token) {
    return canOpenSheet(this.env, token);
  }
}

async function canOpenSheet(env, token) {
  if (typeof token !== 'string' || !token) return false;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(env.SHEET_ID)}?fields=spreadsheetId`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  return Boolean(res?.ok);
}

// ---- Staying signed in ----
// /login sends the browser to Google, which comes back to /callback with a code. The code becomes a refresh
// token that goes into an HttpOnly cookie, encrypted, so page scripts can't read it and nothing is kept here.
// /refresh trades the cookie for an hour-long access token. After 90 days it is time to sign in again.

const DAYS_90 = 90 * 24 * 60 * 60;
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const cookie = (name, value, maxAge, rest) => `${name}=${value}; Max-Age=${maxAge}; HttpOnly; Secure; ${rest}`;
const readCookie = (request, name) => request.headers.get('Cookie')?.match(new RegExp(`(?:^|; )${name}=([^;]*)`))?.[1];
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const sealKey = async (secret) => crypto.subtle.importKey(
  'raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)), 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(env, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(env.SEAL_KEY), new TextEncoder().encode(JSON.stringify(data)));
  return `${b64(iv)}.${b64(new Uint8Array(body))}`;
}

/** What was sealed, or null if it was tampered with, sealed with another key, or has expired. */
async function unseal(env, sealed) {
  try {
    const [iv, body] = sealed.split('.').map(unb64);
    const data = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await sealKey(env.SEAL_KEY), body)));
    return data.until > Date.now() ? data : null;
  } catch { return null; }
}

const askGoogle = (env, params) => fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }),
});

async function session(request, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SEAL_KEY || !env.APP_URL) {
    return new Response('Sign-in is not set up\n', { status: 501 });
  }
  const url = new URL(request.url);
  const redirect_uri = `${url.origin}/callback`;

  if (url.pathname === '/login') {
    const state = crypto.randomUUID();
    const to = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    // prompt=consent: without it Google only hands out a refresh token the very first time.
    to.search = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri, state, scope: SCOPE, response_type: 'code', access_type: 'offline', prompt: 'consent' });
    return new Response(null, { status: 302, headers: { Location: to, 'Set-Cookie': cookie('state', state, 600, 'SameSite=Lax; Path=/callback') } });
  }

  if (url.pathname === '/callback') {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state || state !== readCookie(request, 'state')) return new Response('Sign-in did not finish. Close this and try again.\n', { status: 400 });
    const res = await askGoogle(env, { grant_type: 'authorization_code', code, redirect_uri });
    const got = res.ok ? await res.json() : {};
    if (!got.refresh_token) return new Response('Google did not complete the sign-in. Close this and try again.\n', { status: 502 });
    if (!(await canOpenSheet(env, got.access_token))) return new Response('That Google account cannot open the Sheet.\n', { status: 403 });
    const sealed = await seal(env, { refresh: got.refresh_token, until: Date.now() + DAYS_90 * 1000 });
    return new Response('<!doctype html><meta charset="utf-8"><p>Signed in. You can close this.</p><script>close()</script>', {
      headers: { 'Content-Type': 'text/html', 'Set-Cookie': cookie('session', sealed, DAYS_90, 'SameSite=Strict; Path=/refresh') },
    });
  }

  // /refresh: only our own pages may ask.
  const origin = request.headers.get('Origin');
  if (request.method !== 'POST' || !env.ALLOWED_ORIGINS.split(',').some((o) => o.trim() === origin)) {
    return new Response('Not allowed\n', { status: 403 });
  }
  const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', 'Cache-Control': 'no-store', Vary: 'Origin' };
  const no = (status) => new Response(null, { status, headers });
  const saved = await unseal(env, readCookie(request, 'session'));
  if (!saved) return no(401);
  const res = await askGoogle(env, { grant_type: 'refresh_token', refresh_token: saved.refresh });
  if (!res.ok) return no(res.status < 500 ? 401 : 502);
  const got = await res.json();
  // Checked every time, so removing someone from the Sheet ends their sign-in here too.
  if (!(await canOpenSheet(env, got.access_token))) return no(403);
  return Response.json({ access_token: got.access_token, expires_in: got.expires_in }, { headers });
}

const isAllowed = (ws) => ws.deserializeAttachment().until > Date.now();
