// Pahunch Worker: the API, sign-in and tenancy. Pages, scripts and images in public/ are static assets
// and never run this code (see wrangler.jsonc). Data lives in Neon Postgres; live updates go through
// the Hub Durable Object; photo bytes live in Vault Durable Objects.
import {
  APP_VERSION, LANGS, ApiError, text, oneOf, int, bool, email as cleanEmail, password as cleanPassword, phone as cleanPhone,
  httpsUrl, ymd, isoTime, coord, citySlug, slugify, distanceKm, randomId, randomToken, pledgeCode, recoveryCode,
  normaliseRecovery, sha256hex, hmac, deviceLabel, csvCell, badInput,
} from './util.js';
import { makeDb, rateLimit, DbError, isTransient } from './db.js';
import { qrSvg } from './qr.js';
import { parseNeed, CATEGORIES } from './ai.js';
import { seedDemo, DEMO_ROLES } from './demo.js';
import { cleanImage } from './image.js';
import { pushEndpointOk, pushKeysOk, vapidPublicKey, sendPushes } from './push.js';

export { Hub } from './hub.js';
export { Vault } from './vault.js';
export { Hasher } from './hasher.js';
export { Limiter } from './limiter.js';

const SESSION_DAYS = 30;
const DEMO_HOURS = 24;
const MAX_JSON = 20000;
const MAX_PHOTO = 900000;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PAGE = 20;
const NGO_TYPES = ['trust', 'society', 'section8', 'school', 'govt', 'other'];
const TEAM_TYPES = ['company', 'society', 'college', 'group'];
const NGO_ROLES = ['admin', 'staff', 'volunteer'];
const TEAM_ROLES = ['admin', 'member'];
const VEHICLES = ['none', 'bike', 'car', 'tempo'];
const METHODS = ['dropoff', 'courier', 'shop'];
const DIETS = ['veg', 'nonveg', 'egg'];
const FOOD_UNITS = ['plates', 'kg'];
const COOKED_MAX_HOURS = 4; // a pickup window must close within this many hours of cooking
const GRACE_MIN = 30; // a volunteer who accepted may still pick up this long after the window closes
const ACTIVE_PICKUPS_PER_VOLUNTEER = 3;
const PHOTOS_PER_ITEM = 6;
const OPEN_PLEDGES_PER_DONOR = 30; // promised but not yet delivered, at one time
const SAME_WRITE_SECONDS = 60; // the same pledge, food post or need sent again this soon is the first one

const ID = '[a-z2-9]{15}';
const RE = {
  user: new RegExp(`^u${ID}$`), org: new RegExp(`^o${ID}$`), need: new RegExp(`^n${ID}$`),
  pledge: new RegExp(`^p${ID}$`), food: new RegExp(`^f${ID}$`), pickup: new RegExp(`^k${ID}$`), photo: new RegExp(`^h${ID}$`),
};
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

const API_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
};

// ---------- small helpers ----------

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...headers } });
}

const notFound = (what = 'item') => new ApiError(404, 'not_found', `We could not find this ${what}. It may have been removed.`);
const forbidden = (msg = 'You do not have access to this.') => new ApiError(403, 'forbidden', msg);
const conflict = (code, msg, extra = {}) => new ApiError(409, code, msg, extra);

function slowDown(wait) {
  const mins = Math.max(1, Math.ceil(wait / 60));
  return new ApiError(429, 'slow_down', `Too many tries. Please wait ${mins} minute${mins === 1 ? '' : 's'} and try again.`, { wait });
}

function cookieNames(env) {
  const p = env.DEV === '1' ? '' : '__Host-';
  return { sid: p + 'pa_sid', home: p + 'pa_home' };
}

function getCookie(request, name) {
  const all = request.headers.get('cookie') || '';
  for (const part of all.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function cookie(env, name, value, maxAgeSec) {
  const secure = env.DEV === '1' ? '' : '; Secure';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

// Neon sends timestamps as "2026-12-28 10:15:42.123456+00". This turns them into ISO strings.
function iso(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  let s = String(v).replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d\d)$/, '$1:00');
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
const ms = (v) => (v ? new Date(iso(v)).getTime() : 0);
const num = (v) => (v === null || v === undefined ? 0 : Number(v));

function likeEscape(s) {
  return s.replace(/[\\%_]/g, (m) => '\\' + m);
}

// Reads a request body without ever holding more than max bytes, even when no length is declared.
async function readCapped(request, max) {
  const tooBig = () => new ApiError(413, 'too_big', 'This is too large to send.');
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > max) throw tooBig();
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      try { await reader.cancel(); } catch { /* closed */ }
      throw tooBig();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const ch of chunks) { out.set(ch, off); off += ch.byteLength; }
  return out;
}

function magicOk(b, mime) {
  if (b.length < 12) return false;
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (mime === 'image/png') return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (mime === 'image/webp') return b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  return false;
}

// ---------- request context ----------

class Ctx {
  constructor(request, env, exec) {
    this.request = request;
    this.env = env;
    this.exec = exec;
    this.url = new URL(request.url);
    this.ip = ipPrefix(request.headers.get('cf-connecting-ip') || '0.0.0.0');
    this._db = null;
    this._session = undefined;
    this.cookies = [];
  }
  db() {
    const readOnly = this.request.method === 'GET' || this.request.method === 'HEAD';
    return this._db || (this._db = makeDb(this.env.DATABASE_URL, { readOnly }));
  }
  after(p) { try { this.exec.waitUntil(Promise.resolve(p).catch((e) => console.error('after', e && e.message))); } catch { /* local */ } }
  async ipKey() { return this._ipk || (this._ipk = await hmac(await serverKey(this.env, 'ip'), this.ip)); }
  async body() {
    const ct = this.request.headers.get('content-type') || '';
    if (!ct.startsWith('application/json')) throw new ApiError(415, 'bad_type', 'Send this as JSON.');
    const raw = await readCapped(this.request, MAX_JSON);
    try {
      const b = JSON.parse(new TextDecoder().decode(raw) || '{}');
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('shape');
      return b;
    } catch {
      throw new ApiError(400, 'bad_json', 'We could not read what was sent. Please try again.');
    }
  }
  async session() {
    if (this._session !== undefined) return this._session;
    this._session = null;
    const token = getCookie(this.request, cookieNames(this.env).sid);
    if (!token || !TOKEN_RE.test(token)) return null;
    const hash = await sha256hex(token);
    const row = await this.db().one(
      `select u.*, s.id_hash as sid_hash, s.expires_at as sid_expires from sessions s join users u on u.id = s.user_id
       where s.id_hash = $1 and s.expires_at > now()`, [hash]);
    if (!row) return null;
    this._session = { user: row, hash };
    // Sliding expiry: a session used in its last 20 days gets a fresh 30.
    if (ms(row.sid_expires) - Date.now() < 20 * 86400000 && !row.demo_role) {
      this.after(this.db().query(`update sessions set expires_at = now() + interval '${SESSION_DAYS} days' where id_hash = $1`, [hash]));
      this.cookies.push(cookie(this.env, cookieNames(this.env).sid, token, SESSION_DAYS * 86400));
    }
    return this._session;
  }
  async user() { const s = await this.session(); return s ? s.user : null; }
  async auth() {
    const u = await this.user();
    if (!u) throw new ApiError(401, 'signed_out', 'Please sign in to continue.');
    return u;
  }
  async space() { const u = await this.user(); return u ? u.space : 'main'; }
  async limit(items) {
    const wait = await rateLimit(this.db(), items);
    if (wait) throw slowDown(wait);
  }
  publish(tags, event) {
    const list = [...new Set(tags.filter(Boolean))];
    if (!list.length || !this.env.HUB) return;
    const stub = this.env.HUB.get(this.env.HUB.idFromName('hub'));
    this.after(stub.fetch('https://hub/publish', { method: 'POST', body: JSON.stringify({ tags: list, event }), headers: { 'Content-Type': 'application/json' } }));
  }
}

// Limits count an IPv6 address by its /64 network: one phone or home line gets a whole /64, so counting
// single addresses would let one person rotate through millions of them.
function ipPrefix(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? [] : (tail ? tail.split(':') : []);
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '') || '0').join(':') + '::/64';
}

async function serverKey(env, purpose) {
  return hmac(env.IP_SALT || 'pahunch-dev', 'key:' + purpose);
}

async function hasher(env, payload) {
  const stub = env.HASHER.get(env.HASHER.idFromName('h' + Math.floor(Math.random() * 4)));
  let res;
  try {
    res = await stub.fetch('https://hasher/', { method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
  } catch {
    throw new ApiError(503, 'busy', 'We could not check the password just now. Please try again.');
  }
  if (!res.ok) throw new ApiError(503, 'busy', 'We could not check the password just now. Please try again.');
  return res.json();
}
const hashPassword = async (env, pw) => (await hasher(env, { op: 'hash', password: pw })).hash;
const checkPassword = async (env, pw, hash) => (await hasher(env, { op: 'verify', password: pw, hash: hash || '' })).ok === true;

// Flood guard for every /api/ request, per address. First a local count in this Worker instance (free,
// catches a burst that lands on one machine), then the shared count in a Limiter Durable Object.
// If the Limiter cannot be reached the request goes on: a guard must not take the app down.
const LOCAL_WINDOW_MS = 10000;
const LOCAL_MAX = 150;
const localHits = new Map();
function localFlood(key) {
  const now = Date.now();
  let e = localHits.get(key);
  if (!e || now - e.start > LOCAL_WINDOW_MS) {
    if (localHits.size > 5000) for (const [k, v] of localHits) if (now - v.start > LOCAL_WINDOW_MS) localHits.delete(k);
    e = { start: now, n: 0 };
    localHits.set(key, e);
  }
  e.n++;
  return e.n > LOCAL_MAX;
}

let floodWarned = false;
async function flood(c) {
  const key = await c.ipKey();
  if (localFlood(key)) throw slowDown(Math.ceil(LOCAL_WINDOW_MS / 1000));
  const ns = c.env.LIMITER;
  if (!ns) return;
  let res;
  try {
    res = await ns.get(ns.idFromName('l' + (key.charCodeAt(0) % 8))).fetch('https://limiter/', { method: 'POST', headers: { 'x-key': key } });
  } catch (err) {
    if (!floodWarned) { floodWarned = true; console.error('flood guard unreachable', err && err.message); }
    return;
  }
  if (res.status === 429) throw slowDown(Number(res.headers.get('retry-after')) || 60);
}

const isAdmin = (u) => Boolean(u && ((u.space === 'main' && u.is_admin) || u.demo_role === 'reviewer'));
const isDemo = (u) => Boolean(u && u.space !== 'main');

// Daily limits for demo spaces are per space, so one visitor cannot fill the free plan for everyone.
function bucket(u, name) { return isDemo(u) ? `demo:${u.space}:${name}` : `u:${u.id}:${name}`; }

// First statement of a write transaction: a second copy of the same write (a double tap, or a retry
// after the connection dropped) waits here until the first has committed, then finds it and stops.
const LOCK_SQL = 'select pg_advisory_xact_lock(hashtextextended($1, 0))';

// Rows that no longer mean anything are cleared on about 1 in 50 API requests, after the answer is sent.
function housekeeping(c) {
  if (Math.random() >= 0.02 || !c.env.DATABASE_URL) return;
  c.after(makeDb(c.env.DATABASE_URL).tx([
    [`delete from rate_limits where window_start < now() - interval '2 days'`],
    ['delete from sessions where expires_at < now()'],
    [`delete from inbox where read_at < now() - interval '120 days'`],
    [`delete from invites where expires_at < now() - interval '30 days'`],
  ]));
  c.after(wipeOldDemos(c));
  wakeClockAt(c, Date.now() + 60000, true); // starts the food sweep again if it ever stopped
}

// ---------- JSON shapes ----------

function userJson(r) {
  return {
    id: r.id, name: r.name, email: r.email || '', phone: r.phone || '', lang: r.lang, city: r.city || '', area: r.area || '',
    donorName: r.donor_name || '', isAdmin: isAdmin(r), demoRole: r.demo_role || null, isDemo: isDemo(r),
  };
}

function orgPublic(r) {
  return {
    id: r.id, slug: r.slug, kind: r.kind, name: r.name, orgType: r.org_type, city: r.city, area: r.area, about: r.about,
    acceptsItems: r.accepts_items, acceptsCooked: r.accepts_cooked, acceptsRation: r.accepts_ration,
    status: r.status, verified: r.status === 'verified', darpanId: r.darpan_id, reg12a: r.reg_12a, reg80g: r.reg_80g,
    isDemo: r.space !== 'main',
  };
}

function orgFull(r) {
  return {
    ...orgPublic(r), address: r.address, phone: r.phone, capPlates: num(r.cap_plates), capKg: num(r.cap_kg),
    lat: r.lat === null ? null : Number(r.lat), lng: r.lng === null ? null : Number(r.lng),
    reviewNote: r.review_note || '', reviewedAt: iso(r.reviewed_at), createdAt: iso(r.created_at), myRole: r.my_role || null,
  };
}

// A shopping link sends money to a website the NGO chose. Until a reviewer has checked the NGO, only its
// own team sees the link, so a made-up NGO cannot use a Pahunch page to send donors to a scam shop.
const shopLocked = (r, member) => !member && r.org_status !== undefined && r.org_status !== 'verified' && Boolean(r.shop_url);

function needJson(r, { member = false } = {}) {
  const locked = shopLocked(r, member);
  const out = {
    id: r.id, orgId: r.org_id, title: r.title, category: r.category, quantity: num(r.quantity), unit: r.unit, spec: r.spec,
    forWhom: r.for_whom, neededBy: r.needed_by ? String(r.needed_by).slice(0, 10) : null, dropoff: r.dropoff, timings: r.timings,
    shopUrl: locked ? '' : r.shop_url, shopLocked: locked, pledged: num(r.pledged), received: num(r.received), remaining: num(r.quantity) - num(r.pledged),
    status: r.status, createdAt: iso(r.created_at),
  };
  if (r.org_name !== undefined) {
    out.org = { id: r.org_id, name: r.org_name, slug: r.org_slug, status: r.org_status, verified: r.org_status === 'verified', city: r.org_city, area: r.org_area };
  }
  return out;
}

function pledgeJson(r, { staff = false } = {}) {
  const out = {
    id: r.id, needId: r.need_id, orgId: r.org_id, qty: num(r.qty), method: r.method, note: r.note, code: r.code, status: r.status,
    receivedQty: num(r.received_qty), receivedAt: iso(r.received_at), createdAt: iso(r.created_at),
  };
  if (r.need_title !== undefined) {
    const shopUrl = shopLocked({ org_status: r.org_status, shop_url: r.need_shop_url }, staff) ? '' : r.need_shop_url;
    out.need = { id: r.need_id, title: r.need_title, unit: r.need_unit, spec: r.need_spec, status: r.need_status, dropoff: r.need_dropoff, timings: r.need_timings, shopUrl };
  }
  if (r.org_name !== undefined) out.org = { id: r.org_id, name: r.org_name, slug: r.org_slug, phone: r.org_phone || '', city: r.org_city, area: r.org_area, address: r.org_address || '' };
  if (r.donor_name !== undefined) out.donor = { name: r.donor_name || 'Former member', phone: r.donor_phone || '' };
  if (r.team_name) out.team = { id: r.team_id, name: r.team_name };
  return out;
}

function photoJson(r) {
  return { id: r.id, url: r.src || `/api/photos/${r.id}`, isPublic: r.is_public, refType: r.ref_type, refId: r.ref_id, demo: Boolean(r.src), createdAt: iso(r.created_at) };
}

function foodState(post, pickups) {
  if (post.status === 'cancelled') return 'cancelled';
  const now = Date.now();
  const closeAt = ms(post.pickup_by);
  const live = pickups.filter((p) => p.status !== 'cancelled' && p.status !== 'missed');
  if (live.some((p) => p.status === 'on_way' || p.status === 'picked_up')) return 'moving';
  if (live.some((p) => p.status === 'claimed') && closeAt + GRACE_MIN * 60000 > now) return 'claimed';
  if (closeAt > now && num(post.remaining) > 0) return 'open';
  if (live.some((p) => p.status === 'delivered')) return 'delivered';
  if (closeAt > now) return 'claimed';
  return 'expired';
}

function pickupJson(r, { full = false } = {}) {
  const out = {
    id: r.id, postId: r.post_id, orgId: r.org_id, qty: num(r.qty), status: r.status, acceptedAt: iso(r.accepted_at), pickedAt: iso(r.picked_at),
    deliveredAt: iso(r.delivered_at), peopleServed: r.people_served === null ? null : num(r.people_served), note: r.note || '', createdAt: iso(r.created_at),
  };
  if (r.org_name !== undefined) out.org = { id: r.org_id, name: r.org_name, slug: r.org_slug, area: r.org_area };
  if (r.volunteer_name !== undefined) out.volunteer = r.volunteer_id ? { id: r.volunteer_id, name: r.volunteer_name, phone: full ? r.volunteer_phone || '' : '', vehicle: r.volunteer_vehicle || 'none' } : null;
  return out;
}

function foodJson(r, pickups = [], { full = false, viewer = null } = {}) {
  const out = {
    id: r.id, donorName: r.donor_name, dishes: r.dishes, diet: r.diet, qty: num(r.qty), unit: r.unit, remaining: num(r.remaining),
    cookedAt: iso(r.cooked_at), pickupBy: iso(r.pickup_by), graceUntil: new Date(ms(r.pickup_by) + GRACE_MIN * 60000).toISOString(),
    area: r.area, city: r.city, status: r.status, createdAt: iso(r.created_at), state: foodState(r, pickups),
    pickups: pickups.map((p) => pickupJson(p, { full })), isMine: Boolean(viewer && r.donor_id === viewer.id),
  };
  if (full) Object.assign(out, { address: r.address, contactPhone: r.contact_phone, notes: r.notes, lat: r.lat === null ? null : Number(r.lat), lng: r.lng === null ? null : Number(r.lng) });
  if (r.distance !== undefined) out.distanceKm = r.distance;
  return out;
}

// ---------- notifications ----------

// Wakes the phones of these people that asked for notifications. Food messages are marked urgent:
// a pickup window is a matter of minutes.
async function pushTo(c, userIds, kind) {
  if (!userIds.length || !c.env.VAPID_PRIVATE_JWK) return;
  const subs = await c.db().query(
    `select ps.id, ps.endpoint from push_subs ps join sessions s on s.id_hash = ps.session_hash and s.expires_at > now()
     where ps.user_id in (select jsonb_array_elements_text($1::jsonb)) limit 50`, [userIds]);
  if (!subs.length) return;
  const gone = await sendPushes(c.env, subs, { urgent: kind.startsWith('food_') });
  if (gone.length) await c.db().query('delete from push_subs where id in (select jsonb_array_elements_text($1::jsonb))', [gone]);
}

// In-app inbox rows, a live nudge and a push. Never blocks or fails the action that caused it.
function notifyUsers(c, actorId, userIds, kind, params, link) {
  const ids = [...new Set(userIds.filter((id) => id && id !== actorId))];
  if (!ids.length) return;
  c.after((async () => {
    await c.db().query(`insert into inbox (user_id, kind, params, link) select value, $2, $3::jsonb, $4 from jsonb_array_elements_text($1::jsonb)`, [ids, kind, params, link]);
    c.publish(ids.map((id) => 'u:' + id), { t: 'inbox' });
    await pushTo(c, ids, kind);
  })());
}

function notifyOrg(c, actorId, orgId, roles, kind, params, link) {
  c.after((async () => {
    const rows = await c.db().query(
      `insert into inbox (user_id, kind, params, link)
       select m.user_id, $3, $4::jsonb, $5 from members m
       where m.org_id = $1 and m.role in (select jsonb_array_elements_text($2::jsonb)) and m.user_id <> $6
       returning user_id`, [orgId, roles, kind, params, link, actorId || '']);
    c.publish(rows.map((r) => 'u:' + r.user_id), { t: 'inbox' });
    await pushTo(c, rows.map((r) => r.user_id), kind);
  })());
}

// ---------- auth ----------

async function createSession(c, userId, days = SESSION_DAYS) {
  const token = randomToken(24);
  const hash = await sha256hex(token);
  await c.db().query(`insert into sessions (id_hash, user_id, expires_at, device) values ($1, $2, now() + make_interval(hours => $3::int), $4)`,
    [hash, userId, days * 24, deviceLabel(c.request.headers.get('user-agent'))]);
  c.cookies.push(cookie(c.env, cookieNames(c.env).sid, token, days * 86400));
  return token;
}

async function signup(c) {
  const b = await c.body();
  const name = text(b.name, 'name', { min: 1, max: 60 });
  const em = cleanEmail(b.email);
  const pw = cleanPassword(b.password);
  const lang = oneOf(b.lang, 'lang', LANGS, 'en');
  // Many people can share one address (a training hall's Wi-Fi, a mobile network), so the address
  // limits are wide; they stop scripts, not a volunteer drive.
  const ipk = await c.ipKey();
  await c.limit([['signup:ip:h:' + ipk, 3600, 20], ['signup:ip:' + ipk, 86400, 60]]);
  const exists = await c.db().one('select 1 from users where email = $1', [em]);
  if (exists) throw conflict('email_taken', 'An account with this email already exists. Sign in instead.', { field: 'email' });
  const rc = recoveryCode();
  const [pwHash, rcHash] = await Promise.all([hashPassword(c.env, pw), hashPassword(c.env, normaliseRecovery(rc))]);
  const id = randomId('u');
  try {
    await c.db().query(`insert into users (id, space, email, name, pw_hash, recovery_hash, lang) values ($1, 'main', $2, $3, $4, $5, $6)`, [id, em, name, pwHash, rcHash, lang]);
  } catch (err) {
    if (err instanceof DbError && err.code === '23505') throw conflict('email_taken', 'An account with this email already exists. Sign in instead.', { field: 'email' });
    throw err;
  }
  await createSession(c, id);
  const user = await c.db().one('select * from users where id = $1', [id]);
  return json({ user: userJson(user), recoveryCode: rc }, 201);
}

async function signin(c) {
  const b = await c.body();
  const em = cleanEmail(b.email);
  if (typeof b.password !== 'string' || !b.password || b.password.length > 200) throw badInput('password', 'required');
  await c.limit([['signin:ip:' + await c.ipKey(), 900, 60], ['signin:em:' + await sha256hex(em), 900, 10]]);
  const user = await c.db().one(`select * from users where email = $1 and space = 'main'`, [em]);
  const ok = await checkPassword(c.env, b.password, user ? user.pw_hash : '');
  if (!user || !ok) throw new ApiError(401, 'bad_login', 'That email and password do not match. Check them and try again.');
  await createSession(c, user.id);
  // A person keeps at most 20 signed-in devices; the oldest ones are signed out.
  c.after(c.db().query(`delete from sessions where user_id = $1 and id_hash not in (select id_hash from sessions where user_id = $1 order by created_at desc limit 20)`, [user.id]));
  return json({ user: userJson(user) });
}

async function signoutOthers(c) {
  const user = await c.auth();
  const s = await c.session();
  const rows = await c.db().query('delete from sessions where user_id = $1 and id_hash <> $2 returning 1', [user.id, s.hash]);
  return json({ ok: true, signedOut: rows.length });
}

// Deletes the account and the personal details in it. Gifts already received and food already delivered
// stay in the NGOs' records without the person's name. Open pledges are cancelled so the items count as
// needed again, and future food posts are cancelled.
async function deleteMe(c) {
  const user = await c.auth();
  if (isDemo(user)) throw forbidden('This is not available in the demo.');
  const b = await c.body();
  await c.limit([['pw:' + user.id, 3600, 10]]);
  if (!(await checkPassword(c.env, String(b.password || '').slice(0, 200), user.pw_hash))) throw new ApiError(401, 'bad_password', 'Your password is not right.', { field: 'password' });
  const adminOf = await c.db().query(
    `select o.id, o.name, (select count(*)::int from members x where x.org_id = o.id) as people,
       (select count(*)::int from members x where x.org_id = o.id and x.role = 'admin') as admins
     from members m join orgs o on o.id = m.org_id where m.user_id = $1 and m.role = 'admin'`, [user.id]);
  const blocked = adminOf.filter((o) => num(o.admins) === 1 && num(o.people) > 1);
  if (blocked.length) {
    throw conflict('sole_admin', `Make someone else an admin of ${blocked.map((o) => o.name).join(', ')} first. Every organisation needs one.`, { orgs: blocked.map((o) => ({ id: o.id, name: o.name })), names: blocked.map((o) => o.name).join(', ') });
  }
  const alone = adminOf.filter((o) => num(o.people) === 1).map((o) => o.id);
  await c.db().tx([
    [LOCK_SQL, ['user:' + user.id]],
    [`with p as (update pledges set status = 'cancelled' where donor_id = $1 and status = 'pledged' returning need_id, qty)
      update needs n set pledged = n.pledged - s.q from (select need_id, sum(qty)::int as q from p group by need_id) s where n.id = s.need_id`, [user.id]],
    [`update food_pickups set status = 'claimed', volunteer_id = null, accepted_at = null where volunteer_id = $1 and status = 'on_way'`, [user.id]],
    [`update food_pickups set status = 'cancelled' where status in ('claimed', 'on_way')
       and post_id in (select id from food_posts where donor_id = $1 and status = 'open' and pickup_by > now())`, [user.id]],
    [`update food_posts set status = 'cancelled', remaining = 0 where donor_id = $1 and status = 'open' and pickup_by > now()`, [user.id]],
    [`update food_posts set contact_phone = '', address = '', notes = '', lat = null, lng = null where donor_id = $1`, [user.id]],
    ['delete from orgs where id in (select jsonb_array_elements_text($1::jsonb))', [alone]],
    ['delete from users where id = $1', [user.id]],
  ]);
  for (const orgId of alone) c.after(vaultStub(c, 'v:' + orgId).fetch('https://vault/wipe', { method: 'POST' }));
  c.cookies.push(cookie(c.env, cookieNames(c.env).sid, '', 0));
  return json({ ok: true });
}

async function signout(c) {
  const s = await c.session();
  if (s) await c.db().query('delete from sessions where id_hash = $1', [s.hash]);
  const n = cookieNames(c.env);
  c.cookies.push(cookie(c.env, n.sid, '', 0));
  return json({ ok: true });
}

async function resetPassword(c) {
  const b = await c.body();
  const em = cleanEmail(b.email);
  const code = normaliseRecovery(b.recoveryCode);
  if (code.length !== 16) throw badInput('recoveryCode', 'required');
  const pw = cleanPassword(b.password);
  await c.limit([['reset:ip:' + await c.ipKey(), 3600, 10], ['reset:em:' + await sha256hex(em), 3600, 5]]);
  const user = await c.db().one(`select * from users where email = $1 and space = 'main'`, [em]);
  const ok = await checkPassword(c.env, code, user ? user.recovery_hash : '');
  if (!user || !ok) throw new ApiError(401, 'bad_recovery', 'That email and recovery code do not match.');
  const rc = recoveryCode();
  const [pwHash, rcHash] = await Promise.all([hashPassword(c.env, pw), hashPassword(c.env, normaliseRecovery(rc))]);
  await c.db().tx([
    ['update users set pw_hash = $2, recovery_hash = $3, pw_changed_at = now() where id = $1', [user.id, pwHash, rcHash]],
    ['delete from sessions where user_id = $1', [user.id]],
  ]);
  await createSession(c, user.id);
  return json({ user: userJson(user), recoveryCode: rc });
}

async function changePassword(c) {
  const user = await c.auth();
  if (isDemo(user)) throw forbidden('Passwords cannot be changed in the demo.');
  const b = await c.body();
  const next = cleanPassword(b.password, 'password');
  await c.limit([['pw:' + user.id, 3600, 10]]);
  if (!(await checkPassword(c.env, String(b.current || '').slice(0, 200), user.pw_hash))) throw new ApiError(401, 'bad_password', 'Your current password is not right.', { field: 'current' });
  const pwHash = await hashPassword(c.env, next);
  await c.db().tx([
    ['update users set pw_hash = $2, pw_changed_at = now() where id = $1', [user.id, pwHash]],
    ['delete from sessions where user_id = $1 and id_hash <> $2', [user.id, (await c.session()).hash]],
  ]);
  return json({ ok: true });
}

async function newRecovery(c) {
  const user = await c.auth();
  if (isDemo(user)) throw forbidden('This is not available in the demo.');
  const b = await c.body();
  await c.limit([['pw:' + user.id, 3600, 10]]);
  if (!(await checkPassword(c.env, String(b.current || '').slice(0, 200), user.pw_hash))) throw new ApiError(401, 'bad_password', 'Your current password is not right.', { field: 'current' });
  const rc = recoveryCode();
  await c.db().query('update users set recovery_hash = $2 where id = $1', [user.id, await hashPassword(c.env, normaliseRecovery(rc))]);
  return json({ recoveryCode: rc });
}

async function me(c) {
  const user = await c.user();
  if (!user) return json({ user: null, orgs: [], unread: 0, version: APP_VERSION });
  const [orgs, unread] = await c.db().tx([
    [`select o.id, o.name, o.kind, o.slug, o.status, o.city, o.city_slug, o.accepts_cooked, o.org_type, m.role
      from members m join orgs o on o.id = m.org_id where m.user_id = $1 order by m.joined_at`, [user.id]],
    ['select count(*)::int as n from inbox where user_id = $1 and read_at is null', [user.id]],
  ]);
  return json({
    user: userJson(user), version: APP_VERSION, unread: num(unread[0] && unread[0].n),
    orgs: orgs.map((o) => ({ id: o.id, name: o.name, kind: o.kind, slug: o.slug, status: o.status, city: o.city, citySlug: o.city_slug, acceptsCooked: o.accepts_cooked, orgType: o.org_type, role: o.role })),
  });
}

async function updateMe(c) {
  const user = await c.auth();
  const b = await c.body();
  const name = b.name === undefined ? user.name : text(b.name, 'name', { min: 1, max: 60 });
  const lang = oneOf(b.lang, 'lang', LANGS, user.lang);
  const ph = b.phone === undefined ? user.phone : cleanPhone(b.phone);
  const city = b.city === undefined ? user.city : text(b.city, 'city', { max: 60 });
  const area = b.area === undefined ? user.area : text(b.area, 'area', { max: 60 });
  const donorName = b.donorName === undefined ? user.donor_name : text(b.donorName, 'donorName', { max: 80 });
  const row = await c.db().one(`update users set name = $2, lang = $3, phone = $4, city = $5, city_slug = $6, area = $7, donor_name = $8 where id = $1 returning *`,
    [user.id, name, lang, ph, city, citySlug(city), area, donorName]);
  return json({ user: userJson(row) });
}

// ---------- organisations ----------

async function orgAccess(c, orgId, roles) {
  if (!RE.org.test(orgId)) throw notFound('organisation');
  const user = await c.auth();
  const row = await c.db().one(`select o.*, m.role as my_role from orgs o left join members m on m.org_id = o.id and m.user_id = $2 where o.id = $1`, [orgId, user.id]);
  if (!row || row.space !== user.space) throw notFound('organisation');
  if (!row.my_role || (roles && !roles.includes(row.my_role))) throw forbidden();
  return { org: row, user };
}

function orgFields(b, kind, old = {}) {
  const pick = (k, d) => (b[k] === undefined ? d : b[k]);
  const f = {
    name: text(pick('name', old.name), 'name', { min: 2, max: 80 }),
    orgType: oneOf(pick('orgType', old.org_type), 'orgType', kind === 'ngo' ? NGO_TYPES : TEAM_TYPES),
    city: text(pick('city', old.city), 'city', { min: 2, max: 60 }),
    area: text(pick('area', old.area), 'area', { max: 60 }),
    address: text(pick('address', old.address), 'address', { max: 300, lines: true }),
    phone: cleanPhone(pick('phone', old.phone), 'phone', false),
    about: text(pick('about', old.about), 'about', { max: 600, lines: true }),
    acceptsItems: kind === 'ngo' ? bool(pick('acceptsItems', old.accepts_items), true) : false,
    acceptsCooked: kind === 'ngo' ? bool(pick('acceptsCooked', old.accepts_cooked), false) : false,
    acceptsRation: kind === 'ngo' ? bool(pick('acceptsRation', old.accepts_ration), false) : false,
    capPlates: kind === 'ngo' ? int(pick('capPlates', old.cap_plates ?? 0), 'capPlates', 0, 5000) : 0,
    capKg: kind === 'ngo' ? int(pick('capKg', old.cap_kg ?? 0), 'capKg', 0, 2000) : 0,
    darpanId: kind === 'ngo' ? text(pick('darpanId', old.darpan_id), 'darpanId', { max: 30 }).toUpperCase() : '',
    reg12a: kind === 'ngo' ? text(pick('reg12a', old.reg_12a), 'reg12a', { max: 40 }) : '',
    reg80g: kind === 'ngo' ? text(pick('reg80g', old.reg_80g), 'reg80g', { max: 40 }) : '',
    lat: coord(pick('lat', old.lat), 'lat', 90),
    lng: coord(pick('lng', old.lng), 'lng', 180),
  };
  if (f.darpanId && !/^[A-Z0-9/ -]{4,30}$/.test(f.darpanId)) throw badInput('darpanId', 'type');
  if ((f.lat === null) !== (f.lng === null)) { f.lat = null; f.lng = null; }
  if (kind === 'ngo' && f.acceptsCooked && f.capPlates === 0 && f.capKg === 0) throw new ApiError(400, 'invalid', 'Say how much cooked food you can take at one time.', { field: 'capPlates', reason: 'capacity' });
  return f;
}

async function createOrg(c) {
  const user = await c.auth();
  const b = await c.body();
  const kind = oneOf(b.kind, 'kind', ['ngo', 'team']);
  const f = orgFields(b, kind);
  // The same organisation sent twice in ten minutes (a double tap, or "try again" after a dropped
  // connection) is the one already made.
  const same = `select o.*, 'admin' as my_role from orgs o where o.created_by = $1 and o.kind = $2 and lower(o.name) = lower($3)
    and o.created_at > now() - interval '10 minutes' order by o.created_at desc limit 1`;
  const earlier = await c.db().one(same, [user.id, kind, f.name]);
  if (earlier) return json({ org: orgFull(earlier), duplicate: true });
  const limits = [[bucket(user, 'org'), 86400, 5]];
  limits.push(['org:ip:' + await c.ipKey(), 86400, 30]); // demo visitors too, so new demos do not reset it
  await c.limit(limits);
  const id = randomId('o');
  const base = slugify(f.name) || (kind === 'ngo' ? 'ngo' : 'team');
  const status = kind === 'ngo' ? 'pending' : 'active';
  const insert = () => c.db().tx([
    [LOCK_SQL, ['org:' + user.id]],
    [`insert into orgs (id, space, kind, slug, name, org_type, city, city_slug, area, address, phone, about, accepts_items, accepts_cooked, accepts_ration,
      cap_plates, cap_kg, darpan_id, reg_12a, reg_80g, lat, lng, status, created_by)
      select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24
      where not exists (select 1 from orgs o where o.created_by = $24 and o.kind = $3 and lower(o.name) = lower($5) and o.created_at > now() - interval '10 minutes')
      returning id`,
    [id, user.space, kind, (isDemo(user) ? 'demo-' : '') + base + '-' + randomId('', 4), f.name, f.orgType, f.city, citySlug(f.city), f.area, f.address, f.phone, f.about,
      f.acceptsItems, f.acceptsCooked, f.acceptsRation, f.capPlates, f.capKg, f.darpanId, f.reg12a, f.reg80g, f.lat, f.lng, status, user.id]],
    [`insert into members (org_id, user_id, role) select $1, $2, 'admin' where exists (select 1 from orgs where id = $1)`, [id, user.id]],
  ]);
  let made;
  try {
    [, made] = await insert();
  } catch (err) {
    if (!(err instanceof DbError && err.code === '23505')) throw err;
    [, made] = await insert(); // two web addresses alike: try a fresh one once
  }
  if (!made.length) {
    const first = await c.db().one(same, [user.id, kind, f.name]);
    if (first) return json({ org: orgFull(first), duplicate: true });
    throw new ApiError(503, 'busy', 'We could not save this just now. Please try again.');
  }
  if (kind === 'ngo') {
    c.after((async () => {
      const admins = await c.db().query(`select id from users where space = $1 and (is_admin or demo_role = 'reviewer')`, [user.space]);
      notifyUsers(c, user.id, admins.map((a) => a.id), 'org_review', { org: f.name, city: f.city }, '#/admin');
    })());
  }
  const row = await c.db().one(`select o.*, 'admin' as my_role from orgs o where id = $1`, [id]);
  return json({ org: orgFull(row) }, 201);
}

async function getOrg(c, [orgId]) {
  const { org } = await orgAccess(c, orgId);
  const [counts] = await c.db().tx([
    [`select
      (select count(*)::int from needs where org_id = $1 and status = 'open') as open_needs,
      (select count(*)::int from pledges where org_id = $1 and status = 'pledged') as to_receive,
      (select count(*)::int from food_pickups where org_id = $1 and status = 'claimed') as waiting_volunteer,
      (select count(*)::int from food_pickups where org_id = $1 and status in ('on_way', 'picked_up')) as moving,
      (select count(*)::int from members where org_id = $1) as members`, [orgId]],
  ]);
  return json({ org: orgFull(org), counts: counts[0] || {} });
}

async function updateOrg(c, [orgId]) {
  const { org } = await orgAccess(c, orgId, ['admin']);
  const b = await c.body();
  const f = orgFields(b, org.kind, org);
  // A new name or new registration numbers on a verified NGO go back to the review queue.
  let status = org.status;
  let reReview = false;
  // A new city also goes back: food posts are offered to NGOs by city.
  if (org.kind === 'ngo' && org.status === 'verified' && (f.name !== org.name || f.darpanId !== org.darpan_id || f.reg12a !== org.reg_12a
    || f.reg80g !== org.reg_80g || citySlug(f.city) !== org.city_slug)) {
    status = 'pending';
    reReview = true;
  }
  if (org.status === 'rejected' && org.kind === 'ngo') status = 'pending'; // fixing a rejected profile asks again
  const row = await c.db().one(
    `update orgs set name=$2, org_type=$3, city=$4, city_slug=$5, area=$6, address=$7, phone=$8, about=$9, accepts_items=$10, accepts_cooked=$11,
      accepts_ration=$12, cap_plates=$13, cap_kg=$14, darpan_id=$15, reg_12a=$16, reg_80g=$17, lat=$18, lng=$19, status=$20
     where id = $1 returning *, 'admin' as my_role`,
    [orgId, f.name, f.orgType, f.city, citySlug(f.city), f.area, f.address, f.phone, f.about, f.acceptsItems, f.acceptsCooked, f.acceptsRation,
      f.capPlates, f.capKg, f.darpanId, f.reg12a, f.reg80g, f.lat, f.lng, status]);
  c.publish(['o:' + orgId, 'p:' + orgId], { t: 'org', id: orgId });
  return json({ org: orgFull(row), reReview });
}

async function listMembers(c, [orgId]) {
  await orgAccess(c, orgId, ['admin', 'staff']);
  const [members, activity] = await c.db().tx([
    [`select m.user_id, u.name, u.phone, m.role, m.vehicle, m.area, m.availability, m.joined_at,
      (select count(*)::int from food_pickups p where p.volunteer_id = m.user_id and p.org_id = m.org_id and p.status = 'delivered') as delivered,
      (select count(*)::int from food_pickups p where p.volunteer_id = m.user_id and p.org_id = m.org_id and p.status in ('on_way', 'picked_up')) as active,
      (select max(coalesce(p.delivered_at, p.picked_at, p.accepted_at)) from food_pickups p where p.volunteer_id = m.user_id and p.org_id = m.org_id) as last_at
      from members m join users u on u.id = m.user_id where m.org_id = $1
      order by case m.role when 'admin' then 0 when 'staff' then 1 when 'member' then 2 else 3 end, m.joined_at limit 300`, [orgId]],
    [`select p.id, p.status, p.qty, f.unit, f.dishes, f.donor_name, u.name as volunteer, p.accepted_at, p.picked_at, p.delivered_at, p.people_served, p.created_at
      from food_pickups p join food_posts f on f.id = p.post_id left join users u on u.id = p.volunteer_id
      where p.org_id = $1 order by p.created_at desc limit 30`, [orgId]],
  ]);
  return json({
    members: members.map((m) => ({
      userId: m.user_id, name: m.name, phone: m.phone, role: m.role, vehicle: m.vehicle, area: m.area, availability: m.availability,
      joinedAt: iso(m.joined_at), delivered: num(m.delivered), active: num(m.active), lastAt: iso(m.last_at),
    })),
    activity: activity.map((a) => ({
      id: a.id, status: a.status, qty: num(a.qty), unit: a.unit, dishes: a.dishes, donorName: a.donor_name, volunteer: a.volunteer || '',
      acceptedAt: iso(a.accepted_at), pickedAt: iso(a.picked_at), deliveredAt: iso(a.delivered_at), peopleServed: a.people_served === null ? null : num(a.people_served), createdAt: iso(a.created_at),
    })),
  });
}

async function updateMember(c, [orgId, userId]) {
  const { org, user } = await orgAccess(c, orgId, ['admin']);
  if (!RE.user.test(userId)) throw notFound('member');
  const b = await c.body();
  const role = oneOf(b.role, 'role', org.kind === 'ngo' ? NGO_ROLES : TEAM_ROLES);
  if (userId === user.id && role !== 'admin') {
    const admins = await c.db().one(`select count(*)::int as n from members where org_id = $1 and role = 'admin'`, [orgId]);
    if (num(admins.n) <= 1) throw conflict('last_admin', 'Add another admin before you change your own role.');
  }
  // The last admin can never be turned into someone else, even when two admins change each other at once.
  const row = await c.db().one(
    `update members set role = $3 where org_id = $1 and user_id = $2
       and ($3 = 'admin' or role <> 'admin' or (select count(*) from members x where x.org_id = $1 and x.role = 'admin') > 1)
     returning user_id`, [orgId, userId, role]);
  if (!row) {
    const still = await c.db().one('select role from members where org_id = $1 and user_id = $2', [orgId, userId]);
    if (still) throw conflict('last_admin', 'Add another admin before you change this role.');
    throw notFound('member');
  }
  return json({ ok: true });
}

async function removeMember(c, [orgId, userId]) {
  const { user } = await orgAccess(c, orgId, ['admin']);
  if (!RE.user.test(userId)) throw notFound('member');
  return leaveOrRemove(c, orgId, userId, user.id);
}

async function leaveOrg(c, [orgId]) {
  const { user } = await orgAccess(c, orgId);
  return leaveOrRemove(c, orgId, user.id, user.id);
}

async function leaveOrRemove(c, orgId, userId, actorId) {
  const rows = await c.db().query(
    `delete from members m where m.org_id = $1 and m.user_id = $2
      and (m.role <> 'admin' or (select count(*) from members x where x.org_id = $1 and x.role = 'admin') > 1)
     returning m.user_id`, [orgId, userId]);
  if (!rows.length) {
    const still = await c.db().one('select role from members where org_id = $1 and user_id = $2', [orgId, userId]);
    if (still) throw conflict('last_admin', 'Add another admin before you leave. Every organisation needs one.');
    throw notFound('member');
  }
  // Pickups this person accepted but has not collected go back to the list for others.
  const released = await c.db().query(`update food_pickups set status = 'claimed', volunteer_id = null, accepted_at = null where org_id = $1 and volunteer_id = $2 and status = 'on_way' returning id`, [orgId, userId]);
  if (released.length) notifyOrg(c, actorId, orgId, ['admin', 'staff', 'volunteer'], 'food_released', { n: released.length }, '#/food');
  c.publish(['o:' + orgId], { t: 'org', id: orgId });
  return json({ ok: true });
}

async function updateMyMembership(c, [orgId]) {
  const { user } = await orgAccess(c, orgId);
  const b = await c.body();
  const vehicle = oneOf(b.vehicle, 'vehicle', VEHICLES, 'none');
  const area = text(b.area, 'area', { max: 60 });
  const availability = text(b.availability, 'availability', { max: 120 });
  await c.db().query('update members set vehicle = $3, area = $4, availability = $5 where org_id = $1 and user_id = $2', [orgId, user.id, vehicle, area, availability]);
  return json({ ok: true });
}

async function getMyMembership(c, [orgId]) {
  const { user } = await orgAccess(c, orgId);
  const row = await c.db().one('select role, vehicle, area, availability from members where org_id = $1 and user_id = $2', [orgId, user.id]);
  return json({ membership: row });
}

// ---------- invites ----------

async function createInvite(c, [orgId]) {
  const { org, user } = await orgAccess(c, orgId, ['admin']);
  const b = await c.body();
  const role = oneOf(b.role, 'role', org.kind === 'ngo' ? NGO_ROLES : TEAM_ROLES);
  await c.limit([[bucket(user, 'invite:' + orgId), 86400, 20]]);
  const token = randomToken(24);
  const id = randomId('i', 12);
  await c.db().query(`insert into invites (id, org_id, role, token_hash, created_by, expires_at) values ($1, $2, $3, $4, $5, now() + interval '14 days')`,
    [id, orgId, role, await sha256hex(token), user.id]);
  return json({ invite: { id, role, url: `${c.env.APP_ORIGIN}/app#/join/${token}`, uses: 0, maxUses: 50 } }, 201);
}

async function listInvites(c, [orgId]) {
  await orgAccess(c, orgId, ['admin']);
  const rows = await c.db().query(`select id, role, uses, max_uses, expires_at, created_at from invites where org_id = $1 and not revoked and expires_at > now() order by created_at desc limit 20`, [orgId]);
  return json({ invites: rows.map((r) => ({ id: r.id, role: r.role, uses: num(r.uses), maxUses: num(r.max_uses), expiresAt: iso(r.expires_at), createdAt: iso(r.created_at) })) });
}

async function revokeInvite(c, [orgId, inviteId]) {
  await orgAccess(c, orgId, ['admin']);
  if (!/^i[a-z2-9]{12}$/.test(inviteId)) throw notFound('invite link');
  await c.db().query('update invites set revoked = true where id = $1 and org_id = $2', [inviteId, orgId]);
  return json({ ok: true });
}

async function inviteRow(c, token) {
  if (!TOKEN_RE.test(token)) throw notFound('invite link');
  const row = await c.db().one(
    `select i.*, o.name as org_name, o.kind as org_kind, o.city as org_city, o.status as org_status, o.space as org_space
     from invites i join orgs o on o.id = i.org_id where i.token_hash = $1`, [await sha256hex(token)]);
  if (!row) throw notFound('invite link');
  return row;
}

async function previewInvite(c, [token]) {
  const row = await inviteRow(c, token);
  const valid = !row.revoked && ms(row.expires_at) > Date.now() && num(row.uses) < num(row.max_uses);
  const user = await c.user();
  let member = false;
  if (user) member = Boolean(await c.db().one('select 1 from members where org_id = $1 and user_id = $2', [row.org_id, user.id]));
  return json({ invite: { orgId: row.org_id, orgName: row.org_name, orgKind: row.org_kind, city: row.org_city, role: row.role, valid, member, isDemo: row.org_space !== 'main' } });
}

async function acceptInvite(c, [token]) {
  const user = await c.auth();
  const row = await inviteRow(c, token);
  if (row.org_space !== user.space) throw forbidden('This invite link belongs to a different space. Sign in with your own account to use it.');
  const b = await c.body();
  const vehicle = oneOf(b.vehicle, 'vehicle', VEHICLES, 'none');
  const area = text(b.area, 'area', { max: 60 });
  const availability = text(b.availability, 'availability', { max: 120 });
  const already = await c.db().one('select role from members where org_id = $1 and user_id = $2', [row.org_id, user.id]);
  if (already) return json({ orgId: row.org_id, role: already.role, already: true });
  const rows = await c.db().query(
    `with i as (update invites set uses = uses + 1 where token_hash = $1 and not revoked and expires_at > now() and uses < max_uses returning org_id, role)
     insert into members (org_id, user_id, role, vehicle, area, availability) select org_id, $2, role, $3, $4, $5 from i
     on conflict (org_id, user_id) do nothing returning org_id, role`, [await sha256hex(token), user.id, vehicle, area, availability]);
  if (!rows.length) throw conflict('invite_used', 'This invite link has expired or been used up. Ask for a new one.');
  notifyOrg(c, user.id, row.org_id, ['admin'], 'member_joined', { name: user.name, role: rows[0].role, org: row.org_name }, `#/org/${row.org_id}/people`);
  c.publish(['o:' + row.org_id], { t: 'org', id: row.org_id });
  return json({ orgId: row.org_id, role: rows[0].role }, 201);
}

// ---------- needs ----------

function needFields(b, old = {}) {
  const pick = (k, d) => (b[k] === undefined ? d : b[k]);
  const f = {
    title: text(pick('title', old.title), 'title', { min: 2, max: 80 }),
    category: oneOf(pick('category', old.category), 'category', CATEGORIES),
    quantity: int(pick('quantity', old.quantity), 'quantity', 1, 100000),
    unit: text(pick('unit', old.unit), 'unit', { max: 20 }),
    spec: text(pick('spec', old.spec), 'spec', { max: 200, lines: true }),
    forWhom: text(pick('forWhom', old.for_whom), 'forWhom', { max: 120 }),
    neededBy: ymd(pick('neededBy', old.needed_by ? String(old.needed_by).slice(0, 10) : null), 'neededBy'),
    dropoff: text(pick('dropoff', old.dropoff), 'dropoff', { min: 5, max: 300, lines: true }),
    timings: text(pick('timings', old.timings), 'timings', { max: 120 }),
    shopUrl: httpsUrl(pick('shopUrl', old.shop_url), 'shopUrl'),
  };
  if (f.neededBy) {
    const days = (new Date(f.neededBy + 'T00:00:00Z').getTime() - Date.now()) / 86400000;
    if (days < -1 || days > 366) throw new ApiError(400, 'invalid', 'Pick a date within the next year.', { field: 'neededBy', reason: 'date' });
  }
  return f;
}

async function createNeed(c, [orgId]) {
  const { org, user } = await orgAccess(c, orgId, ['admin', 'staff']);
  if (org.kind !== 'ngo') throw forbidden('Only NGOs can post needs.');
  if (org.status === 'suspended' || org.status === 'rejected') throw forbidden('Your organisation cannot post needs right now. See the note on your profile.');
  const b = await c.body();
  const f = needFields(b);
  const same = `select * from needs where org_id = $1 and created_by = $2 and title = $3 and quantity = $4 and status = 'open'
    and created_at > now() - make_interval(secs => ${SAME_WRITE_SECONDS}) order by created_at desc limit 1`;
  const earlier = await c.db().one(same, [orgId, user.id, f.title, f.quantity]);
  if (earlier) return json({ need: needJson(earlier), duplicate: true });
  await c.limit([[bucket(user, 'need:' + orgId), 86400, 60]]);
  const id = randomId('n');
  const [, rows] = await c.db().tx([
    [LOCK_SQL, ['need:' + orgId]],
    [`insert into needs (id, space, org_id, title, category, quantity, unit, spec, for_whom, needed_by, dropoff, timings, shop_url, created_by)
      select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
      where not exists (select 1 from needs d where d.org_id = $3 and d.created_by = $14 and d.title = $4 and d.quantity = $6 and d.status = 'open'
        and d.created_at > now() - make_interval(secs => ${SAME_WRITE_SECONDS}))
      returning *`,
    [id, org.space, orgId, f.title, f.category, f.quantity, f.unit, f.spec, f.forWhom, f.neededBy, f.dropoff, f.timings, f.shopUrl, user.id]],
  ]);
  if (!rows.length) {
    const first = await c.db().one(same, [orgId, user.id, f.title, f.quantity]);
    if (first) return json({ need: needJson(first), duplicate: true });
    throw new ApiError(503, 'busy', 'We could not save this just now. Please try again.');
  }
  c.publish(['o:' + orgId, 'p:' + orgId], { t: 'need', id });
  return json({ need: needJson(rows[0]) }, 201);
}

async function needAccess(c, needId, roles) {
  if (!RE.need.test(needId)) throw notFound('need');
  const user = await c.auth();
  const row = await c.db().one(`select n.*, m.role as my_role from needs n left join members m on m.org_id = n.org_id and m.user_id = $2 where n.id = $1`, [needId, user.id]);
  if (!row || row.space !== user.space) throw notFound('need');
  if (!row.my_role || !roles.includes(row.my_role)) throw forbidden();
  return { need: row, user };
}

async function updateNeed(c, [needId]) {
  const { need } = await needAccess(c, needId, ['admin', 'staff']);
  const b = await c.body();
  const f = needFields(b, need);
  const row = await c.db().one(
    `update needs set title=$2, category=$3, quantity=$4, unit=$5, spec=$6, for_whom=$7, needed_by=$8, dropoff=$9, timings=$10, shop_url=$11,
      status = case when status = 'fulfilled' and received < $4 then 'open' when status = 'open' and received >= $4 then 'fulfilled' else status end
     where id = $1 and $4 >= pledged returning *`,
    [needId, f.title, f.category, f.quantity, f.unit, f.spec, f.forWhom, f.neededBy, f.dropoff, f.timings, f.shopUrl]);
  if (!row) throw conflict('below_pledged', `Donors have already promised ${num(need.pledged)}. The quantity cannot be lower than that.`, { field: 'quantity', pledged: num(need.pledged) });
  c.publish(['o:' + need.org_id, 'p:' + need.org_id], { t: 'need', id: needId });
  return json({ need: needJson(row) });
}

async function closeNeed(c, [needId]) {
  const { need, user } = await needAccess(c, needId, ['admin', 'staff']);
  const row = await c.db().one(`update needs set status = 'closed', closed_at = now() where id = $1 and status = 'open' returning *`, [needId]);
  if (!row) return json({ need: needJson(await c.db().one('select * from needs where id = $1', [needId])), already: true }); // closed or completed already
  const donors = await c.db().query(`select distinct donor_id from pledges where need_id = $1 and status = 'pledged'`, [needId]);
  notifyUsers(c, user.id, donors.map((d) => d.donor_id), 'need_closed', { item: need.title }, `#/need/${needId}`);
  c.publish(['o:' + need.org_id, 'p:' + need.org_id], { t: 'need', id: needId });
  return json({ need: needJson(row) });
}

async function reopenNeed(c, [needId]) {
  const { need } = await needAccess(c, needId, ['admin', 'staff']);
  const row = await c.db().one(`update needs set status = 'open', closed_at = null where id = $1 and status = 'closed' and received < quantity returning *`, [needId]);
  if (!row) {
    const now = await c.db().one('select * from needs where id = $1', [needId]);
    if (now.status === 'open') return json({ need: needJson(now), already: true });
    throw conflict('cannot_reopen', 'This need cannot be opened again. Post a new one instead.');
  }
  c.publish(['o:' + need.org_id, 'p:' + need.org_id], { t: 'need', id: needId });
  return json({ need: needJson(row) });
}

const NEED_SELECT = `select n.*, o.name as org_name, o.slug as org_slug, o.status as org_status, o.city as org_city, o.area as org_area
  from needs n join orgs o on o.id = n.org_id`;

function cursorParts(raw) {
  if (!raw) return null;
  const m = String(raw).match(/^(\d{10,16})\.([a-z][a-z2-9]{15})$/);
  if (!m) return null;
  return { at: new Date(Number(m[1])).toISOString(), id: m[2] };
}
const nextCursor = (rows, key = 'created_at') => (rows.length > PAGE ? `${ms(rows[PAGE - 1][key])}.${rows[PAGE - 1].id}` : null);

async function browseNeeds(c) {
  const space = await c.space();
  const q = c.url.searchParams;
  const city = citySlug(q.get('city') || '');
  const category = CATEGORIES.includes(q.get('category')) ? q.get('category') : '';
  const search = (q.get('q') || '').trim().slice(0, 60);
  const area = (q.get('area') || '').trim().slice(0, 60);
  const withPending = q.get('all') === '1';
  const cur = cursorParts(q.get('cursor'));
  const rows = await c.db().query(
    `${NEED_SELECT}
     where n.space = $1 and n.status = 'open' and n.pledged < n.quantity
       and o.status in ('verified', $2)
       and ($3 = '' or o.city_slug = $3) and ($4 = '' or n.category = $4)
       and ($5 = '' or n.title ilike '%' || $5 || '%' or n.spec ilike '%' || $5 || '%' or o.name ilike '%' || $5 || '%')
       and ($6::timestamptz is null or (n.created_at, n.id) < ($6::timestamptz, $7))
       and ($8 = '' or o.area ilike '%' || $8 || '%')
     order by n.created_at desc, n.id desc limit ${PAGE + 1}`,
    [space, withPending ? 'pending' : 'verified', city, category, likeEscape(search), cur ? cur.at : null, cur ? cur.id : '', likeEscape(area)]);
  return json({ needs: rows.slice(0, PAGE).map(needJson), cursor: nextCursor(rows) });
}

async function cities(c) {
  const space = await c.space();
  const rows = await c.db().query(
    `select o.city_slug as slug, min(o.city) as city, count(distinct n.id)::int as needs
     from orgs o left join needs n on n.org_id = o.id and n.status = 'open' and n.pledged < n.quantity
     where o.space = $1 and o.kind = 'ngo' and o.status = 'verified'
     group by o.city_slug order by count(distinct n.id) desc, min(o.city) limit 60`, [space]);
  return json({ cities: rows.map((r) => ({ slug: r.slug, name: r.city, needs: num(r.needs) })) });
}

// Who may see a private photo: the person who took it; the NGO's admin and staff; the donor of that
// pledge or of any pledge to that need; for food photos, the food donor, the volunteer and anyone in the
// NGO. Worked out for a whole list in one query.
async function visiblePhotos(c, user, rows) {
  const ask = rows.filter((p) => !p.is_public && user && p.space === user.space && p.uploaded_by !== user.id);
  let allowed = new Set();
  if (ask.length) {
    const ok = await c.db().query(
      `select x.id from jsonb_to_recordset($2::jsonb) as x(id text, org_id text, ref_type text, ref_id text)
       where exists (select 1 from members m where m.org_id = x.org_id and m.user_id = $1 and (m.role in ('admin', 'staff') or x.ref_type in ('pickup', 'delivery')))
         or (x.ref_type = 'pledge' and exists (select 1 from pledges p where p.id = x.ref_id and p.donor_id = $1))
         or (x.ref_type = 'need' and exists (select 1 from pledges p where p.need_id = x.ref_id and p.donor_id = $1 and p.status <> 'cancelled'))
         or (x.ref_type in ('pickup', 'delivery') and exists (select 1 from food_pickups k join food_posts f on f.id = k.post_id
               where k.id = x.ref_id and (f.donor_id = $1 or k.volunteer_id = $1)))`,
      [user.id, ask.map((p) => ({ id: p.id, org_id: p.org_id, ref_type: p.ref_type, ref_id: p.ref_id }))]);
    allowed = new Set(ok.map((r) => r.id));
  }
  return rows.filter((p) => p.is_public || (user && p.space === user.space && (p.uploaded_by === user.id || allowed.has(p.id)))).map(photoJson);
}

async function canSeePhoto(c, user, p) {
  return (await visiblePhotos(c, user, [p])).length > 0;
}

async function getNeed(c, [needId]) {
  if (!RE.need.test(needId)) throw notFound('need');
  const user = await c.user();
  const space = user ? user.space : 'main';
  const row = await c.db().one(`${NEED_SELECT} where n.id = $1`, [needId]);
  if (!row || row.space !== space) throw notFound('need');
  let role = null;
  if (user) {
    const m = await c.db().one('select role from members where org_id = $1 and user_id = $2', [row.org_id, user.id]);
    role = m ? m.role : null;
  }
  if ((row.org_status === 'suspended' || row.org_status === 'rejected') && !role) throw notFound('need');
  const staff = role === 'admin' || role === 'staff';
  const [pledges, photos, teams] = await c.db().tx([
    [`select p.*, u.name as donor_name, u.phone as donor_phone, t.name as team_name from pledges p
      left join users u on u.id = p.donor_id left join orgs t on t.id = p.team_id
      where p.need_id = $1 and ($2 or p.donor_id = $3) order by p.created_at desc limit 200`, [needId, staff, user ? user.id : '']],
    [`select * from photos where (ref_type = 'need' and ref_id = $1) or (ref_type = 'pledge' and ref_id in (select id from pledges where need_id = $1)) order by created_at desc limit 40`, [needId]],
    [`select o.id, o.name from members m join orgs o on o.id = m.org_id where m.user_id = $1 and o.kind = 'team'`, [user ? user.id : '']],
  ]);
  return json({
    need: needJson(row, { member: Boolean(role) }), role,
    pledges: pledges.map((p) => {
      const j = pledgeJson(p, { staff });
      if (!staff) delete j.donor;
      return j;
    }),
    photos: await visiblePhotos(c, user, photos),
    teams: teams.map((t) => ({ id: t.id, name: t.name })),
  });
}

async function orgNeeds(c, [orgId]) {
  await orgAccess(c, orgId);
  const q = c.url.searchParams;
  const done = q.get('status') === 'done';
  const cur = cursorParts(q.get('cursor'));
  const rows = await c.db().query(
    `select * from needs where org_id = $1 and (case when $2 then status <> 'open' else status = 'open' end)
      and ($3::timestamptz is null or (created_at, id) < ($3::timestamptz, $4))
     order by created_at desc, id desc limit ${PAGE + 1}`, [orgId, done, cur ? cur.at : null, cur ? cur.id : '']);
  return json({ needs: rows.slice(0, PAGE).map(needJson), cursor: nextCursor(rows) });
}

// ---------- pledges ----------

const PLEDGE_SELECT = `select p.*, n.title as need_title, n.unit as need_unit, n.spec as need_spec, n.status as need_status, n.dropoff as need_dropoff,
  n.timings as need_timings, n.shop_url as need_shop_url, o.name as org_name, o.slug as org_slug, o.phone as org_phone, o.city as org_city,
  o.area as org_area, o.address as org_address, o.status as org_status, u.name as donor_name, u.phone as donor_phone, t.name as team_name
  from pledges p join needs n on n.id = p.need_id join orgs o on o.id = p.org_id left join users u on u.id = p.donor_id left join orgs t on t.id = p.team_id`;

async function createPledge(c, [needId]) {
  if (!RE.need.test(needId)) throw notFound('need');
  const user = await c.auth();
  const b = await c.body();
  const qty = int(b.qty, 'qty', 1, 100000);
  const method = oneOf(b.method, 'method', METHODS, 'dropoff');
  const note = text(b.note, 'note', { max: 200 });
  let teamId = null;
  if (b.teamId) {
    if (!RE.org.test(String(b.teamId))) throw badInput('teamId', 'choice');
    const t = await c.db().one(`select o.id from members m join orgs o on o.id = m.org_id where m.user_id = $1 and o.id = $2 and o.kind = 'team'`, [user.id, b.teamId]);
    if (!t) throw badInput('teamId', 'choice');
    teamId = t.id;
  }
  // The same pledge sent again within a minute (a double tap, or "try again" after a dropped connection)
  // is the one already made, not a second promise.
  const same = `${PLEDGE_SELECT} where p.donor_id = $1 and p.need_id = $2 and p.qty = $3 and p.method = $4 and p.team_id is not distinct from $5
    and p.status = 'pledged' and p.created_at > now() - make_interval(secs => ${SAME_WRITE_SECONDS}) order by p.created_at desc limit 1`;
  const sameArgs = [user.id, needId, qty, method, teamId];
  const earlier = await c.db().one(same, sameArgs);
  if (earlier) return json({ pledge: pledgeJson(earlier), duplicate: true });
  const limits = [[bucket(user, 'pledge'), 86400, 30]];
  limits.push(['pledge:ip:' + await c.ipKey(), 86400, 200]); // demo visitors too, so new demos do not reset it
  await c.limit(limits);
  const open = await c.db().one(`select count(*)::int as n from pledges where donor_id = $1 and status = 'pledged'`, [user.id]);
  if (num(open.n) >= OPEN_PLEDGES_PER_DONOR) {
    throw conflict('too_many_open', `You have ${OPEN_PLEDGES_PER_DONOR} pledges still to deliver. Deliver or cancel some before you promise more.`, { max: OPEN_PLEDGES_PER_DONOR });
  }
  const id = randomId('p');
  const insert = (code) => c.db().tx([
    [LOCK_SQL, [`pledge:${user.id}:${needId}`]],
    [`with n as (
       update needs set pledged = pledged + $2
       where id = $1 and space = $3 and status = 'open' and pledged + $2 <= quantity
         and exists (select 1 from orgs o where o.id = needs.org_id and o.status in ('verified', 'pending'))
         and not exists (select 1 from pledges d where d.donor_id = $5 and d.need_id = $1 and d.qty = $2 and d.method = $7 and d.team_id is not distinct from $6
           and d.status = 'pledged' and d.created_at > now() - make_interval(secs => ${SAME_WRITE_SECONDS}))
       returning id, org_id)
     insert into pledges (id, space, need_id, org_id, donor_id, team_id, qty, method, note, code)
     select $4, $3, n.id, n.org_id, $5, $6, $2, $7, $8, $9 from n returning id, org_id`,
    [needId, qty, user.space, id, user.id, teamId, method, note, code]],
  ]);
  let rows;
  try {
    [, rows] = await insert(pledgeCode());
  } catch (err) {
    if (!(err instanceof DbError && err.code === '23505')) throw err;
    [, rows] = await insert(pledgeCode()); // two codes alike in one space: try a fresh one once
  }
  if (!rows.length) {
    const first = await c.db().one(same, sameArgs);
    if (first) return json({ pledge: pledgeJson(first), duplicate: true });
    const n = await c.db().one(`select n.status, n.quantity, n.pledged, n.space, o.status as org_status from needs n join orgs o on o.id = n.org_id where n.id = $1`, [needId]);
    if (!n || n.space !== user.space) throw notFound('need');
    if (n.status !== 'open' || !['verified', 'pending'].includes(n.org_status)) throw conflict('not_open', 'This need is no longer taking pledges.');
    const left = num(n.quantity) - num(n.pledged);
    if (left <= 0) throw conflict('fully_pledged', 'Others have already promised everything this need asked for. Thank you for trying.', { remaining: 0 });
    throw conflict('too_many', `Only ${left} more ${left === 1 ? 'is' : 'are'} needed now. Change the number and try again.`, { remaining: left, field: 'qty' });
  }
  const row = await c.db().one(`${PLEDGE_SELECT} where p.id = $1`, [id]);
  notifyOrg(c, user.id, row.org_id, ['admin', 'staff'], 'pledge_new', { donor: user.name, qty, unit: row.need_unit, item: row.need_title, code: row.code }, `#/pledge/${id}`);
  c.publish(['o:' + row.org_id, 'p:' + row.org_id], { t: 'need', id: needId });
  return json({ pledge: pledgeJson(row) }, 201);
}

async function pledgeAccess(c, pledgeId) {
  if (!RE.pledge.test(pledgeId)) throw notFound('pledge');
  const user = await c.auth();
  const row = await c.db().one(`${PLEDGE_SELECT} where p.id = $1`, [pledgeId]);
  if (!row || row.space !== user.space) throw notFound('pledge');
  const m = await c.db().one('select role from members where org_id = $1 and user_id = $2', [row.org_id, user.id]);
  const staff = Boolean(m && (m.role === 'admin' || m.role === 'staff'));
  if (!staff && row.donor_id !== user.id) throw notFound('pledge');
  return { pledge: row, user, staff };
}

// After a write found nothing to change: the pledge as it is now, to tell "already done" from "too late".
const pledgeNow = (c, pledgeId) => c.db().one('select p.status, n.status as need_status from pledges p join needs n on n.id = p.need_id where p.id = $1', [pledgeId]);

async function getPledge(c, [pledgeId]) {
  const { pledge, user, staff } = await pledgeAccess(c, pledgeId);
  const photos = await c.db().query(`select * from photos where (ref_type = 'pledge' and ref_id = $1) or (ref_type = 'need' and ref_id = $2) order by created_at desc limit 20`, [pledgeId, pledge.need_id]);
  const j = pledgeJson(pledge, { staff });
  if (!staff) j.donor = { name: pledge.donor_name, phone: '' };
  return json({ pledge: j, isDonor: pledge.donor_id === user.id, isStaff: staff, photos: await visiblePhotos(c, user, photos) });
}

async function myPledges(c) {
  const user = await c.auth();
  const cur = cursorParts(c.url.searchParams.get('cursor'));
  const rows = await c.db().query(`${PLEDGE_SELECT} where p.donor_id = $1 and ($2::timestamptz is null or (p.created_at, p.id) < ($2::timestamptz, $3))
    order by p.created_at desc, p.id desc limit ${PAGE + 1}`, [user.id, cur ? cur.at : null, cur ? cur.id : '']);
  return json({ pledges: rows.slice(0, PAGE).map((r) => pledgeJson(r)), cursor: nextCursor(rows) });
}

async function orgPledges(c, [orgId]) {
  await orgAccess(c, orgId, ['admin', 'staff']);
  const q = c.url.searchParams;
  const status = ['pledged', 'received', 'all'].includes(q.get('status')) ? q.get('status') : 'pledged';
  const search = (q.get('q') || '').trim().slice(0, 40);
  const codeLike = search.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cur = cursorParts(q.get('cursor'));
  const rows = await c.db().query(
    `${PLEDGE_SELECT} where p.org_id = $1 and ($2 = 'all' or p.status = $2)
      and ($3 = '' or replace(p.code, '-', '') = $4 or u.name ilike '%' || $3 || '%' or n.title ilike '%' || $3 || '%')
      and ($5::timestamptz is null or (p.created_at, p.id) < ($5::timestamptz, $6))
     order by p.created_at desc, p.id desc limit ${PAGE + 1}`,
    [orgId, status, likeEscape(search), codeLike, cur ? cur.at : null, cur ? cur.id : '']);
  return json({ pledges: rows.slice(0, PAGE).map((r) => pledgeJson(r, { staff: true })), cursor: nextCursor(rows) });
}

async function cancelPledge(c, [pledgeId]) {
  const { pledge, user } = await pledgeAccess(c, pledgeId);
  if (pledge.donor_id !== user.id) throw forbidden('Only the person who made this pledge can cancel it.');
  const rows = await c.db().query(
    `with p as (update pledges set status = 'cancelled' where id = $1 and donor_id = $2 and status = 'pledged' returning need_id, qty),
      n as (update needs x set pledged = x.pledged - p.qty from p where x.id = p.need_id returning x.id)
     select need_id from p`, [pledgeId, user.id]);
  if (!rows.length) {
    if ((await pledgeNow(c, pledgeId)).status === 'cancelled') return json({ ok: true, already: true });
    throw conflict('not_pledged', 'This pledge can no longer be cancelled. The NGO may have already marked it.');
  }
  notifyOrg(c, user.id, pledge.org_id, ['admin', 'staff'], 'pledge_cancelled', { donor: user.name, qty: num(pledge.qty), unit: pledge.need_unit, item: pledge.need_title }, `#/need/${pledge.need_id}`);
  c.publish(['o:' + pledge.org_id, 'p:' + pledge.org_id, 'u:' + user.id], { t: 'need', id: pledge.need_id });
  return json({ ok: true });
}

async function receivePledge(c, [pledgeId]) {
  const { pledge, user, staff } = await pledgeAccess(c, pledgeId);
  if (!staff) throw forbidden('Only the NGO can mark a pledge as received.');
  const b = await c.body();
  const got = int(b.receivedQty, 'receivedQty', 1, num(pledge.qty));
  const rows = await c.db().query(
    `with p as (update pledges set status = 'received', received_qty = $3, received_at = now() where id = $1 and org_id = $2 and status = 'pledged' returning need_id, qty),
      n as (update needs x set received = x.received + $3, pledged = x.pledged - (p.qty - $3),
              status = case when x.status = 'open' and x.received + $3 >= x.quantity then 'fulfilled' else x.status end,
              closed_at = case when x.status = 'open' and x.received + $3 >= x.quantity then now() else x.closed_at end
            from p where x.id = p.need_id returning x.id, x.status)
     select n.status from n`, [pledgeId, pledge.org_id, got]);
  if (!rows.length) {
    const now = await pledgeNow(c, pledgeId);
    if (now.status === 'received') return json({ ok: true, already: true, needStatus: now.need_status });
    throw conflict('not_pledged', 'This pledge was already marked or cancelled.');
  }
  notifyUsers(c, user.id, [pledge.donor_id], 'pledge_received', { org: pledge.org_name, qty: got, unit: pledge.need_unit, item: pledge.need_title }, `#/pledge/${pledgeId}`);
  if (rows[0].status === 'fulfilled') {
    const donors = await c.db().query(`select distinct donor_id from pledges where need_id = $1 and status = 'received' and donor_id <> $2`, [pledge.need_id, pledge.donor_id || '']);
    notifyUsers(c, user.id, donors.map((d) => d.donor_id), 'need_fulfilled', { org: pledge.org_name, item: pledge.need_title }, `#/need/${pledge.need_id}`);
  }
  c.publish(['o:' + pledge.org_id, 'p:' + pledge.org_id, 'u:' + pledge.donor_id], { t: 'need', id: pledge.need_id });
  return json({ ok: true, needStatus: rows[0].status });
}

async function notReceived(c, [pledgeId]) {
  const { pledge, user, staff } = await pledgeAccess(c, pledgeId);
  if (!staff) throw forbidden();
  const rows = await c.db().query(
    `with p as (update pledges set status = 'not_received' where id = $1 and org_id = $2 and status = 'pledged' returning need_id, qty),
      n as (update needs x set pledged = x.pledged - p.qty from p where x.id = p.need_id returning x.id)
     select need_id from p`, [pledgeId, pledge.org_id]);
  if (!rows.length) {
    if ((await pledgeNow(c, pledgeId)).status === 'not_received') return json({ ok: true, already: true });
    throw conflict('not_pledged', 'This pledge was already marked or cancelled.');
  }
  notifyUsers(c, user.id, [pledge.donor_id], 'pledge_not_received', { org: pledge.org_name, item: pledge.need_title }, `#/pledge/${pledgeId}`);
  c.publish(['o:' + pledge.org_id, 'p:' + pledge.org_id, 'u:' + pledge.donor_id], { t: 'need', id: pledge.need_id });
  return json({ ok: true });
}

// ---------- photos ----------

function vaultStub(c, key) {
  return c.env.VAULT.get(c.env.VAULT.idFromName(key));
}

async function uploadPhoto(c) {
  const user = await c.auth();
  const q = c.url.searchParams;
  const refType = oneOf(q.get('refType'), 'refType', ['pledge', 'need', 'pickup', 'delivery']);
  const refId = String(q.get('refId') || '');
  if (q.get('consent') !== '1') throw new ApiError(400, 'consent', 'Please confirm the photo shows no child\'s face, or that you have consent.', { field: 'consent' });
  const mime = (c.request.headers.get('content-type') || '').split(';')[0].trim();
  if (!PHOTO_TYPES.includes(mime)) throw new ApiError(415, 'bad_photo', 'Send a JPG, PNG or WebP photo.');

  let orgId;
  let notifyIds = [];
  let link = '';
  let label = '';
  let orgName = '';
  let volunteerId = null;
  if (refType === 'pledge') {
    if (!RE.pledge.test(refId)) throw notFound('pledge');
    const p = await c.db().one(`select p.org_id, p.donor_id, p.need_id, n.title, o.name as org_name, p.space from pledges p join needs n on n.id = p.need_id join orgs o on o.id = p.org_id where p.id = $1`, [refId]);
    if (!p || p.space !== user.space) throw notFound('pledge');
    orgId = p.org_id; notifyIds = [p.donor_id]; link = `#/pledge/${refId}`; label = p.title; orgName = p.org_name;
  } else if (refType === 'need') {
    if (!RE.need.test(refId)) throw notFound('need');
    const n = await c.db().one(`select n.org_id, n.title, n.space, o.name as org_name from needs n join orgs o on o.id = n.org_id where n.id = $1`, [refId]);
    if (!n || n.space !== user.space) throw notFound('need');
    orgId = n.org_id; link = `#/need/${refId}`; label = n.title; orgName = n.org_name;
    notifyIds = (await c.db().query(`select distinct donor_id from pledges where need_id = $1 and status in ('pledged', 'received')`, [refId])).map((r) => r.donor_id);
  } else {
    if (!RE.pickup.test(refId)) throw notFound('pickup');
    const k = await c.db().one(`select k.org_id, k.volunteer_id, k.post_id, k.space, f.donor_id, f.dishes, o.name as org_name from food_pickups k join food_posts f on f.id = k.post_id join orgs o on o.id = k.org_id where k.id = $1`, [refId]);
    if (!k || k.space !== user.space) throw notFound('pickup');
    orgId = k.org_id; link = `#/food/${k.post_id}`; label = k.dishes; orgName = k.org_name;
    notifyIds = [k.donor_id];
    volunteerId = k.volunteer_id;
  }
  const m = await c.db().one('select role from members where org_id = $1 and user_id = $2', [orgId, user.id]);
  const staff = Boolean(m && (m.role === 'admin' || m.role === 'staff'));
  const allowed = staff || ((refType === 'pickup' || refType === 'delivery') && volunteerId === user.id);
  if (!allowed) throw forbidden('Only the NGO team can add photos here.');
  // Photos are private unless the NGO's admin or staff choose to show one; a volunteer's photo stays private.
  const isPublic = staff && q.get('public') === '1';

  const count = await c.db().one('select count(*)::int as n from photos where ref_type = $1 and ref_id = $2', [refType, refId]);
  if (num(count.n) >= PHOTOS_PER_ITEM) throw conflict('too_many_photos', `You can add up to ${PHOTOS_PER_ITEM} photos here. Remove one first.`);
  const limits = [[bucket(user, 'photo'), 86400, isDemo(user) ? 15 : 60]];
  limits.push(['photo:ip:' + await c.ipKey(), 86400, 120]); // demo visitors too, so new demos do not reset it
  await c.limit(limits);

  const raw = await readCapped(c.request, MAX_PHOTO);
  const bytes = magicOk(raw, mime) ? cleanImage(raw, mime) : null;
  if (!bytes) throw new ApiError(415, 'bad_photo', 'This file is not a photo we can use. Send a JPG, PNG or WebP photo.');
  // Stored bytes per day, so photo space cannot be filled from one account or one address.
  const kb = Math.ceil(bytes.length / 1024);
  await c.limit([[bucket(user, 'photo_kb'), 86400, isDemo(user) ? 8000 : 40000, kb], ['photo_kb:ip:' + await c.ipKey(), 86400, 80000, kb]]);
  // The same file sent twice for the same item (a double tap, or a retry on a slow network) is kept once.
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const sameFile = () => c.db().one('select * from photos where ref_type = $1 and ref_id = $2 and sha = $3', [refType, refId, sha]);
  const earlier = await sameFile();
  if (earlier) return json({ photo: photoJson(earlier), duplicate: true });
  const id = randomId('h');
  const vault = isDemo(user) ? 'v:' + user.space : 'v:' + orgId;
  let put;
  try {
    put = await vaultStub(c, vault).fetch(`https://vault/b/${id}`, { method: 'PUT', body: bytes, headers: { 'x-mime': mime } });
  } catch {
    put = null;
  }
  if (!put || !put.ok) throw new ApiError(503, 'busy', 'We could not save the photo just now. Please try again.');
  let row;
  try {
    row = await c.db().one(
      `insert into photos (id, space, org_id, uploaded_by, ref_type, ref_id, vault, mime, bytes, is_public, sha) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
      [id, user.space, orgId, user.id, refType, refId, vault, mime, bytes.length, isPublic, sha]);
  } catch (err) {
    // The photo row was not saved, so its bytes go too: no file is ever kept without a row that guards it.
    c.after(vaultStub(c, vault).fetch(`https://vault/b/${id}`, { method: 'DELETE' }));
    if (err instanceof DbError && err.code === '23505') {
      const first = await sameFile();
      if (first) return json({ photo: photoJson(first), duplicate: true });
    }
    throw err;
  }
  if (refType === 'pledge' || refType === 'need') notifyUsers(c, user.id, notifyIds, 'proof_added', { org: orgName, item: label }, link);
  c.publish(['o:' + orgId, 'p:' + orgId, ...notifyIds.map((i) => 'u:' + i)], { t: refType === 'pickup' || refType === 'delivery' ? 'food' : 'need', id: refId });
  return json({ photo: photoJson(row) }, 201);
}

async function getPhoto(c, [photoId]) {
  if (!RE.photo.test(photoId)) throw notFound('photo');
  const p = await c.db().one('select * from photos where id = $1', [photoId]);
  if (!p) throw notFound('photo');
  const user = await c.user();
  if (!(await canSeePhoto(c, user, p))) throw notFound('photo');
  if (p.src) return Response.redirect(new URL(p.src, c.env.APP_ORIGIN).toString(), 302);
  const res = await vaultStub(c, p.vault).fetch(`https://vault/b/${p.id}`);
  if (!res.ok) throw notFound('photo');
  return new Response(res.body, {
    headers: {
      'Content-Type': p.mime, 'Cache-Control': p.is_public ? 'public, max-age=86400' : 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cross-Origin-Resource-Policy': 'same-origin',
      'Strict-Transport-Security': 'max-age=31536000', 'Content-Disposition': 'inline',
    },
  });
}

async function photoStaff(c, photoId) {
  if (!RE.photo.test(photoId)) throw notFound('photo');
  const user = await c.auth();
  const p = await c.db().one(`select p.*, m.role as my_role from photos p left join members m on m.org_id = p.org_id and m.user_id = $2 where p.id = $1`, [photoId, user.id]);
  if (!p || p.space !== user.space) throw notFound('photo');
  return { p, user, staff: p.my_role === 'admin' || p.my_role === 'staff' };
}

async function updatePhoto(c, [photoId]) {
  const { p, staff } = await photoStaff(c, photoId);
  if (!staff) throw forbidden('Only the NGO team can change who sees a photo.');
  const b = await c.body();
  const row = await c.db().one('update photos set is_public = $2 where id = $1 returning *', [photoId, bool(b.isPublic)]);
  c.publish(['p:' + p.org_id, 'o:' + p.org_id], { t: 'need', id: p.ref_id });
  return json({ photo: photoJson(row) });
}

async function deletePhoto(c, [photoId]) {
  const { p, user, staff } = await photoStaff(c, photoId);
  if (!staff && p.uploaded_by !== user.id) throw forbidden();
  await c.db().query('delete from photos where id = $1', [photoId]);
  if (!p.src) c.after(vaultStub(c, p.vault).fetch(`https://vault/b/${p.id}`, { method: 'DELETE' }));
  c.publish(['p:' + p.org_id, 'o:' + p.org_id], { t: 'need', id: p.ref_id });
  return json({ ok: true });
}

// ---------- food rescue ----------

// Pickups whose window and grace time have passed without a pickup become "missed".
// It runs as the first statement of the same database request as the read that follows, so the read
// already sees the result and no extra round trip is spent. The Clock below also runs it for every
// space at the moment a window closes, so nobody has to open the app for it to happen.
const sweepSql = (where) => `update food_pickups k set status = 'missed' from food_posts f
  where k.post_id = f.id and ${where} and k.status in ('claimed', 'on_way') and f.pickup_by + interval '${GRACE_MIN} minutes' < now()
  returning k.id, k.space, k.post_id, k.org_id, k.volunteer_id, f.donor_id, f.city_slug, f.dishes`;
// Posts whose time is over are closed once: if nothing was picked up, the donor is told plainly that no
// one could take it, so they are not left waiting.
const expireSql = (where) => `update food_posts f set outcome_sent = true
  where ${where} and f.status = 'open' and not f.outcome_sent and f.pickup_by + interval '${GRACE_MIN} minutes' < now()
  returning f.id, f.space, f.donor_id, f.dishes, f.city_slug,
    exists (select 1 from food_pickups k where k.post_id = f.id and k.status in ('picked_up', 'delivered')) as moved`;
const SWEEP_SQL = sweepSql('k.space = $1');
const EXPIRE_SQL = expireSql('f.space = $1');
function sweptPublish(c, rows, expired = []) {
  for (const r of rows) {
    c.publish(['o:' + r.org_id, 'u:' + r.donor_id, `c:${r.space}:${r.city_slug}`], { t: 'food', id: r.post_id });
    // The volunteer is told once, directly, even when they are also the NGO's admin or staff.
    notifyOrg(c, r.volunteer_id, r.org_id, ['admin', 'staff'], 'food_missed', { dishes: r.dishes }, `#/food/${r.post_id}`);
    if (r.volunteer_id) notifyUsers(c, null, [r.volunteer_id], 'food_missed', { dishes: r.dishes }, `#/food/${r.post_id}`);
  }
  for (const f of expired) {
    if (!f.moved) notifyUsers(c, null, [f.donor_id], 'food_expired', { dishes: f.dishes }, `#/food/${f.id}`);
    c.publish(['u:' + f.donor_id, `c:${f.space}:${f.city_slug}`], { t: 'food', id: f.id });
  }
}

// When the next food window closes, plus its grace time, as epoch milliseconds (null when none is open).
const NEXT_DUE_SQL = `select (extract(epoch from min(pickup_by) + interval '${GRACE_MIN} minutes') * 1000)::bigint as at
  from food_posts where status = 'open' and not outcome_sent`;

// Asks the Clock to run the food sweep at this time (epoch ms) or earlier; with ifIdle, only when it has
// nothing set. Never blocks the request.
function wakeClockAt(c, at, ifIdle = false) {
  if (!c.env.CLOCK) return;
  const stub = c.env.CLOCK.get(c.env.CLOCK.idFromName('clock'));
  c.after(stub.fetch('https://clock/at', { method: 'POST', body: JSON.stringify({ at, ifIdle }), headers: { 'Content-Type': 'application/json' } }));
}

// One Durable Object alarm that fires when the earliest open food window closes. It marks pickups nobody
// collected as missed and tells donors whose food no one could take, in every space, then sets itself for
// the next window. The database only wakes when something is due. Only the Worker can reach it.
export class Clock {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    let body = {};
    try { body = await request.json(); } catch { /* bad body */ }
    const at = Number(body.at);
    if (Number.isFinite(at) && at > 0) {
      const current = await this.ctx.storage.getAlarm();
      const want = Math.max(at, Date.now() + 5000);
      if (current === null || (!body.ifIdle && want < current)) await this.ctx.storage.setAlarm(want);
    }
    return new Response(null, { status: 204 });
  }

  async alarm() {
    const pending = [];
    const c = new Ctx(new Request('https://clock/sweep', { method: 'POST' }), this.env, { waitUntil: (p) => pending.push(p) });
    const [swept, expired, next] = await c.db().tx([[sweepSql('true')], [expireSql('true')], [NEXT_DUE_SQL]]);
    sweptPublish(c, swept, expired);
    // Messages are sent before the alarm ends; each one may start more work (a live nudge, a push).
    while (pending.length) await Promise.allSettled(pending.splice(0));
    const at = next[0] && next[0].at ? Number(next[0].at) : 0;
    if (at) await this.ctx.storage.setAlarm(Math.max(at + 5000, Date.now() + 30000));
  }
}

const PICKUP_SELECT = `select k.*, o.name as org_name, o.slug as org_slug, o.area as org_area, v.name as volunteer_name, v.phone as volunteer_phone,
  (select vm.vehicle from members vm where vm.org_id = k.org_id and vm.user_id = k.volunteer_id) as volunteer_vehicle
  from food_pickups k join orgs o on o.id = k.org_id left join users v on v.id = k.volunteer_id`;

async function pickupsFor(c, postIds) {
  if (!postIds.length) return new Map();
  const rows = await c.db().query(`${PICKUP_SELECT} where k.post_id in (select jsonb_array_elements_text($1::jsonb)) order by k.created_at`, [postIds]);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.post_id)) map.set(r.post_id, []);
    map.get(r.post_id).push(r);
  }
  return map;
}

async function createFood(c) {
  const user = await c.auth();
  const b = await c.body();
  const s = b.safety || {};
  if (!(s.fresh === true && s.covered === true && s.untouched === true && s.packed === true)) {
    throw new ApiError(400, 'safety', 'Please confirm all four food safety points before posting.', { field: 'safety' });
  }
  const donorName = text(b.donorName || user.donor_name || user.name, 'donorName', { min: 2, max: 80 });
  const dishes = text(b.dishes, 'dishes', { min: 2, max: 200 });
  const diet = oneOf(b.diet, 'diet', DIETS);
  const qty = int(b.qty, 'qty', 1, 5000);
  const unit = oneOf(b.unit, 'unit', FOOD_UNITS, 'plates');
  if (unit === 'kg' && qty > 1000) throw badInput('qty', 'number', { min: 1, max: 1000 });
  const cookedAt = isoTime(b.cookedAt, 'cookedAt');
  const pickupBy = isoTime(b.pickupBy, 'pickupBy');
  const now = Date.now();
  if (cookedAt.getTime() > now + 5 * 60000) throw new ApiError(400, 'invalid', 'Cooking time cannot be in the future.', { field: 'cookedAt', reason: 'future' });
  if (cookedAt.getTime() < now - COOKED_MAX_HOURS * 3600000) throw new ApiError(400, 'invalid', `Only food cooked in the last ${COOKED_MAX_HOURS} hours can be posted.`, { field: 'cookedAt', reason: 'too_old' });
  if (pickupBy.getTime() < now + 10 * 60000) throw new ApiError(400, 'invalid', 'Give shelters at least 10 minutes to reach you.', { field: 'pickupBy', reason: 'too_soon' });
  if (pickupBy.getTime() > cookedAt.getTime() + COOKED_MAX_HOURS * 3600000) throw new ApiError(400, 'invalid', `Pickup must close within ${COOKED_MAX_HOURS} hours of cooking.`, { field: 'pickupBy', reason: 'too_late' });
  const address = text(b.address, 'address', { min: 5, max: 300, lines: true });
  const area = text(b.area, 'area', { min: 2, max: 60 });
  const city = text(b.city, 'city', { min: 2, max: 60 });
  const contactPhone = cleanPhone(b.contactPhone, 'contactPhone', true);
  const notes = text(b.notes, 'notes', { max: 300, lines: true });
  let lat = coord(b.lat, 'lat', 90);
  let lng = coord(b.lng, 'lng', 180);
  if ((lat === null) !== (lng === null)) { lat = null; lng = null; }
  // The same food sent again within a minute (a double tap, or "try again" after a dropped connection)
  // is the post already made: shelters are not sent two alerts for one tray of food.
  const same = `select * from food_posts where donor_id = $1 and dishes = $2 and qty = $3 and unit = $4 and status = 'open'
    and created_at > now() - make_interval(secs => ${SAME_WRITE_SECONDS}) order by created_at desc limit 1`;
  const sameArgs = [user.id, dishes, qty, unit];
  const earlier = await c.db().one(same, sameArgs);
  if (earlier) return json({ food: foodJson(earlier, [], { full: true, viewer: user }), duplicate: true });
  const limits = [[bucket(user, 'food'), 86400, 10]];
  limits.push(['food:ip:' + await c.ipKey(), 86400, 40]); // demo visitors too, so new demos do not reset it
  await c.limit(limits);
  const id = randomId('f');
  const slug = citySlug(city);
  const [, rows] = await c.db().tx([
    [LOCK_SQL, ['food:' + user.id]],
    [`insert into food_posts (id, space, donor_id, donor_name, dishes, diet, qty, unit, remaining, cooked_at, pickup_by, address, area, city, city_slug, contact_phone, notes, lat, lng)
      select $1,$2,$3,$4,$5,$6,$7,$8,$7,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18
      where not exists (select 1 from food_posts d where d.donor_id = $3 and d.dishes = $5 and d.qty = $7 and d.unit = $8 and d.status = 'open'
        and d.created_at > now() - make_interval(secs => ${SAME_WRITE_SECONDS}))
      returning *`,
    [id, user.space, user.id, donorName, dishes, diet, qty, unit, cookedAt.toISOString(), pickupBy.toISOString(), address, area, city, slug, contactPhone, notes, lat, lng]],
    ['update users set donor_name = $2, phone = case when phone = \'\' then $3 else phone end, city = case when city = \'\' then $4 else city end, city_slug = case when city_slug = \'\' then $5 else city_slug end where id = $1',
      [user.id, donorName === user.name ? user.donor_name : donorName, contactPhone, city, slug]],
  ]);
  if (!rows.length) {
    const first = await c.db().one(same, sameArgs);
    if (first) return json({ food: foodJson(first, [], { full: true, viewer: user }), duplicate: true });
    throw new ApiError(503, 'busy', 'We could not save this just now. Please try again.');
  }
  c.after((async () => {
    const recips = await c.db().query(
      `insert into inbox (user_id, kind, params, link)
       select distinct m.user_id, 'food_new', $1::jsonb, $2 from members m join orgs o on o.id = m.org_id
       where o.space = $3 and o.kind = 'ngo' and o.status = 'verified' and o.accepts_cooked and o.city_slug = $4 and m.role in ('admin', 'staff') and m.user_id <> $5
       limit 300 returning user_id`,
      [{ donor: donorName, qty, unit, area, dishes }, `#/food/${id}`, user.space, slug, user.id]);
    c.publish(recips.map((r) => 'u:' + r.user_id), { t: 'inbox' });
    await pushTo(c, recips.map((r) => r.user_id), 'food_new');
  })());
  c.publish([`c:${user.space}:${slug}`], { t: 'food', id });
  wakeClockAt(c, pickupBy.getTime() + GRACE_MIN * 60000 + 5000);
  return json({ food: foodJson(rows[0], [], { full: true, viewer: user }) }, 201);
}

async function foodAccess(c, postId) {
  if (!RE.food.test(postId)) throw notFound('food post');
  const user = await c.auth();
  const post = await c.db().one('select * from food_posts where id = $1', [postId]);
  if (!post || post.space !== user.space) throw notFound('food post');
  return { post, user };
}

async function getFood(c, [postId]) {
  const { post, user } = await foodAccess(c, postId);
  const [swept, expired, pickups, myOrgs] = await c.db().tx([
    [SWEEP_SQL, [user.space]],
    [EXPIRE_SQL, [user.space]],
    [`${PICKUP_SELECT} where k.post_id = $1 order by k.created_at`, [postId]],
    ['select org_id, role from members where user_id = $1', [user.id]],
  ]);
  sweptPublish(c, swept, expired);
  const roleIn = new Map(myOrgs.map((m) => [m.org_id, m.role]));
  const claimer = pickups.some((p) => roleIn.has(p.org_id) && p.status !== 'cancelled');
  const isVolunteer = pickups.some((p) => p.volunteer_id === user.id);
  const full = post.donor_id === user.id || claimer || isVolunteer;
  const photos = pickups.length ? await c.db().query(`select * from photos where ref_type in ('pickup', 'delivery') and ref_id in (select jsonb_array_elements_text($1::jsonb)) order by created_at`, [pickups.map((p) => p.id)]) : [];
  // Each person sees the pickups they are part of; the donor sees all of them.
  const shown = post.donor_id === user.id ? pickups : pickups.filter((p) => roleIn.has(p.org_id) || p.volunteer_id === user.id);
  const out = foodJson(post, pickups, { full, viewer: user });
  out.pickups = shown.map((p) => ({ ...pickupJson(p, { full: post.donor_id === user.id || roleIn.has(p.org_id) || p.volunteer_id === user.id }), myRole: roleIn.get(p.org_id) || null, isMine: p.volunteer_id === user.id }));
  out.otherPickups = pickups.length - shown.length;
  return json({ food: out, photos: await visiblePhotos(c, user, photos) });
}

async function myFood(c) {
  const user = await c.auth();
  const cur = cursorParts(c.url.searchParams.get('cursor'));
  const [swept, expired, rows] = await c.db().tx([
    [SWEEP_SQL, [user.space]],
    [EXPIRE_SQL, [user.space]],
    [`select * from food_posts where donor_id = $1 and ($2::timestamptz is null or (created_at, id) < ($2::timestamptz, $3))
      order by created_at desc, id desc limit ${PAGE + 1}`, [user.id, cur ? cur.at : null, cur ? cur.id : '']],
  ]);
  sweptPublish(c, swept, expired);
  const list = rows.slice(0, PAGE);
  const map = await pickupsFor(c, list.map((r) => r.id));
  return json({ posts: list.map((r) => foodJson(r, map.get(r.id) || [], { full: true, viewer: user })), cursor: nextCursor(rows) });
}

async function cancelFood(c, [postId]) {
  const { post, user } = await foodAccess(c, postId);
  if (post.donor_id !== user.id) throw forbidden('Only the person who posted this food can cancel it.');
  if (post.status !== 'open') return json({ ok: true, already: true });
  // One transaction: claims not yet picked up are cancelled first, then the post closes. If some food was
  // already picked up (even by a volunteer at this same moment), the post stays so that delivery can finish.
  const [cancelled] = await c.db().tx([
    [`update food_pickups set status = 'cancelled' where post_id = $1 and status in ('claimed', 'on_way') returning id, org_id, volunteer_id`, [postId]],
    [`update food_posts f set remaining = 0,
        status = case when exists (select 1 from food_pickups k where k.post_id = f.id and k.status in ('picked_up', 'delivered')) then f.status else 'cancelled' end
      where id = $1`, [postId]],
  ]);
  for (const k of cancelled) {
    notifyOrg(c, user.id, k.org_id, ['admin', 'staff'], 'food_cancelled', { donor: post.donor_name, dishes: post.dishes }, `#/food/${postId}`);
    if (k.volunteer_id) notifyUsers(c, user.id, [k.volunteer_id], 'food_cancelled', { donor: post.donor_name, dishes: post.dishes }, `#/food/${postId}`);
  }
  c.publish([`c:${post.space}:${post.city_slug}`, 'u:' + user.id, ...cancelled.map((k) => 'o:' + k.org_id)], { t: 'food', id: postId });
  return json({ ok: true });
}

async function orgFood(c, [orgId]) {
  const { org } = await orgAccess(c, orgId);
  const [swept, expired, nearby, active, recent] = await c.db().tx([
    [SWEEP_SQL, [org.space]],
    [EXPIRE_SQL, [org.space]],
    [`select f.* from food_posts f where f.space = $1 and f.city_slug = $2 and f.status = 'open' and f.remaining > 0 and f.pickup_by > now()
      order by f.pickup_by asc limit 50`, [org.space, org.city_slug]],
    [`select f.*, k.id as k_id from food_pickups k join food_posts f on f.id = k.post_id where k.org_id = $1 and k.status in ('claimed', 'on_way', 'picked_up') order by f.pickup_by asc limit 50`, [orgId]],
    [`select f.*, k.id as k_id from food_pickups k join food_posts f on f.id = k.post_id where k.org_id = $1 and k.status in ('delivered', 'missed', 'cancelled') order by k.created_at desc limit 20`, [orgId]],
  ]);
  sweptPublish(c, swept, expired);
  const ids = [...new Set([...nearby, ...active, ...recent].map((r) => r.id))];
  const map = await pickupsFor(c, ids);
  const user = await c.user();
  const shape = (r, full) => {
    const all = map.get(r.id) || [];
    const j = foodJson({ ...r, distance: distanceKm(org.lat, org.lng, r.lat, r.lng) }, all, { full, viewer: user });
    j.pickups = all.filter((p) => p.org_id === orgId).map((p) => pickupJson(p, { full: true }));
    j.claimedByUs = j.pickups.some((p) => !['cancelled', 'missed'].includes(p.status));
    return j;
  };
  return json({
    org: { id: org.id, status: org.status, acceptsCooked: org.accepts_cooked, capPlates: num(org.cap_plates), capKg: num(org.cap_kg), city: org.city, myRole: org.my_role },
    nearby: nearby.map((r) => shape(r, false)),
    active: active.map((r) => shape(r, true)),
    // A claim this NGO cancelled no longer shows the donor's address and phone.
    recent: recent.map((r) => shape(r, (map.get(r.id) || []).some((p) => p.org_id === orgId && p.status !== 'cancelled'))),
  });
}

async function claimFood(c, [postId]) {
  const { post, user } = await foodAccess(c, postId);
  const b = await c.body();
  const orgId = String(b.orgId || '');
  const { org } = await orgAccess(c, orgId, ['admin', 'staff']);
  if (org.kind !== 'ngo') throw forbidden('Only NGOs can claim food.');
  if (org.status !== 'verified') throw forbidden('Only verified NGOs can claim food. Your profile is waiting for review.');
  if (!org.accepts_cooked) throw forbidden('Turn on "We accept cooked food" in your profile to claim food.');
  if (org.city_slug !== post.city_slug) throw forbidden('This food is in another city.');
  const qty = int(b.qty, 'qty', 1, 5000);
  const ours = () => c.db().one(`select id from food_pickups where post_id = $1 and org_id = $2 and status in ('claimed', 'on_way', 'picked_up', 'delivered')`, [postId, orgId]);
  const mine = await ours();
  if (mine) return json({ pickupId: mine.id, already: true });
  const cap = post.unit === 'kg' ? num(org.cap_kg) : num(org.cap_plates);
  if (qty > cap) {
    throw conflict('over_capacity', cap
      ? `Your kitchen can take up to ${cap} ${post.unit === 'kg' ? 'kg' : 'plates'} at a time. Claim ${cap} or less, or change your capacity in your profile.`
      : `Set how many ${post.unit === 'kg' ? 'kg' : 'plates'} you can take in your profile first.`, { capacity: cap, field: 'qty' });
  }
  await c.limit([[bucket(user, 'claim:' + orgId), 86400, 50]]);
  const id = randomId('k');
  let rows;
  try {
    rows = await c.db().query(
      `with f as (update food_posts set remaining = remaining - $2 where id = $1 and space = $3 and status = 'open' and remaining >= $2 and pickup_by > now() returning id)
       insert into food_pickups (id, space, post_id, org_id, claimed_by, qty) select $4, $3, f.id, $5, $6, $2 from f returning id`,
      [postId, qty, user.space, id, orgId, user.id]);
  } catch (err) {
    if (err instanceof DbError && err.code === '23505') {
      const first = await ours();
      if (first) return json({ pickupId: first.id, already: true });
      throw conflict('already_claimed', 'Your organisation has already claimed this food.');
    }
    throw err;
  }
  if (!rows.length) {
    const first = await ours(); // the same NGO's other tap got there first
    if (first) return json({ pickupId: first.id, already: true });
    const now = await c.db().one('select status, remaining, pickup_by from food_posts where id = $1', [postId]);
    if (now.status !== 'open') throw conflict('not_open', 'The donor cancelled this post.');
    if (ms(now.pickup_by) <= Date.now()) throw conflict('expired', 'The pickup time for this food has passed.');
    if (num(now.remaining) === 0) throw conflict('all_claimed', 'Another shelter claimed all of this food first.', { remaining: 0 });
    throw conflict('too_many', `Only ${num(now.remaining)} ${post.unit === 'kg' ? 'kg' : 'plates'} are left. Claim that or less.`, { remaining: num(now.remaining), field: 'qty' });
  }
  notifyUsers(c, user.id, [post.donor_id], 'food_claimed', { org: org.name, qty, unit: post.unit, dishes: post.dishes }, `#/food/${postId}`);
  notifyOrg(c, user.id, orgId, ['admin', 'staff', 'volunteer'], 'food_task', { org: org.name, qty, unit: post.unit, area: post.area, dishes: post.dishes }, '#/food');
  c.publish([`c:${post.space}:${post.city_slug}`, 'u:' + post.donor_id, 'o:' + orgId], { t: 'food', id: postId });
  return json({ pickupId: id }, 201);
}

async function pickupAccess(c, pickupId) {
  if (!RE.pickup.test(pickupId)) throw notFound('pickup');
  const user = await c.auth();
  const row = await c.db().one(
    `select k.*, f.donor_id, f.donor_name, f.dishes, f.unit, f.city_slug, f.pickup_by, f.status as post_status, o.name as org_name, m.role as my_role
     from food_pickups k join food_posts f on f.id = k.post_id join orgs o on o.id = k.org_id
     left join members m on m.org_id = k.org_id and m.user_id = $2 where k.id = $1`, [pickupId, user.id]);
  if (!row || row.space !== user.space) throw notFound('pickup');
  return { k: row, user, staff: row.my_role === 'admin' || row.my_role === 'staff' };
}

function foodTags(k) {
  return [`c:${k.space}:${k.city_slug}`, 'u:' + k.donor_id, 'o:' + k.org_id, k.volunteer_id ? 'u:' + k.volunteer_id : null];
}

async function acceptPickup(c, [pickupId]) {
  const { k, user } = await pickupAccess(c, pickupId);
  if (!k.my_role) throw forbidden('Only volunteers of this NGO can take this pickup.');
  const active = await c.db().one(`select count(*)::int as n from food_pickups where volunteer_id = $1 and status in ('on_way', 'picked_up')`, [user.id]);
  if (num(active.n) >= ACTIVE_PICKUPS_PER_VOLUNTEER) throw conflict('too_many_tasks', `You already have ${ACTIVE_PICKUPS_PER_VOLUNTEER} pickups in progress. Finish one first.`);
  const rows = await c.db().query(
    `update food_pickups k set volunteer_id = $2, status = 'on_way', accepted_at = now()
     where k.id = $1 and k.status = 'claimed' and k.volunteer_id is null
       and exists (select 1 from members m where m.org_id = k.org_id and m.user_id = $2)
       and exists (select 1 from food_posts f where f.id = k.post_id and f.status = 'open' and f.pickup_by + interval '${GRACE_MIN} minutes' > now())
     returning k.id`, [pickupId, user.id]);
  if (!rows.length) {
    const now = await c.db().one('select k.status, k.volunteer_id from food_pickups k where k.id = $1', [pickupId]);
    if (now.volunteer_id && now.volunteer_id !== user.id) throw conflict('taken', 'Another volunteer took this pickup first.');
    if (now.volunteer_id === user.id) return json({ ok: true, already: true });
    if (now.status === 'cancelled') throw conflict('cancelled', 'This pickup was cancelled.');
    throw conflict('expired', 'The pickup time for this food has passed.');
  }
  notifyUsers(c, user.id, [k.donor_id], 'food_accepted', { volunteer: user.name, org: k.org_name, dishes: k.dishes }, `#/food/${k.post_id}`);
  notifyOrg(c, user.id, k.org_id, ['admin', 'staff'], 'food_accepted', { volunteer: user.name, org: k.org_name, dishes: k.dishes }, `#/food/${k.post_id}`);
  c.publish(foodTags({ ...k, volunteer_id: user.id }), { t: 'food', id: k.post_id });
  return json({ ok: true });
}

async function releasePickup(c, [pickupId]) {
  const { k, user } = await pickupAccess(c, pickupId);
  if (k.my_role && k.status === 'claimed' && !k.volunteer_id) return json({ ok: true, already: true }); // a second tap
  if (k.volunteer_id !== user.id) throw forbidden('Only the volunteer on this pickup can drop it.');
  const rows = await c.db().query(`update food_pickups set status = 'claimed', volunteer_id = null, accepted_at = null where id = $1 and volunteer_id = $2 and status = 'on_way' returning id`, [pickupId, user.id]);
  if (!rows.length) throw conflict('not_on_way', 'You have already picked up this food. Finish the delivery instead.');
  notifyOrg(c, user.id, k.org_id, ['admin', 'staff', 'volunteer'], 'food_released', { volunteer: user.name, dishes: k.dishes, n: 1 }, '#/food');
  notifyUsers(c, user.id, [k.donor_id], 'food_released_donor', { org: k.org_name, dishes: k.dishes }, `#/food/${k.post_id}`);
  c.publish(foodTags(k), { t: 'food', id: k.post_id });
  return json({ ok: true });
}

async function cancelPickup(c, [pickupId]) {
  const { k, user, staff } = await pickupAccess(c, pickupId);
  if (!staff) throw forbidden('Only the NGO admin or staff can cancel a claim.');
  const rows = await c.db().query(
    `with x as (update food_pickups set status = 'cancelled' where id = $1 and status in ('claimed', 'on_way') returning post_id, qty, volunteer_id),
      f as (update food_posts p set remaining = least(p.qty, p.remaining + x.qty) from x where p.id = x.post_id and p.status = 'open' returning p.id)
     select post_id, volunteer_id from x`, [pickupId]);
  if (!rows.length) {
    const now = await c.db().one('select status from food_pickups where id = $1', [pickupId]);
    if (now.status === 'cancelled') return json({ ok: true, already: true });
    throw conflict('not_cancellable', 'This food has already been picked up, so the claim cannot be cancelled.');
  }
  notifyUsers(c, user.id, [k.donor_id, rows[0].volunteer_id], 'food_claim_cancelled', { org: k.org_name, dishes: k.dishes }, `#/food/${k.post_id}`);
  c.publish(foodTags(k), { t: 'food', id: k.post_id });
  return json({ ok: true });
}

async function pickedUp(c, [pickupId]) {
  const { k, user, staff } = await pickupAccess(c, pickupId);
  if (k.volunteer_id !== user.id && !staff) throw forbidden('Only the volunteer on this pickup can mark it.');
  const b = await c.body();
  const note = text(b.note, 'note', { max: 200 });
  const rows = await c.db().query(
    `update food_pickups k set status = 'picked_up', picked_at = now(), note = case when $2 = '' then k.note else $2 end
     where k.id = $1 and k.status = 'on_way'
       and exists (select 1 from food_posts f where f.id = k.post_id and f.status = 'open' and f.pickup_by + interval '${GRACE_MIN} minutes' > now())
     returning k.id`, [pickupId, note]);
  if (!rows.length) {
    if (k.status === 'picked_up') return json({ ok: true, already: true });
    if (k.status === 'cancelled' || k.post_status === 'cancelled') throw conflict('cancelled', 'This pickup was cancelled.');
    if (k.status === 'claimed') throw conflict('not_accepted', 'Accept this pickup first.');
    throw conflict('expired', 'The pickup time for this food has passed.');
  }
  notifyUsers(c, user.id, [k.donor_id], 'food_picked', { org: k.org_name, dishes: k.dishes }, `#/food/${k.post_id}`);
  notifyOrg(c, user.id, k.org_id, ['admin', 'staff'], 'food_picked', { org: k.org_name, dishes: k.dishes }, `#/food/${k.post_id}`);
  c.publish(foodTags(k), { t: 'food', id: k.post_id });
  return json({ ok: true });
}

async function delivered(c, [pickupId]) {
  const { k, user, staff } = await pickupAccess(c, pickupId);
  if (k.volunteer_id !== user.id && !staff) throw forbidden('Only the volunteer on this pickup can mark it.');
  const b = await c.body();
  const people = int(b.peopleServed, 'peopleServed', 1, 20000);
  // Impact reports add these numbers up, so they must be possible: about one person per plate (a plate can
  // be shared, so up to 3) and up to 10 meals per kg.
  const most = Math.max(1, num(k.qty) * (k.unit === 'kg' ? 10 : 3));
  if (people > most) throw new ApiError(400, 'invalid', `This food can feed up to ${most} people. Check the number.`, { field: 'peopleServed', reason: 'too_many', max: most });
  const note = text(b.note, 'note', { max: 200 });
  const rows = await c.db().query(
    `update food_pickups set status = 'delivered', delivered_at = now(), people_served = $2, note = case when $3 = '' then note else $3 end
     where id = $1 and status = 'picked_up' returning id`, [pickupId, people, note]);
  if (!rows.length) {
    if (k.status === 'delivered') return json({ ok: true, already: true });
    throw conflict('not_picked', 'Mark the food as picked up first.');
  }
  notifyUsers(c, user.id, [k.donor_id], 'food_delivered', { org: k.org_name, people, dishes: k.dishes }, `#/food/${k.post_id}`);
  notifyOrg(c, user.id, k.org_id, ['admin', 'staff'], 'food_delivered', { org: k.org_name, people, dishes: k.dishes }, `#/food/${k.post_id}`);
  c.publish(foodTags(k), { t: 'food', id: k.post_id });
  return json({ ok: true });
}

async function myTasks(c) {
  const user = await c.auth();
  const [swept, expired, open, mine, done] = await c.db().tx([
    [SWEEP_SQL, [user.space]],
    [EXPIRE_SQL, [user.space]],
    [`select f.*, k.id as k_id from food_pickups k join food_posts f on f.id = k.post_id join members m on m.org_id = k.org_id and m.user_id = $1
      where k.status = 'claimed' and k.volunteer_id is null and f.status = 'open' and f.pickup_by + interval '${GRACE_MIN} minutes' > now()
      order by f.pickup_by asc limit 30`, [user.id]],
    [`select f.*, k.id as k_id from food_pickups k join food_posts f on f.id = k.post_id where k.volunteer_id = $1 and k.status in ('on_way', 'picked_up') order by f.pickup_by asc limit 10`, [user.id]],
    [`select f.*, k.id as k_id from food_pickups k join food_posts f on f.id = k.post_id where k.volunteer_id = $1 and k.status in ('delivered', 'missed', 'cancelled') order by k.created_at desc limit 10`, [user.id]],
  ]);
  sweptPublish(c, swept, expired);
  const ids = [...new Set([...open, ...mine, ...done].map((r) => r.id))];
  const map = await pickupsFor(c, ids);
  const shape = (r, full) => {
    const all = map.get(r.id) || [];
    const j = foodJson(r, all, { full, viewer: user });
    j.pickups = all.filter((p) => p.id === r.k_id).map((p) => ({ ...pickupJson(p, { full: true }), isMine: p.volunteer_id === user.id }));
    return j;
  };
  return json({ open: open.map((r) => shape(r, false)), mine: mine.map((r) => shape(r, true)), done: done.map((r) => shape(r, false)) });
}

// ---------- impact ----------

// scope: 'all' for the NGO's admin and staff, 'member' for its volunteers, 'public' for everyone else.
async function ngoImpact(c, orgId, { scope }) {
  const [totals, timeline, gallery] = await c.db().tx([
    [`select
      coalesce((select sum(k.qty) from food_pickups k join food_posts f on f.id = k.post_id where k.org_id = $1 and k.status = 'delivered' and f.unit = 'plates'), 0)::int as plates,
      coalesce((select sum(k.qty) from food_pickups k join food_posts f on f.id = k.post_id where k.org_id = $1 and k.status = 'delivered' and f.unit = 'kg'), 0)::int as kg,
      coalesce((select sum(people_served) from food_pickups where org_id = $1 and status = 'delivered'), 0)::int as people,
      (select count(*)::int from food_pickups where org_id = $1 and status = 'delivered') as pickups,
      coalesce((select sum(received_qty) from pledges where org_id = $1 and status = 'received'), 0)::int as items,
      (select count(*)::int from needs where org_id = $1 and status = 'fulfilled') as needs_done,
      (select count(distinct donor_id)::int from pledges where org_id = $1 and status = 'received') as donors,
      (select count(*)::int from members where org_id = $1 and role = 'volunteer') as volunteers`, [orgId]],
    [`(select 'items' as kind, p.received_at as at, n.title as what, p.received_qty as qty, n.unit as unit, null::int as people from pledges p join needs n on n.id = p.need_id
       where p.org_id = $1 and p.status = 'received' order by p.received_at desc limit 30)
      union all
      (select 'food', k.delivered_at, f.dishes, k.qty, f.unit, k.people_served from food_pickups k join food_posts f on f.id = k.post_id
       where k.org_id = $1 and k.status = 'delivered' order by k.delivered_at desc limit 30)
      order by at desc limit 40`, [orgId]],
    [`select * from photos where org_id = $1 and (is_public or $2 = 'all' or ($2 = 'member' and ref_type in ('pickup', 'delivery')))
      order by created_at desc limit 24`, [orgId, scope]],
  ]);
  return {
    totals: totals[0],
    timeline: timeline.map((t) => ({ kind: t.kind, at: iso(t.at), what: t.what, qty: num(t.qty), unit: t.unit, people: t.people === null ? null : num(t.people) })),
    gallery: gallery.map(photoJson),
  };
}

async function teamImpact(c, orgId) {
  const [totals, timeline] = await c.db().tx([
    [`select
      coalesce((select sum(received_qty) from pledges where team_id = $1 and status = 'received'), 0)::int as items,
      coalesce((select sum(qty) from pledges where team_id = $1 and status = 'pledged'), 0)::int as promised,
      (select count(distinct need_id)::int from pledges where team_id = $1 and status = 'received') as needs_helped,
      (select count(distinct org_id)::int from pledges where team_id = $1 and status = 'received') as orgs_helped,
      (select count(distinct donor_id)::int from pledges where team_id = $1 and status in ('pledged', 'received')) as givers,
      (select count(*)::int from members where org_id = $1) as members`, [orgId]],
    [`select p.id, p.status, p.qty, p.received_qty, p.created_at, p.received_at, n.title, n.unit, o.name as org_name, o.slug as org_slug, u.name as donor_name
      from pledges p join needs n on n.id = p.need_id join orgs o on o.id = p.org_id left join users u on u.id = p.donor_id
      where p.team_id = $1 and p.status in ('pledged', 'received') order by p.created_at desc limit 50`, [orgId]],
  ]);
  return {
    totals: totals[0],
    timeline: timeline.map((t) => ({ id: t.id, status: t.status, qty: num(t.qty), receivedQty: num(t.received_qty), at: iso(t.received_at || t.created_at), what: t.title, unit: t.unit, org: t.org_name, orgSlug: t.org_slug, donor: t.donor_name || '' })),
  };
}

async function orgImpact(c, [orgId]) {
  const { org } = await orgAccess(c, orgId);
  const scope = org.my_role === 'admin' || org.my_role === 'staff' ? 'all' : 'member';
  const data = org.kind === 'ngo' ? await ngoImpact(c, orgId, { scope }) : await teamImpact(c, orgId);
  return json({ org: orgFull(org), ...data });
}

async function myImpact(c) {
  const user = await c.auth();
  const [totals, timeline, photos] = await c.db().tx([
    [`select
      coalesce((select sum(received_qty) from pledges where donor_id = $1 and status = 'received'), 0)::int as items,
      coalesce((select sum(qty) from pledges where donor_id = $1 and status = 'pledged'), 0)::int as promised,
      (select count(distinct need_id)::int from pledges where donor_id = $1 and status = 'received') as needs_helped,
      (select count(distinct h.org_id)::int from (
         select org_id from pledges where donor_id = $1 and status = 'received'
         union select k.org_id from food_pickups k join food_posts f on f.id = k.post_id where f.donor_id = $1 and k.status = 'delivered') h) as orgs_helped,
      coalesce((select sum(k.qty) from food_pickups k join food_posts f on f.id = k.post_id where f.donor_id = $1 and k.status = 'delivered' and f.unit = 'plates'), 0)::int as plates,
      coalesce((select sum(k.qty) from food_pickups k join food_posts f on f.id = k.post_id where f.donor_id = $1 and k.status = 'delivered' and f.unit = 'kg'), 0)::int as kg,
      coalesce((select sum(k.people_served) from food_pickups k join food_posts f on f.id = k.post_id where f.donor_id = $1 and k.status = 'delivered'), 0)::int as people,
      (select count(*)::int from food_pickups where volunteer_id = $1 and status = 'delivered') as runs`, [user.id]],
    [`(select 'items' as kind, p.received_at as at, n.title as what, p.received_qty as qty, n.unit as unit, o.name as org, null::int as people
       from pledges p join needs n on n.id = p.need_id join orgs o on o.id = p.org_id where p.donor_id = $1 and p.status = 'received' order by p.received_at desc limit 30)
      union all
      (select 'food', k.delivered_at, f.dishes, k.qty, f.unit, o.name, k.people_served from food_pickups k join food_posts f on f.id = k.post_id join orgs o on o.id = k.org_id
       where f.donor_id = $1 and k.status = 'delivered' order by k.delivered_at desc limit 30)
      union all
      (select 'run', k.delivered_at, f.dishes, k.qty, f.unit, o.name, k.people_served from food_pickups k join food_posts f on f.id = k.post_id join orgs o on o.id = k.org_id
       where k.volunteer_id = $1 and k.status = 'delivered' order by k.delivered_at desc limit 30)
      order by at desc limit 40`, [user.id]],
    [`select ph.* from photos ph where
       (ph.ref_type = 'pledge' and ph.ref_id in (select id from pledges where donor_id = $1))
       or (ph.ref_type = 'need' and ph.ref_id in (select need_id from pledges where donor_id = $1 and status <> 'cancelled'))
       or (ph.ref_type in ('pickup', 'delivery') and ph.ref_id in (select k.id from food_pickups k join food_posts f on f.id = k.post_id where f.donor_id = $1 or k.volunteer_id = $1))
      order by ph.created_at desc limit 24`, [user.id]],
  ]);
  return json({
    totals: totals[0],
    timeline: timeline.map((t) => ({ kind: t.kind, at: iso(t.at), what: t.what, qty: num(t.qty), unit: t.unit, org: t.org, people: t.people === null ? null : num(t.people) })),
    gallery: photos.map(photoJson),
  });
}

function csvResponse(name, header, rows) {
  const body = '\ufeff' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin', 'Strict-Transport-Security': 'max-age=31536000', 'Content-Security-Policy': "default-src 'none'",
    },
  });
}
const day = (v) => (v ? iso(v).slice(0, 10) : '');

async function orgCsv(c, [orgId]) {
  const { org } = await orgAccess(c, orgId, ['admin', 'staff', 'member']);
  const fname = `${org.slug}-impact.csv`;
  if (org.kind === 'team') {
    const rows = await c.db().query(`select p.created_at, p.received_at, p.status, p.qty, p.received_qty, n.title, n.unit, o.name as org_name, u.name as donor
      from pledges p join needs n on n.id = p.need_id join orgs o on o.id = p.org_id left join users u on u.id = p.donor_id
      where p.team_id = $1 and p.status in ('pledged', 'received') order by p.created_at limit 5000`, [orgId]);
    return csvResponse(fname, ['Pledged on', 'Received on', 'Status', 'Member', 'Item', 'Pledged', 'Received', 'Unit', 'Organisation'],
      rows.map((r) => [day(r.created_at), day(r.received_at), r.status, r.donor || '', r.title, num(r.qty), num(r.received_qty), r.unit, r.org_name]));
  }
  const [items, food] = await c.db().tx([
    [`select p.received_at, n.title, p.received_qty, n.unit, u.name as donor, t.name as team, p.code from pledges p join needs n on n.id = p.need_id
      left join users u on u.id = p.donor_id left join orgs t on t.id = p.team_id where p.org_id = $1 and p.status = 'received' order by p.received_at limit 5000`, [orgId]],
    [`select k.delivered_at, f.dishes, k.qty, f.unit, k.people_served, f.donor_name, v.name as volunteer from food_pickups k join food_posts f on f.id = k.post_id
      left join users v on v.id = k.volunteer_id where k.org_id = $1 and k.status = 'delivered' order by k.delivered_at limit 5000`, [orgId]],
  ]);
  const rows = [
    ...items.map((r) => [day(r.received_at), 'Items received', r.title, num(r.received_qty), r.unit, '', r.donor || '', r.team || '', r.code]),
    ...food.map((r) => [day(r.delivered_at), 'Food delivered', r.dishes, num(r.qty), r.unit, num(r.people_served), r.donor_name, r.volunteer || '', '']),
  ].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return csvResponse(fname, ['Date', 'Type', 'What', 'Quantity', 'Unit', 'People served', 'From', 'Team or volunteer', 'Pledge code'], rows);
}

async function myCsv(c) {
  const user = await c.auth();
  const [items, food] = await c.db().tx([
    [`select p.created_at, p.received_at, p.status, n.title, p.qty, p.received_qty, n.unit, o.name as org_name, t.name as team, p.code
      from pledges p join needs n on n.id = p.need_id join orgs o on o.id = p.org_id left join orgs t on t.id = p.team_id where p.donor_id = $1 order by p.created_at limit 5000`, [user.id]],
    [`select f.created_at, k.delivered_at, k.status, f.dishes, k.qty, f.unit, k.people_served, o.name as org_name from food_pickups k join food_posts f on f.id = k.post_id
      join orgs o on o.id = k.org_id where f.donor_id = $1 order by f.created_at limit 5000`, [user.id]],
  ]);
  const rows = [
    ...items.map((r) => [day(r.created_at), day(r.received_at), 'Items', r.status, r.title, num(r.qty), num(r.received_qty), r.unit, '', r.org_name, r.team || '', r.code]),
    ...food.map((r) => [day(r.created_at), day(r.delivered_at), 'Food', r.status, r.dishes, num(r.qty), r.status === 'delivered' ? num(r.qty) : 0, r.unit, r.people_served === null ? '' : num(r.people_served), r.org_name, '', '']),
  ].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return csvResponse('my-giving.csv', ['Date', 'Completed on', 'Type', 'Status', 'What', 'Promised', 'Delivered', 'Unit', 'People served', 'Organisation', 'Team', 'Pledge code'], rows);
}

// ---------- public NGO page ----------

async function publicOrgRow(c, slug) {
  if (!/^[a-z0-9-]{3,70}$/.test(slug)) throw notFound('organisation');
  const org = await c.db().one(`select * from orgs where slug = $1 and kind = 'ngo'`, [slug]);
  if (!org) throw notFound('organisation');
  // A demo NGO's page is seen only inside that visitor's own demo, so the demo cannot be used to put a
  // made-up NGO page on this address and send it to people.
  if (org.space !== 'main') {
    const viewer = await c.user();
    if (!viewer || viewer.space !== org.space) throw notFound('organisation');
  }
  if (org.status === 'suspended' || org.status === 'rejected') {
    const user = await c.user();
    const m = user ? await c.db().one('select 1 from members where org_id = $1 and user_id = $2', [org.id, user.id]) : null;
    if (!m) throw notFound('organisation');
  }
  return org;
}

async function publicOrg(c, [slug]) {
  const org = await publicOrgRow(c, slug);
  const needs = await c.db().query(`${NEED_SELECT} where n.org_id = $1 and n.status = 'open' order by n.created_at desc limit 50`, [org.id]);
  const impact = await ngoImpact(c, org.id, { scope: 'public' });
  return json({ org: orgPublic(org), address: org.address, needs: needs.map(needJson), ...impact, url: `${c.env.APP_ORIGIN}/n/${org.slug}` });
}

async function publicOrgQr(c, [slug]) {
  const org = await publicOrgRow(c, slug);
  const svg = qrSvg(`${c.env.APP_ORIGIN}/n/${org.slug}`, '#10201D', '#FFFFFF');
  return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function busyPage(status = 503, wait = 30) {
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Pahunch</title><link rel="stylesheet" href="/css/app.css"></head><body><main class="wrap"><h1>Please try again in a minute</h1>'
    + '<p>We could not load this page just now.</p><p><a class="btn" href="">Try again</a></p></main></body></html>';
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': String(wait), 'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Strict-Transport-Security': 'max-age=31536000',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    },
  });
}

async function ngoPage(c, [slug]) {
  let org = null;
  try {
    org = await publicOrgRow(c, slug);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) return busyPage(); // the database is down, not the page
  }
  if (!org) {
    const nf = await c.env.ASSETS.fetch(new Request(new URL('/404', c.url)));
    return new Response(nf.body, { status: 404, headers: nf.headers });
  }
  const res = await c.env.ASSETS.fetch(new Request(new URL('/ngo', c.url)));
  let html = await res.text();
  const title = `${org.name}${org.space !== 'main' ? ' (demo)' : ''}`;
  const desc = `${org.name}, ${org.area ? org.area + ', ' : ''}${org.city}. See what they need and give exactly that.`;
  // Replacement functions, not strings: a name with "$&" or "$'" in it must be put in as written.
  const fill = { __TITLE__: escapeHtml(title), __DESC__: escapeHtml(desc), __URL__: escapeHtml(`${c.env.APP_ORIGIN}/n/${org.slug}`), __SLUG__: escapeHtml(org.slug) };
  html = html.replace(/__(TITLE|DESC|URL|SLUG)__/g, (m) => fill[m]);
  const headers = new Headers(res.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-cache');
  headers.delete('ETag'); // the page is filled in per NGO, so the template's tag does not describe it
  if (org.space !== 'main' || org.status !== 'verified') headers.set('X-Robots-Tag', 'noindex');
  return new Response(html, { status: 200, headers });
}

// ---------- platform admin ----------

async function adminOnly(c) {
  const user = await c.auth();
  if (!isAdmin(user)) throw notFound('page');
  return user;
}

async function adminOrgs(c) {
  const user = await adminOnly(c);
  const q = c.url.searchParams;
  const status = ['pending', 'verified', 'suspended', 'rejected'].includes(q.get('status')) ? q.get('status') : 'pending';
  const cur = cursorParts(q.get('cursor'));
  const rows = await c.db().query(
    `select o.*, u.name as creator_name, u.email as creator_email, u.phone as creator_phone,
      (select count(*)::int from needs n where n.org_id = o.id) as need_count
     from orgs o left join users u on u.id = o.created_by
     where o.space = $1 and o.kind = 'ngo' and o.status = $2 and ($3::timestamptz is null or (o.created_at, o.id) < ($3::timestamptz, $4))
     order by o.created_at desc, o.id desc limit ${PAGE + 1}`, [user.space, status, cur ? cur.at : null, cur ? cur.id : '']);
  const counts = await c.db().query(`select status, count(*)::int as n from orgs where space = $1 and kind = 'ngo' group by status`, [user.space]);
  return json({
    orgs: rows.slice(0, PAGE).map((r) => ({ ...orgFull(r), creator: { name: r.creator_name || '', email: r.creator_email || '', phone: r.creator_phone || '' }, needCount: num(r.need_count) })),
    cursor: nextCursor(rows),
    counts: Object.fromEntries(counts.map((r) => [r.status, num(r.n)])),
  });
}

async function adminAction(c, [orgId, action]) {
  const user = await adminOnly(c);
  if (!RE.org.test(orgId)) throw notFound('organisation');
  const b = await c.body();
  const note = text(b.note, 'note', { max: 300, lines: true });
  if ((action === 'reject' || action === 'suspend') && !note) throw new ApiError(400, 'invalid', 'Write a short reason. The NGO will see it.', { field: 'note', reason: 'required' });
  const next = { verify: 'verified', reject: 'rejected', suspend: 'suspended', reinstate: 'verified' }[action];
  const from = { verify: ['pending', 'rejected'], reject: ['pending'], suspend: ['verified', 'pending'], reinstate: ['suspended'] }[action];
  const row = await c.db().one(
    `update orgs set status = $3, review_note = $4, reviewed_at = now() where id = $1 and space = $2 and kind = 'ngo' and status in (select jsonb_array_elements_text($5::jsonb)) returning *`,
    [orgId, user.space, next, note, from]);
  if (!row) {
    const now = await c.db().one(`select * from orgs where id = $1 and space = $2 and kind = 'ngo'`, [orgId, user.space]);
    if (!now) throw notFound('organisation');
    if (now.status === next) return json({ org: orgFull(now), already: true }); // a second tap
    throw conflict('wrong_state', 'This organisation has changed. Refresh the list and try again.');
  }
  if (next === 'suspended' || next === 'rejected') {
    // Donors who promised items but have not sent them yet are asked to hold them.
    c.after((async () => {
      const told = await c.db().query(
        `insert into inbox (user_id, kind, params, link)
         select distinct on (p.donor_id, p.need_id) p.donor_id, 'pledge_org_paused', jsonb_build_object('org', $2::text, 'item', n.title), '#/pledge/' || p.id
         from pledges p join needs n on n.id = p.need_id where p.org_id = $1 and p.status = 'pledged' and p.donor_id is not null
         returning user_id`, [orgId, row.name]);
      c.publish([...new Set(told.map((r) => 'u:' + r.user_id))], { t: 'inbox' });
    })());
  }
  if (next === 'suspended') {
    // Open food claims of a suspended NGO are released so the food can still reach someone.
    const rel = await c.db().query(
      `with x as (update food_pickups set status = 'cancelled' where org_id = $1 and status in ('claimed', 'on_way') returning post_id, qty)
       update food_posts p set remaining = least(p.qty, p.remaining + x.qty) from x where p.id = x.post_id and p.status = 'open' returning p.id, p.city_slug`, [orgId]);
    for (const r of rel) c.publish([`c:${row.space}:${r.city_slug}`], { t: 'food', id: r.id });
  }
  notifyOrg(c, user.id, orgId, ['admin', 'staff'], 'org_' + next, { org: row.name, note }, `#/org/${orgId}/settings`);
  c.publish(['o:' + orgId, 'p:' + orgId], { t: 'org', id: orgId });
  return json({ org: orgFull(row) });
}

// ---------- inbox ----------

async function inbox(c) {
  const user = await c.auth();
  const before = Number(c.url.searchParams.get('before') || 0);
  const rows = await c.db().query(`select id, kind, params, link, read_at, created_at from inbox where user_id = $1 and ($2::bigint = 0 or id < $2::bigint) order by id desc limit 31`,
    [user.id, Number.isSafeInteger(before) && before > 0 ? before : 0]);
  return json({
    items: rows.slice(0, 30).map((r) => ({ id: num(r.id), kind: r.kind, params: r.params || {}, link: r.link, read: Boolean(r.read_at), createdAt: iso(r.created_at) })),
    before: rows.length > 30 ? num(rows[29].id) : null,
  });
}

// ---------- push ----------

async function pushKey(c) {
  return json({ key: await vapidPublicKey(c.env) });
}

async function pushSubscribe(c) {
  const user = await c.auth();
  const s = await c.session();
  const b = await c.body();
  const endpoint = b.endpoint;
  const keys = b.keys && typeof b.keys === 'object' ? b.keys : {};
  if (!pushEndpointOk(endpoint)) throw badInput('endpoint', 'url');
  if (!pushKeysOk(keys.p256dh, keys.auth)) throw badInput('keys', 'type');
  if (!c.env.VAPID_PRIVATE_JWK) throw new ApiError(503, 'push_off', 'Notifications are not switched on yet.');
  await c.limit([[bucket(user, 'push'), 86400, 30]]);
  // One row per browser: a browser that signs in as someone else moves its row to that person.
  await c.db().tx([
    [`insert into push_subs (id, user_id, session_hash, endpoint, p256dh, auth) values ($1, $2, $3, $4, $5, $6)
      on conflict (endpoint) do update set user_id = excluded.user_id, session_hash = excluded.session_hash, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now()`,
    [randomId('w'), user.id, s.hash, endpoint, keys.p256dh, keys.auth]],
    ['delete from push_subs where user_id = $1 and id not in (select id from push_subs where user_id = $1 order by created_at desc limit 10)', [user.id]],
  ]);
  return json({ ok: true });
}

async function pushUnsubscribe(c) {
  const user = await c.auth();
  const b = await c.body();
  if (typeof b.endpoint !== 'string' || b.endpoint.length > 1000) throw badInput('endpoint', 'url');
  await c.db().query('delete from push_subs where endpoint = $1 and user_id = $2', [b.endpoint, user.id]);
  return json({ ok: true });
}

// The service worker asks this after a push wakes it, and shows the newest unread message.
async function pushLatest(c) {
  const user = await c.auth();
  const [rows, unread] = await c.db().tx([
    ['select id, kind, params, link, created_at from inbox where user_id = $1 and read_at is null order by id desc limit 1', [user.id]],
    ['select count(*)::int as n from inbox where user_id = $1 and read_at is null', [user.id]],
  ]);
  const r = rows[0];
  return json({ item: r ? { id: num(r.id), kind: r.kind, params: r.params || {}, link: r.link, createdAt: iso(r.created_at) } : null, unread: num(unread[0] && unread[0].n), lang: user.lang });
}

async function inboxRead(c) {
  const user = await c.auth();
  await c.db().query('update inbox set read_at = now() where user_id = $1 and read_at is null', [user.id]);
  c.publish(['u:' + user.id], { t: 'inbox' });
  return json({ ok: true });
}

// ---------- AI ----------

async function aiNeed(c) {
  const user = await c.auth();
  const b = await c.body();
  // The sentence goes to the model between <<< and >>>; those marks are taken out of it first so the
  // text cannot pretend to end early and add its own instructions.
  const sentence = text(String(b.text ?? '').replace(/<{3,}|>{3,}/g, ' '), 'text', { min: 3, max: 300 });
  const limits = [[bucket(user, 'ai'), 86400, isDemo(user) ? 5 : 20], ['ai:all', 86400, 1200]];
  limits.push(['ai:ip:' + await c.ipKey(), 86400, 40]); // demo visitors too, so new demos do not reset it
  await c.limit(limits);
  const out = await parseNeed(c.env, sentence);
  return json(out);
}

// ---------- demo ----------

async function wipeOldDemos(c) {
  const rows = await c.db().query(`delete from spaces where id in (select id from spaces where kind = 'demo' and created_at < now() - interval '${DEMO_HOURS} hours' order by created_at limit 10) returning id`);
  for (const r of rows) c.after(vaultStub(c, 'v:' + r.id).fetch('https://vault/wipe', { method: 'POST' }));
}

async function demoStart(c) {
  const b = await c.body();
  const role = oneOf(b.role, 'role', DEMO_ROLES, 'ngo');
  const lang = oneOf(b.lang, 'lang', LANGS, 'en');
  await c.limit([['demo:ip:' + await c.ipKey(), 86400, 60], ['demo:all', 86400, 3000]]);
  c.after(wipeOldDemos(c));
  const n = cookieNames(c.env);
  const current = await c.user();
  const space = randomId('d');
  const seed = seedDemo(space, lang);
  await c.db().tx([
    [`insert into spaces (id, kind, ip_key) values ($1, 'demo', $2)`, [space, await c.ipKey()]],
    ...seed.statements,
  ]);
  // A real account stays signed in underneath: "Leave demo" brings it back.
  if (current && !isDemo(current)) {
    const token = getCookie(c.request, n.sid);
    c.cookies.push(cookie(c.env, n.home, token, SESSION_DAYS * 86400));
  } else if (current) {
    const s = await c.session();
    c.after(c.db().query('delete from spaces where id = $1 and kind = $2', [current.space, 'demo']));
    c.after(c.db().query('delete from sessions where id_hash = $1', [s.hash]));
  }
  await createSession(c, seed.users[role], 1);
  wakeClockAt(c, Date.now() + 60000); // the sample space has a food window that closes soon
  return json({ ok: true, role }, 201);
}

async function demoAs(c) {
  const user = await c.auth();
  if (!isDemo(user)) throw forbidden('This only works in the demo.');
  const b = await c.body();
  const role = oneOf(b.role, 'role', DEMO_ROLES);
  const target = await c.db().one('select id from users where space = $1 and demo_role = $2', [user.space, role]);
  if (!target) throw notFound('demo person');
  const s = await c.session();
  await c.db().query('delete from sessions where id_hash = $1', [s.hash]);
  await createSession(c, target.id, 1);
  return json({ ok: true, role });
}

async function demoLeave(c) {
  const user = await c.user();
  const n = cookieNames(c.env);
  if (user && isDemo(user)) {
    await c.db().query(`delete from spaces where id = $1 and kind = 'demo'`, [user.space]);
    c.after(vaultStub(c, 'v:' + user.space).fetch('https://vault/wipe', { method: 'POST' }));
  }
  const home = getCookie(c.request, n.home);
  if (home && TOKEN_RE.test(home)) c.cookies.push(cookie(c.env, n.sid, home, SESSION_DAYS * 86400));
  else c.cookies.push(cookie(c.env, n.sid, '', 0));
  c.cookies.push(cookie(c.env, n.home, '', 0));
  return json({ ok: true, restored: Boolean(home) });
}

// ---------- live updates ----------

const WS_PASS = ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol', 'origin', 'user-agent'];

async function live(c) {
  if (c.request.headers.get('upgrade') !== 'websocket') throw new ApiError(426, 'upgrade', 'This address is for live updates.');
  const origin = c.request.headers.get('origin');
  if (origin && origin !== c.env.APP_ORIGIN) throw forbidden();
  const user = await c.user();
  const space = user ? user.space : 'main';
  const tags = [];
  if (user) {
    tags.push('u:' + user.id);
    const orgs = await c.db().query('select o.id, o.city_slug, o.kind from members m join orgs o on o.id = m.org_id where m.user_id = $1 limit 5', [user.id]);
    for (const o of orgs) {
      tags.push('o:' + o.id);
      if (o.kind === 'ngo') tags.push(`c:${space}:${o.city_slug}`);
    }
    if (user.city_slug) tags.push(`c:${space}:${user.city_slug}`);
  }
  const city = citySlug(c.url.searchParams.get('city') || '');
  if (city) tags.push(`c:${space}:${city}`);
  const org = c.url.searchParams.get('org') || '';
  if (RE.org.test(org)) tags.push('p:' + org);
  if (!user) tags.push('i:' + await c.ipKey()); // signed-out connections are capped per address in the Hub
  const h = new Headers();
  for (const k of WS_PASS) {
    const v = c.request.headers.get(k);
    if (v) h.set(k, v.slice(0, 400));
  }
  h.set('x-tags', encodeURIComponent(JSON.stringify([...new Set(tags)].slice(0, 10))));
  const stub = c.env.HUB.get(c.env.HUB.idFromName('hub'));
  return stub.fetch('https://hub/ws', { headers: h });
}

// ---------- routing ----------

const S = '([a-z0-9]+)';
const ROUTES = [
  ['POST', '/api/auth/signup', signup],
  ['POST', '/api/auth/signin', signin],
  ['POST', '/api/auth/signout', signout],
  ['POST', '/api/auth/reset', resetPassword],
  ['POST', '/api/auth/password', changePassword],
  ['POST', '/api/auth/recovery', newRecovery],
  ['POST', '/api/auth/signout-others', signoutOthers],
  ['POST', '/api/me/delete', deleteMe],
  ['GET', '/api/me', me],
  ['PATCH', '/api/me', updateMe],
  ['GET', '/api/me/pledges', myPledges],
  ['GET', '/api/me/impact', myImpact],
  ['GET', '/api/me/export.csv', myCsv],
  ['GET', '/api/me/tasks', myTasks],
  ['GET', '/api/me/food', myFood],
  ['POST', '/api/orgs', createOrg],
  ['GET', `/api/orgs/${S}`, getOrg],
  ['PATCH', `/api/orgs/${S}`, updateOrg],
  ['GET', `/api/orgs/${S}/members`, listMembers],
  ['PATCH', `/api/orgs/${S}/members/${S}`, updateMember],
  ['DELETE', `/api/orgs/${S}/members/${S}`, removeMember],
  ['POST', `/api/orgs/${S}/leave`, leaveOrg],
  ['GET', `/api/orgs/${S}/me`, getMyMembership],
  ['PATCH', `/api/orgs/${S}/me`, updateMyMembership],
  ['POST', `/api/orgs/${S}/invites`, createInvite],
  ['GET', `/api/orgs/${S}/invites`, listInvites],
  ['DELETE', `/api/orgs/${S}/invites/${S}`, revokeInvite],
  ['GET', `/api/orgs/${S}/needs`, orgNeeds],
  ['POST', `/api/orgs/${S}/needs`, createNeed],
  ['GET', `/api/orgs/${S}/pledges`, orgPledges],
  ['GET', `/api/orgs/${S}/food`, orgFood],
  ['GET', `/api/orgs/${S}/impact`, orgImpact],
  ['GET', `/api/orgs/${S}/export.csv`, orgCsv],
  ['GET', '/api/invites/([A-Za-z0-9_-]+)', previewInvite],
  ['POST', '/api/invites/([A-Za-z0-9_-]+)/accept', acceptInvite],
  ['GET', '/api/needs', browseNeeds],
  ['GET', '/api/cities', cities],
  ['GET', `/api/needs/${S}`, getNeed],
  ['PATCH', `/api/needs/${S}`, updateNeed],
  ['POST', `/api/needs/${S}/close`, closeNeed],
  ['POST', `/api/needs/${S}/reopen`, reopenNeed],
  ['POST', `/api/needs/${S}/pledges`, createPledge],
  ['GET', `/api/pledges/${S}`, getPledge],
  ['POST', `/api/pledges/${S}/cancel`, cancelPledge],
  ['POST', `/api/pledges/${S}/receive`, receivePledge],
  ['POST', `/api/pledges/${S}/not-received`, notReceived],
  ['POST', '/api/photos', uploadPhoto],
  ['GET', `/api/photos/${S}`, getPhoto],
  ['PATCH', `/api/photos/${S}`, updatePhoto],
  ['DELETE', `/api/photos/${S}`, deletePhoto],
  ['POST', '/api/food', createFood],
  ['GET', `/api/food/${S}`, getFood],
  ['POST', `/api/food/${S}/cancel`, cancelFood],
  ['POST', `/api/food/${S}/claim`, claimFood],
  ['POST', `/api/pickups/${S}/accept`, acceptPickup],
  ['POST', `/api/pickups/${S}/release`, releasePickup],
  ['POST', `/api/pickups/${S}/cancel`, cancelPickup],
  ['POST', `/api/pickups/${S}/picked`, pickedUp],
  ['POST', `/api/pickups/${S}/delivered`, delivered],
  ['GET', '/api/public/orgs/([a-z0-9-]+)', publicOrg],
  ['GET', '/api/public/orgs/([a-z0-9-]+)/qr.svg', publicOrgQr],
  ['GET', '/api/admin/orgs', adminOrgs],
  ['POST', `/api/admin/orgs/${S}/(verify|reject|suspend|reinstate)`, adminAction],
  ['GET', '/api/inbox', inbox],
  ['GET', '/api/push/key', pushKey],
  ['POST', '/api/push/subscribe', pushSubscribe],
  ['POST', '/api/push/unsubscribe', pushUnsubscribe],
  ['GET', '/api/push/latest', pushLatest],
  ['POST', '/api/inbox/read', inboxRead],
  ['POST', '/api/ai/need', aiNeed],
  ['POST', '/api/demo/start', demoStart],
  ['POST', '/api/demo/as', demoAs],
  ['POST', '/api/demo/leave', demoLeave],
  ['GET', '/api/live', live],
].map(([method, path, fn]) => [method, new RegExp('^' + path + '$'), fn]);

function errorResponse(err) {
  if (err instanceof ApiError) return json({ error: { code: err.code, message: err.message, ...err.extra } }, err.status);
  if (err instanceof DbError) {
    if (err.code === '23505') return json({ error: { code: 'duplicate', message: 'This was already saved.' } }, 409);
    if (err.code === '23514') return json({ error: { code: 'conflict', message: 'Those numbers do not add up. Refresh and try again.' } }, 409);
    console.error('db error', err.status, err.code, isTransient(err) ? 'transient' : 'fatal', err.message.slice(0, 300));
    return json({ error: { code: 'busy', message: 'We could not reach the server. Please try again.', wait: 5 } }, 503, { 'Retry-After': '5' });
  }
  console.error('unexpected', err && (err.stack || err.message));
  return json({ error: { code: 'server', message: 'Something went wrong on our side. Please try again.' } }, 500);
}

export default {
  async fetch(request, env, exec) {
    const c = new Ctx(request, env, exec);
    const path = c.url.pathname;
    try {
      const ngo = path.match(/^\/n\/([a-z0-9-]{3,70})\/?$/);
      if (ngo && request.method === 'GET') {
        // Each NGO page reads the database, so it shares the per-address flood guard with the API.
        try {
          await flood(c);
        } catch (err) {
          if (err instanceof ApiError && err.status === 429) return busyPage(429, err.extra.wait || 60);
          throw err;
        }
        return await ngoPage(c, [ngo[1]]);
      }
      if (path === '/app' && request.method === 'GET') return env.ASSETS.fetch(new Request(new URL('/app', c.url), request));
      if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
      await flood(c);
      housekeeping(c);
      const method = request.method === 'HEAD' ? 'GET' : request.method;
      if (method !== 'GET') {
        // Mutations only from our own pages: the custom header forces a CORS preflight that we never allow.
        const site = request.headers.get('sec-fetch-site');
        const origin = request.headers.get('origin');
        if (request.headers.get('x-pahunch') !== '1' || (site && site !== 'same-origin' && site !== 'none') || (origin && origin !== env.APP_ORIGIN)) {
          throw forbidden('This request did not come from Pahunch.');
        }
      }
      let res = null;
      let pathMatched = false;
      for (const [m, re, fn] of ROUTES) {
        const match = path.match(re);
        if (!match) continue;
        pathMatched = true;
        if (m !== method) continue;
        res = await fn(c, match.slice(1));
        break;
      }
      if (!res) throw pathMatched ? new ApiError(405, 'method', 'Not allowed.') : notFound('page');
      if (c.cookies.length && res.status !== 101) {
        res = new Response(res.body, res);
        for (const ck of c.cookies) res.headers.append('Set-Cookie', ck);
      }
      return res;
    } catch (err) {
      const res = errorResponse(err);
      for (const ck of c.cookies) res.headers.append('Set-Cookie', ck);
      return res;
    }
  },
};
