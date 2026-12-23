const RETRY_MS = 15_000;
const PING_MS = 25_000;

// The optional fast path between open pages (see relay/). Losing it only means
// waiting for the next read of the Sheet, so nothing here ever reports an error.
export function liveConnection({ url, token, Socket = globalThis.WebSocket }) {
  let ws = null, ready = false, lastTry = 0, beat, heard = true;
  let onEdit = () => {}, onChange = () => {};

  const setReady = (next) => { if (ready !== next) { ready = next; onChange(); } };
  const drop = () => {
    clearInterval(beat);
    const old = ws;
    ws = null;
    if (old) { old.onclose = old.onmessage = old.onopen = null; old.close(); }
    setReady(false);
  };

  return {
    get ready() { return ready; },
    listen(handlers) { ({ onEdit, onChange } = handlers); },
    /** Safe to call often: does nothing while connected, and spaces out retries. */
    connect() {
      if (ws || !token() || Date.now() - lastTry < RETRY_MS) return;
      lastTry = Date.now();
      try { ws = new Socket(url); } catch { ws = null; return; }
      // The sign-in goes in the first message, not the address, so it never lands in a log.
      ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', token: token() }));
      ws.onclose = drop;
      ws.onmessage = ({ data }) => {
        heard = true;
        if (data === 'pong') return;
        const msg = JSON.parse(data);
        if (msg.type === 'ready') setReady(true);
        if (msg.type === 'edit') onEdit(msg);
      };
      // A laptop that slept can hold a dead connection that never says it closed.
      heard = true;
      beat = setInterval(() => {
        if (!heard) return drop();
        heard = false;
        if (ws.readyState === 1) ws.send('ping');
      }, PING_MS);
    },
    send(edit) { if (ready) ws.send(JSON.stringify({ type: 'edit', ...edit })); },
  };
}
