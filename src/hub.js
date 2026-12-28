// One Durable Object holds every live connection with the hibernation API, so idle phones cost nothing.
// Each connection carries tags (its user, its organisations, the cities it watches). A change in the
// app publishes a small "this changed, fetch again" event to some tags; it never carries private data,
// because every phone fetches the new state through the API, which checks who may see what.
// Only the Worker can reach this object: it checks the session and passes the tags in x-tags.

const SOCKETS_PER_USER = 8;
const SOCKETS_PER_ADDRESS = 30; // signed-out viewers of public pages; many people can share one address

export class Hub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch { /* local runs */ }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      if (request.headers.get('upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      let tags = [];
      try { tags = JSON.parse(decodeURIComponent(request.headers.get('x-tags') || '[]')); } catch { tags = []; }
      tags = tags.filter((t) => typeof t === 'string' && t.length <= 200).slice(0, 10);
      // A person (or, signed out, an address) with too many connections open loses the oldest one,
      // never the new one, so a script cannot pile up connections here.
      const userTag = tags.find((t) => t.startsWith('u:'));
      const ipTag = userTag ? null : tags.find((t) => t.startsWith('i:'));
      const capTag = userTag || ipTag;
      if (capTag) {
        const open = this.ctx.getWebSockets(capTag);
        const max = userTag ? SOCKETS_PER_USER : SOCKETS_PER_ADDRESS;
        for (let i = 0; i <= open.length - max; i++) {
          try { open[i].close(4000, 'too many'); } catch { /* already gone */ }
        }
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], tags);
      pair[1].send(JSON.stringify({ t: 'hello' }));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === '/publish' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return new Response('bad body', { status: 400 }); }
      const tags = Array.isArray(body.tags) ? body.tags.slice(0, 500) : [];
      const msg = JSON.stringify(body.event || {});
      const seen = new Set();
      let sent = 0;
      for (const tag of tags) {
        for (const ws of this.ctx.getWebSockets(String(tag))) {
          if (seen.has(ws)) continue;
          seen.add(ws);
          try { ws.send(msg); sent++; } catch { /* closed */ }
        }
      }
      return Response.json({ sent });
    }
    return new Response('not found', { status: 404 });
  }

  // Phones only ever send "ping". Anything else, or anything large, closes that connection.
  async webSocketMessage(ws, message) {
    if (message === 'ping') { ws.send('pong'); return; }
    try { ws.close(1008, 'unexpected'); } catch { /* already closed */ }
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch { /* already closed */ }
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
  }
}
