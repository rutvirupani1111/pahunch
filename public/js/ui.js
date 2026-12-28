// Shared by every page: safe element builder, icons, language, number and time formats, and the API call.
(function () {
  'use strict';

  // ---------- language ----------
  const LANGS = ['en', 'hi', 'gu'];
  let lang = 'en';
  try {
    const saved = localStorage.getItem('pa_lang');
    if (LANGS.includes(saved)) lang = saved;
    else if (/^hi/i.test(navigator.language)) lang = 'hi';
    else if (/^gu/i.test(navigator.language)) lang = 'gu';
  } catch { /* storage blocked */ }

  // A key with a "_1" twin uses it when the count is exactly one ("1 pickup", not "1 pickups").
  function t(key, params) {
    const dict = window.PA_I18N || {};
    if (params && params.n !== undefined && String(params.n) === '1' && dict[key + '_1']) key = key + '_1';
    const row = dict[key];
    let s = row ? (row[LANGS.indexOf(lang)] || row[0]) : key;
    if (params) s = s.replace(/\{(\w+)\}/g, (m, k) => (params[k] === undefined || params[k] === null ? '' : String(params[k])));
    return s;
  }
  function setLang(next) {
    if (!LANGS.includes(next)) return;
    lang = next;
    try { localStorage.setItem('pa_lang', next); } catch { /* ignore */ }
    document.documentElement.lang = next === 'en' ? 'en-IN' : next;
  }
  const locale = () => (lang === 'hi' ? 'hi-IN' : lang === 'gu' ? 'gu-IN' : 'en-IN');
  document.documentElement.lang = lang === 'en' ? 'en-IN' : lang;

  // ---------- element builder (text is always text, never HTML) ----------
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    add(el, children);
    return el;
  }
  function add(el, children) {
    for (const ch of children) {
      if (ch === null || ch === undefined || ch === false) continue;
      if (Array.isArray(ch)) add(el, ch);
      else if (ch instanceof Node) el.appendChild(ch);
      else el.appendChild(document.createTextNode(String(ch)));
    }
  }

  // ---------- icons (24px line icons, drawn for Pahunch) ----------
  const ICONS = {
    home: 'M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z',
    box: 'M4 8 12 4l8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
    bowl: 'M3 11h18a9 9 0 0 1-18 0zM8 8c0-2 2-2 2-4M12 8c0-2 2-2 2-4M7 20h10',
    chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    menu: 'M4 7h16M4 12h16M4 17h16',
    bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
    users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20a7 7 0 0 1 14 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 13.5a6 6 0 0 1 4 6.5',
    check: 'M5 12.5 10 17 19 7',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
    pin: 'M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    bike: 'M6 18a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 18a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15l4-7h4l4 7M9 8h3M14 8l-1-3h3',
    camera: 'M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    share: 'M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4',
    print: 'M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z',
    download: 'M12 3v12M7 10l5 5 5-5M4 21h16',
    plus: 'M12 5v14M5 12h14',
    x: 'M6 6l12 12M18 6 6 18',
    chev: 'M9 6l6 6-6 6',
    back: 'M15 6l-6 6 6 6',
    shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM8.5 12l2.5 2.5 4.5-5',
    alert: 'M12 3 2 20h20zM12 10v4M12 17v.5',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
    phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z',
    map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
    truck: 'M3 6h11v10H3zM14 9h4l3 3v4h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    out: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l4-4-4-4M14 12H4',
    qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2',
    wifi: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5v.5',
    heart: 'M12 20s-8-4.5-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5C20 15.5 12 20 12 20z',
  };
  function icon(name, cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', ICONS[name] || ICONS.box);
    svg.appendChild(p);
    return svg;
  }

  // ---------- formats ----------
  const fmtNum = (n) => new Intl.NumberFormat('en-IN').format(Number(n) || 0);
  function fmtDate(iso, withYear) {
    if (!iso) return '';
    const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
    const opts = { day: 'numeric', month: 'short' };
    if (withYear || d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(locale(), opts);
  }
  function fmtTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  }
  function fmtWhen(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const today = new Date();
    const y = new Date(today.getTime() - 86400000);
    if (d.toDateString() === today.toDateString()) return t('today_at', { time: fmtTime(iso) });
    if (d.toDateString() === y.toDateString()) return t('yesterday_at', { time: fmtTime(iso) });
    return fmtDate(iso) + ', ' + fmtTime(iso);
  }
  function fmtAgo(iso) {
    if (!iso) return '';
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return t('just_now');
    const m = Math.round(s / 60);
    if (m < 60) return t('min_ago', { n: m });
    const hr = Math.round(m / 60);
    if (hr < 24) return t('hr_ago', { n: hr });
    return fmtDate(iso);
  }
  // "1 h 20 min" until a moment, or null once it has passed.
  function fmtLeft(iso) {
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return null;
    const m = Math.ceil(ms / 60000);
    if (m < 60) return t('dur_min', { m });
    return m % 60 ? t('dur_hm', { h: Math.floor(m / 60), m: m % 60 }) : t('dur_h', { h: m / 60 });
  }

  // ---------- API ----------
  class ApiErr extends Error {
    constructor(status, data) {
      super((data && data.message) || 'error');
      this.status = status;
      this.code = (data && data.code) || 'error';
      this.data = data || {};
    }
  }
  async function api(method, path, body, opts = {}) {
    const headers = { 'X-Pahunch': '1' };
    let payload;
    if (body instanceof Blob) { payload = body; headers['Content-Type'] = body.type; }
    else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    let res;
    try {
      res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin', signal: opts.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      throw new ApiErr(0, { code: 'offline', message: t('err_offline') });
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) throw new ApiErr(res.status, (data && data.error) || { code: 'server', message: t('err_server') });
    return data;
  }
  // A message for people, in their language when we know the reason.
  function errText(err) {
    if (!err) return t('err_server');
    const key = 'e_' + err.code;
    const known = window.PA_I18N && window.PA_I18N[key];
    if (known) return t(key, err.data || {});
    if (err.code === 'invalid' && err.data && err.data.reason) {
      const r = 'v_' + err.data.reason;
      if (window.PA_I18N && window.PA_I18N[r]) return t(r, { field: t('f_' + err.data.field), min: typeof err.data.min === 'number' ? fmtNum(err.data.min) : err.data.min, max: typeof err.data.max === 'number' ? fmtNum(err.data.max) : err.data.max });
    }
    if (err.status === 0) return t('err_offline');
    return (lang === 'en' && err.message) ? err.message : (err.message || t('err_server'));
  }

  // ---------- small UI pieces ----------
  let toastTimer = null;
  function toast(msg, kind) {
    let el = document.getElementById('toast');
    if (!el) {
      el = h('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' });
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, kind === 'bad' ? 6000 : 3500);
  }

  function langSwitch(onChange) {
    const wrap = h('div', { class: 'langs', role: 'group', 'aria-label': t('language') });
    for (const [code, label] of [['en', 'EN'], ['hi', 'हिं'], ['gu', 'ગુ']]) {
      wrap.appendChild(h('button', {
        type: 'button', class: 'lang' + (lang === code ? ' on' : ''), lang: code === 'en' ? 'en' : code, 'aria-pressed': lang === code ? 'true' : 'false',
        'aria-label': { en: 'English', hi: 'हिंदी', gu: 'ગુજરાતી' }[code],
        onclick: () => { if (lang !== code) { setLang(code); onChange(code); } },
      }, label));
    }
    return wrap;
  }

  function waLink(textMsg) { return 'https://wa.me/?text=' + encodeURIComponent(textMsg); }

  window.PA = { t, setLang, getLang: () => lang, locale, h, icon, fmtNum, fmtDate, fmtTime, fmtWhen, fmtAgo, fmtLeft, api, ApiErr, errText, toast, langSwitch, waLink };
})();
