// Passes edits between open Nest Report pages the moment they are typed.
// It stores nothing: the Google Sheet stays the only copy of the data.
//
// A browser connects, then sends { type: 'hello', token }, its Google sign-in.
// The relay asks Google whether that sign-in can open the Sheet. Until Google
// says yes, the connection can neither send edits nor receive them.

const HOUR = 60 * 60 * 1000;
const HELLO_MS = 10_000; // how long a new connection has to say hello
const MAX_MESSAGE = 100_000;
const MAX_CONNECTIONS = 30;

export default {
  fetch(request, env) {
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

  async canOpenSheet(token) {
    if (typeof token !== 'string' || !token) return false;
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(this.env.SHEET_ID)}?fields=spreadsheetId`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    return Boolean(res?.ok);
  }
}

const isAllowed = (ws) => ws.deserializeAttachment().until > Date.now();
