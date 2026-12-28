// Small helpers shared by the Worker and the Durable Objects. No dependencies.

export const APP_VERSION = '1.1.0';
export const LANGS = ['en', 'hi', 'gu'];

const enc = new TextEncoder();

// ---------- ids and tokens ----------

const B32 = 'abcdefghjkmnpqrstuvwxyz23456789'; // 31 symbols with no 0/o, 1/l/i look-alikes

export function randomId(prefix, length = 15) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = prefix;
  for (let i = 0; i < length; i++) out += B32[bytes[i] % B32.length];
  return out;
}

export function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

// Short code a donor reads out at the drop-off desk, like 7KQ3-M2. No 0/O or 1/I look-alikes.
export function pledgeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let s = '';
  for (let i = 0; i < 6; i++) {
    s += alphabet[bytes[i] % 32];
    if (i === 3) s += '-';
  }
  return s;
}

// Recovery code: 16 letters and digits in 4 groups, about 79 bits.
export function recoveryCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = '';
  for (let i = 0; i < 16; i++) {
    s += alphabet[bytes[i] % 32];
    if (i % 4 === 3 && i < 15) s += '-';
  }
  return s;
}

export function normaliseRecovery(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').slice(0, 32);
}

export function b64url(bytes) {
  let s = '';
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256hex(value) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmac(key, value) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(value));
  return b64url(new Uint8Array(sig)).slice(0, 22);
}

export function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- text validation ----------

// Control characters and bidi overrides are removed. ZWJ and ZWNJ stay: Hindi and Gujarati need them.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export function charCount(s) {
  let n = 0;
  for (const _ of s) n++; // code points, so a Hindi letter with a matra counts as written
  return n;
}

// Returns the cleaned string, or throws a 400 with the field name and limits.
export function text(value, field, { min = 0, max, lines = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value === 'number') value = String(value);
  if (typeof value !== 'string') throw badInput(field, 'type');
  let s = value.normalize('NFC').replace(CONTROL, '').replace(/\r\n?/g, '\n');
  s = lines ? s.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  s = s.trim();
  // Text made only of invisible joiners or spaces counts as empty.
  if (!/[^\s\u200B-\u200D\u2060\u00AD\u034F]/.test(s)) s = '';
  const n = charCount(s);
  if (n < min) throw badInput(field, min <= 1 ? 'required' : 'short', { min, max });
  if (max !== undefined && n > max) throw badInput(field, 'long', { min, max });
  return s;
}

export function oneOf(value, field, list, fallback) {
  if ((value === undefined || value === null || value === '') && fallback !== undefined) return fallback;
  if (!list.includes(value)) throw badInput(field, 'choice');
  return value;
}

export function int(value, field, min, max) {
  const n = typeof value === 'number' ? value : (typeof value === 'string' && /^-?\d{1,7}$/.test(value.trim()) ? Number(value.trim()) : NaN);
  if (!Number.isInteger(n) || n < min || n > max) throw badInput(field, 'number', { min, max });
  return n;
}

export function bool(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 'true' || value === '1' || value === 1;
}

export function email(value) {
  const s = text(value, 'email', { min: 3, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw badInput('email', 'email');
  return s;
}

export function password(value, field = 'password') {
  if (typeof value !== 'string' || !value) throw badInput(field, 'required');
  const n = charCount(value);
  if (n < 8) throw badInput(field, 'short', { min: 8 });
  if (n > 200) throw badInput(field, 'long', { max: 200 });
  return value;
}

// Indian mobile or landline, kept as typed digits with an optional leading +.
export function phone(value, field = 'phone', required = false) {
  const raw = text(value, field, { max: 20 });
  if (!raw) {
    if (required) throw badInput(field, 'required');
    return '';
  }
  const s = raw.replace(/[\s().-]/g, '');
  if (!/^\+?\d{8,15}$/.test(s)) throw badInput(field, 'phone');
  return s;
}

export function httpsUrl(value, field = 'link') {
  const s = text(value, field, { max: 500 });
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { throw badInput(field, 'url'); }
  if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password) throw badInput(field, 'url');
  return u.toString();
}

export function ymd(value, field = 'date') {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw badInput(field, 'date');
  const d = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw badInput(field, 'date');
  return value;
}

export function isoTime(value, field) {
  if (typeof value !== 'string' || value.length > 40) throw badInput(field, 'time');
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw badInput(field, 'time');
  return d;
}

export function coord(value, field, limit) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > limit) throw badInput(field, 'type');
  return Math.round(n * 10000) / 10000; // about 11 m, enough for "how far"
}

// "Navi Mumbai " and "navi  mumbai" are the same city for filters.
export function citySlug(city) {
  return String(city || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

// Address-style slug for public NGO pages. Non-Latin names fall back to a random part only.
export function slugify(name) {
  const base = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return base;
}

export function distanceKm(aLat, aLng, bLat, bLng) {
  if ([aLat, aLng, bLat, bLng].some((v) => v === null || v === undefined || v === '')) return null;
  const R = 6371;
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 10) / 10;
}

// ---------- errors ----------

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const FIELD_MESSAGES = {
  required: (f) => `Please fill in ${f}.`,
  short: (f, x) => `${f} needs at least ${x.min} characters.`,
  long: (f, x) => `${f} can have up to ${x.max} characters.`,
  type: (f) => `${f} is not in the right form.`,
  choice: (f) => `Pick one of the options for ${f}.`,
  number: (f, x) => `${f} must be a whole number from ${x.min} to ${x.max}.`,
  email: () => 'Enter a full email address, like name@example.com.',
  phone: () => 'Enter a phone number with 10 digits, like 98200 12345.',
  url: () => 'Enter a full web link that starts with https://',
  time: () => 'Enter a real time.',
  date: () => 'Enter a real date.',
};

export function badInput(field, reason, limits = {}) {
  const msg = (FIELD_MESSAGES[reason] || FIELD_MESSAGES.type)(field, limits);
  return new ApiError(400, 'invalid', msg, { field, reason, ...limits });
}

export function deviceLabel(ua) {
  ua = String(ua || '');
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'Tablet';
  if (/iPhone|Android.*Mobile/i.test(ua)) return 'Phone';
  if (/Windows|Macintosh|Linux|CrOS/i.test(ua)) return 'Computer';
  return 'Browser';
}

// CSV cell that a spreadsheet never runs as a formula.
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
