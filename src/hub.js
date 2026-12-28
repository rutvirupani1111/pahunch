// One Durable Object holds every live connection with the hibernation API, so idle phones cost nothing.
// Each connection carries tags (its user, its organisations, the cities it watches). A change in the
// app publishes a small "this changed, fetch again" event to some tags; it never carries private data,
// because every phone fetches the new state through the API, which checks who may see what.
// Only the Worker can reach this object: it checks the session and passes the tags in x-tags.

const SOCKETS_PER_USER = 8;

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
      const userTag = tags.find((t) => t.startsWith('u:'));
      if (userTag) {
        const open = this.ctx.getWebSockets(userTag);
        // A person with too many tabs open loses the oldest connection, never the new one.
        for (let i = 0; i <= open.length - SOCKETS_PER_USER; i++) {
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

  async webSocketMessage(ws, message) {
    if (message === 'ping') ws.send('pong');
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch { /* already closed */ }
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
  }
}
