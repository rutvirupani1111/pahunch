// Browser push notifications with VAPID (free, no provider account). A push carries no data: it only
// wakes the phone's service worker, which then asks GET /api/push/latest for the newest unread message
// through the normal signed-in API. So nothing private ever passes through the browser vendor's push
// service, and no payload encryption is needed.
import { b64url } from './util.js';

// Pushes go only to the browser vendors' own push services. Any other address is refused, so a
// subscription can never make this server send requests to a place someone chose.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/,
];

export function pushEndpointOk(value) {
  if (typeof value !== 'string' || value.length > 1000) return false;
  let u;
  try { u = new URL(value); } catch { return false; }
  return u.protocol === 'https:' && !u.port && !u.username && !u.password && PUSH_HOSTS.some((re) => re.test(u.hostname));
}

// A browser key is 65 bytes (uncompressed P-256 point) and the auth secret 16 bytes, both base64url.
export function pushKeysOk(p256dh, auth) {
  return typeof p256dh === 'string' && /^[A-Za-z0-9_-]{86,88}$/.test(p256dh) && typeof auth === 'string' && /^[A-Za-z0-9_-]{21,24}$/.test(auth);
}

let keyCache = null;
async function vapid(env) {
  if (!env.VAPID_PRIVATE_JWK) return null;
  if (keyCache && keyCache.raw === env.VAPID_PRIVATE_JWK) return keyCache;
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: jwk.d, x: jwk.x, y: jwk.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
  const pub = new Uint8Array(65);
  pub[0] = 4;
  pub.set(fromB64(jwk.x), 1);
  pub.set(fromB64(jwk.y), 33);
  keyCache = { raw: env.VAPID_PRIVATE_JWK, key, publicKey: b64url(pub), jwts: new Map() };
  return keyCache;
}

export async function vapidPublicKey(env) {
  try { const v = await vapid(env); return v ? v.publicKey : null; } catch { return null; }
}

async function authHeader(env, v, endpoint) {
  const aud = new URL(endpoint).origin;
  const hit = v.jwts.get(aud);
  if (hit && hit.exp - Date.now() / 1000 > 3600) return hit.header;
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp, sub: env.APP_ORIGIN })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, new TextEncoder().encode(unsigned));
  const header = `vapid t=${unsigned}.${b64url(new Uint8Array(sig))}, k=${v.publicKey}`;
  v.jwts.set(aud, { exp, header });
  return header;
}

// Wakes each subscribed device of these people. Returns the subscription ids the push service says are
// gone, so the caller can delete them. Never throws.
export async function sendPushes(env, subs, { urgent = false } = {}) {
  const gone = [];
  let v;
  try { v = await vapid(env); } catch { return gone; }
  if (!v) return gone;
  await Promise.all(subs.slice(0, 50).map(async (s) => {
    if (!pushEndpointOk(s.endpoint)) { gone.push(s.id); return; }
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: { Authorization: await authHeader(env, v, s.endpoint), TTL: '3600', Urgency: urgent ? 'high' : 'normal', 'Content-Length': '0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 404 || res.status === 410) gone.push(s.id);
    } catch { /* the push service is slow or down: try again with the next message */ }
  }));
  return gone;
}
