// Photo bytes, kept in a Durable Object's own SQLite storage (free plan) instead of the Postgres
// database. One vault per organisation, or one per demo space. Only the Worker can reach it; the
// Worker decides who may see a photo from the photos table first.

const MAX_BYTES = 1200000;

export class Vault {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, bytes BLOB NOT NULL, created INTEGER NOT NULL)');
  }

  async fetch(request) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/b\/([A-Za-z0-9_-]{6,40})$/);
    if (m && request.method === 'PUT') {
      const mime = request.headers.get('x-mime') || 'image/jpeg';
      const buf = await request.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > MAX_BYTES) return new Response('too big', { status: 413 });
      this.sql.exec('INSERT OR REPLACE INTO blobs (id, mime, size, bytes, created) VALUES (?, ?, ?, ?, ?)', m[1], mime, buf.byteLength, buf, Date.now());
      return Response.json({ ok: true });
    }
    if (m && request.method === 'GET') {
      const row = this.sql.exec('SELECT mime, bytes FROM blobs WHERE id = ?', m[1]).toArray()[0];
      if (!row) return new Response('not found', { status: 404 });
      return new Response(row.bytes, { headers: { 'Content-Type': row.mime } });
    }
    if (m && request.method === 'DELETE') {
      this.sql.exec('DELETE FROM blobs WHERE id = ?', m[1]);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/wipe' && request.method === 'POST') {
      await this.ctx.storage.deleteAll();
      return Response.json({ ok: true });
    }
    return new Response('not found', { status: 404 });
  }
}
