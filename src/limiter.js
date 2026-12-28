// The shared flood guard: every /api/ request is counted per address in one of a few Durable Objects
// (in memory, nothing stored). Cloudflare's own rate limiting binding counts loosely per machine and
// let 800 quick requests from one address through in a test, so the count that must hold lives here.
// Only the Worker can reach these objects.

const WINDOW_MS = 60000;
const MAX = 300; // requests per address per minute; a phone using the app makes a few per screen

export class Limiter {
  constructor(ctx) {
    this.ctx = ctx;
    this.hits = new Map();
  }

  async fetch(request) {
    const key = request.headers.get('x-key') || '';
    const now = Date.now();
    let e = this.hits.get(key);
    if (!e || now - e.start >= WINDOW_MS) {
      if (this.hits.size > 20000) for (const [k, v] of this.hits) if (now - v.start >= WINDOW_MS) this.hits.delete(k);
      e = { start: now, n: 0 };
      this.hits.set(key, e);
    }
    e.n++;
    if (e.n > MAX) return new Response(null, { status: 429, headers: { 'retry-after': String(Math.max(1, Math.ceil((e.start + WINDOW_MS - now) / 1000))) } });
    return new Response(null, { status: 204 });
  }
}
