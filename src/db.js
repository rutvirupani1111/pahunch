// Neon Postgres over its HTTPS SQL endpoint with plain fetch. No driver, no dependencies.
import { ApiError } from './util.js';

function toParam(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export class DbError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code; // Postgres SQLSTATE when the database answered, like 23505 for a duplicate
  }
}

// SQLSTATE classes that mean "try again" rather than "this request is wrong": connection problems,
// serialization failures and deadlocks, and the server shutting down or out of resources.
const TRANSIENT = /^(08|40|53|57P)/;
export const isTransient = (err) => err instanceof DbError && (err.status === 0 || (err.status >= 500 && !err.code) || TRANSIENT.test(err.code));

// readOnly: the request only reads (or runs statements that are safe to repeat), so one quiet retry
// after a dropped connection or a waking database is allowed. Writes are never retried here, because
// the first attempt may have been applied before the connection dropped.
export function makeDb(url, { readOnly = false } = {}) {
  if (!url) throw new ApiError(503, 'db_missing', 'The service is not set up yet. Please try again later.');
  const host = new URL(url).hostname;
  const sqlUrl = `https://${host}/sql`;

  async function attempt(payload, extra) {
    let res;
    try {
      res = await fetch(sqlUrl, {
        method: 'POST',
        headers: { 'Neon-Connection-String': url, 'Content-Type': 'application/json', ...extra },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      throw new DbError(0, 'network', 'database unreachable: ' + (err && err.name));
    }
    const body = await res.text();
    if (!res.ok) {
      let code = '';
      let message = '';
      try { const j = JSON.parse(body); code = j.code || ''; message = j.message || ''; } catch { /* not JSON */ }
      throw new DbError(res.status, code, `database error ${res.status} ${code} ${message}`.trim());
    }
    try { return JSON.parse(body); } catch { throw new DbError(502, '', 'database answer was not JSON'); }
  }

  async function post(payload, extra = {}) {
    try {
      return await attempt(payload, extra);
    } catch (err) {
      if (!readOnly || !isTransient(err)) throw err;
      await new Promise((r) => setTimeout(r, 300));
      return attempt(payload, extra);
    }
  }

  return {
    async query(query, params = []) {
      const data = await post({ query, params: params.map(toParam) });
      return Array.isArray(data.rows) ? data.rows : [];
    },
    async one(query, params = []) {
      const rows = await this.query(query, params);
      return rows[0] || null;
    },
    // Several statements in one request and one transaction; all roll back if one fails.
    async tx(statements) {
      const data = await post(
        { queries: statements.map(([query, params = []]) => ({ query, params: params.map(toParam) })) },
        { 'Neon-Batch-Isolation-Level': 'ReadCommitted', 'Neon-Batch-Read-Only': 'false' },
      );
      const results = Array.isArray(data.results) ? data.results : [];
      return statements.map((_, i) => (results[i] && Array.isArray(results[i].rows) ? results[i].rows : []));
    },
  };
}

// Fixed-window counters. Each item: [bucket, windowSeconds, limit, cost = 1]. One request for all of them.
// Returns null when every bucket is under its limit, or the seconds to wait for the first one that is over.
export async function rateLimit(db, items) {
  const sql = `insert into rate_limits (bucket, window_start, hits) values ($1, now(), $3::int)
    on conflict (bucket) do update set
      hits = case when rate_limits.window_start < now() - make_interval(secs => $2::int) then $3::int else rate_limits.hits + $3::int end,
      window_start = case when rate_limits.window_start < now() - make_interval(secs => $2::int) then now() else rate_limits.window_start end
    returning hits, greatest(1, ceil(extract(epoch from (window_start + make_interval(secs => $2::int) - now()))))::int as wait`;
  const results = await db.tx(items.map(([bucket, secs, , cost = 1]) => [sql, [bucket, secs, cost]]));
  for (let i = 0; i < items.length; i++) {
    const row = results[i][0];
    if (row && Number(row.hits) > items[i][2]) return Number(row.wait) || 60;
  }
  return null;
}
