// Pahunch app: one page, hash routes, no framework. Every screen loads its data through the API and
// renders it with PA.h, which only ever creates text nodes, so nothing a person types can run as code.
(function () {
  'use strict';
  const { t, h, icon, api, errText, toast, fmtNum, fmtDate, fmtTime, fmtWhen, fmtAgo, fmtLeft, waLink } = PA;

  const S = { me: null, orgs: [], unread: 0, regions: [], routeToken: 0, ws: null, wsTry: 0, online: navigator.onLine };
  const CATEGORIES = ['education', 'clothing', 'ration', 'hygiene', 'health', 'bedding', 'kitchen', 'furniture', 'other'];
  const NGO_TYPES = ['trust', 'society', 'section8', 'school', 'govt', 'other'];
  const TEAM_TYPES = ['company', 'society', 'college', 'group'];
  const ORIGIN = location.origin;

  // ---------- helpers ----------
  const first = (name) => String(name || '').trim().split(/\s+/)[0] || '';
  const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
  const isStaff = (o) => o && (o.role === 'admin' || o.role === 'staff');
  const ngos = (roles) => S.orgs.filter((o) => o.kind === 'ngo' && (!roles || roles.includes(o.role)));
  const teams = () => S.orgs.filter((o) => o.kind === 'team');
  const unitWord = (u, n) => (u === 'kg' ? t('kg') : u === 'plates' ? t(n === 1 ? 'plate' : 'plates') : u);
  const citySlug = (c) => String(c || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');

  function pickOrg(list) {
    let id = '';
    try { id = localStorage.getItem('pa_org') || ''; } catch { /* ignore */ }
    return list.find((o) => o.id === id) || list[0] || null;
  }
  function rememberOrg(id) { try { localStorage.setItem('pa_org', id); } catch { /* ignore */ } }

  function pageHead(title, sub, actions) {
    return h('div', { class: 'pagehead' }, h('div', { class: 'grow' }, h('h1', {}, title), sub ? h('p', {}, sub) : null), actions ? h('div', { class: 'btns' }, actions) : null);
  }
  function back(href, label) { return h('a', { class: 'backlink no-print', href }, icon('back', 's'), label); }
  function empty(ic, title, textMsg, actions) {
    return h('div', { class: 'empty' }, icon(ic), h('b', {}, title), textMsg ? h('p', {}, textMsg) : null, actions ? h('div', { class: 'btns' }, actions) : null);
  }
  function skeleton(n = 3) {
    return h('div', { class: 'stack', 'aria-busy': 'true', 'aria-label': t('loading') }, h('div', { class: 'sk line', style: { width: '40%' } }), ...Array.from({ length: n }, () => h('div', { class: 'sk card' })));
  }
  function errorCard(err, retry) {
    if (err && err.status === 401) return signInPrompt();
    const off = err && err.status === 0;
    return h('div', { class: 'empty', role: 'alert' }, icon(off ? 'wifi' : 'alert'), h('b', {}, off ? t('offline_title') : t('err_title')), h('p', {}, errText(err)),
      retry ? h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'button', onclick: retry }, t('try_again'))) : null);
  }
  function signInPrompt(msg) {
    const next = encodeURIComponent(location.hash || '#/');
    return h('div', { class: 'empty' }, icon('user'), h('b', {}, msg || t('signin_needed')), h('p', {}, t('signin_needed_sub')),
      h('div', { class: 'btns' }, h('a', { class: 'btn primary', href: `#/signin?next=${next}` }, t('sign_in')), h('a', { class: 'btn', href: `#/signup?next=${next}` }, t('create_account'))));
  }

  // A button that shows progress, blocks double taps and reports errors.
  function actBtn(label, cls, fn, attrs = {}) {
    const b = h('button', { type: 'button', class: 'btn ' + (cls || ''), ...attrs }, label);
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      if (!S.online) { toast(t('err_offline'), 'bad'); return; }
      const old = [...b.childNodes];
      b.disabled = true;
      b.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }), t('working'));
      try { await fn(b); } catch (err) { toast(errText(err), 'bad'); } finally {
        if (b.isConnected) { b.disabled = false; b.replaceChildren(...old); }
      }
    });
    return b;
  }

  // ---------- form building ----------
  function field(label, control, hint) {
    const id = 'f' + Math.random().toString(36).slice(2, 9);
    control.id = control.id || id;
    const err = h('div', { class: 'err', id: control.id + '-e', 'aria-live': 'polite' });
    const hintEl = hint ? h('div', { class: 'hint', id: control.id + '-h' }, hint) : null;
    control.setAttribute('aria-describedby', [hintEl ? control.id + '-h' : '', control.id + '-e'].filter(Boolean).join(' '));
    // Every password box gets a Show button, so people on small phones can check what they typed.
    let box = control;
    if (control.type === 'password') {
      const toggle = h('button', { type: 'button', class: 'pwbtn', 'aria-controls': control.id }, t('show_pw'));
      toggle.addEventListener('click', () => {
        const show = control.type === 'password';
        control.type = show ? 'text' : 'password';
        toggle.textContent = show ? t('hide_pw') : t('show_pw');
      });
      box = h('div', { class: 'pw' }, control, toggle);
    }
    return h('div', { class: 'field' }, h('label', { for: control.id }, label), box, hintEl, err);
  }
  function input(name, value, attrs = {}) {
    return h('input', { class: 'input', name, value: value === null || value === undefined ? '' : value, autocomplete: 'off', ...attrs });
  }
  function textarea(name, value, attrs = {}) {
    const el = h('textarea', { class: 'input', name, ...attrs });
    el.value = value || '';
    return el;
  }
  function select(name, options, value, attrs = {}) {
    const el = h('select', { class: 'input', name, ...attrs }, options.map(([v, label]) => h('option', { value: v }, label)));
    el.value = value === undefined || value === null ? options[0][0] : value;
    return el;
  }
  function seg(name, options, value, label) {
    return h('div', { class: 'field' }, h('div', { class: 'lab', id: 'lab-' + name }, label),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-labelledby': 'lab-' + name },
        options.map(([v, l, ic]) => h('label', {}, h('input', { type: 'radio', name, value: v, checked: v === value }), h('span', {}, ic || null, l)))));
  }
  function check(name, title, desc, checked) {
    return h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked: Boolean(checked) }), h('div', {}, h('b', {}, title), desc ? h('span', {}, desc) : null));
  }
  function qtyInput(name, value, min, max) {
    const inp = h('input', { type: 'number', name, value, min, max, inputmode: 'numeric', 'aria-label': t('quantity') });
    const step = (d) => { const v = Math.max(min, Math.min(max, (parseInt(inp.value, 10) || 0) + d)); inp.value = v; inp.dispatchEvent(new Event('input')); };
    return h('div', { class: 'qty' }, h('button', { type: 'button', 'aria-label': t('less'), onclick: () => step(-1) }, '−'), inp, h('button', { type: 'button', 'aria-label': t('more'), onclick: () => step(1) }, '+'));
  }
  function formError() { return h('div', { class: 'banner bad formerr', role: 'alert' }, icon('alert', 's'), h('div', { class: 'msg' })); }
  function clearErrors(form) {
    form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    form.querySelectorAll('.field .err').forEach((el) => { el.textContent = ''; });
    const fe = form.querySelector('.formerr');
    if (fe) fe.classList.remove('show');
  }
  function showError(form, err) {
    const field = err && err.data && err.data.field;
    const el = field ? form.querySelector(`[name="${field}"]`) : null;
    const msg = errText(err);
    if (el && el.closest('.field') && el.closest('.field').querySelector('.err')) {
      el.setAttribute('aria-invalid', 'true');
      el.closest('.field').querySelector('.err').textContent = msg;
      el.focus();
    } else {
      const fe = form.querySelector('.formerr');
      if (fe) { fe.querySelector('.msg').textContent = msg; fe.classList.add('show'); fe.scrollIntoView({ block: 'center', behavior: 'smooth' }); } else toast(msg, 'bad');
    }
  }
  function formValues(form) {
    const out = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; } else out[el.name] = el.value;
    }
    return out;
  }
  // Submits a form once, with a busy button, field errors and offline handling.
  function onSubmit(form, fn) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type=submit]');
      if (btn && btn.disabled) return;
      clearErrors(form);
      if (!S.online) { showError(form, { status: 0, code: 'offline' }); return; }
      const old = btn ? [...btn.childNodes] : null;
      if (btn) { btn.disabled = true; btn.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }), t('working')); }
      try { await fn(formValues(form)); } catch (err) { showError(form, err); } finally {
        if (btn && btn.isConnected) { btn.disabled = false; btn.replaceChildren(...old); }
      }
    });
    return form;
  }

  // ---------- small display pieces ----------
  function orgBadge(o) {
    if (!o) return null;
    if (o.isDemo && !o.status) return null;
    if (o.verified || o.status === 'verified') return h('span', { class: 'chip ok' }, icon('shield'), t('verified'));
    if (o.status === 'pending') return h('span', { class: 'chip warn' }, t('not_verified'));
    if (o.status === 'suspended') return h('span', { class: 'chip bad' }, t('suspended'));
    if (o.status === 'rejected') return h('span', { class: 'chip bad' }, t('rejected'));
    return null;
  }
  function needBar(n) {
    const pct = (v) => Math.min(100, Math.round((v / Math.max(1, n.quantity)) * 100)) + '%';
    return h('div', {},
      h('div', { class: 'bar', role: 'img', 'aria-label': t('need_progress_aria', { r: n.received, p: n.pledged, q: n.quantity }) }, h('i', { class: 'p', style: { width: pct(n.pledged) } }), h('i', { class: 'r', style: { width: pct(n.received) } })),
      h('div', { class: 'legend' }, h('span', {}, h('i', { style: { background: 'var(--brand)' } }), t('received_n', { n: fmtNum(n.received) })), h('span', {}, h('i', { style: { background: '#9cc9bd' } }), t('promised_n', { n: fmtNum(n.pledged - n.received) })), h('span', {}, t('still_needed_n', { n: fmtNum(Math.max(0, n.remaining)) }))));
  }
  function needCard(n, opts = {}) {
    const unit = n.unit ? ' ' + n.unit : '';
    return h('a', { class: 'card ncard', href: `#/need/${n.id}` },
      opts.showOrg !== false && n.org ? h('div', { class: 'org' }, h('span', {}, n.org.name), orgBadge(n.org)) : null,
      h('div', { class: 't' }, n.title),
      n.spec ? h('p', { class: 'small muted' }, n.spec) : null,
      needBar(n),
      h('div', { class: 'meta' },
        h('span', {}, icon('box'), t('need_of', { n: fmtNum(n.quantity), unit })),
        n.org ? h('span', {}, icon('pin'), [n.org.area, n.org.city].filter(Boolean).join(', ')) : null,
        n.neededBy ? h('span', {}, icon('clock'), t('by_date', { d: fmtDate(n.neededBy) })) : null,
        n.status !== 'open' ? h('span', { class: 'chip ' + (n.status === 'fulfilled' ? 'ok' : '') }, t('need_' + n.status)) : null));
  }
  const STATE_CHIP = { open: 'food', claimed: 'warn', moving: 'info', delivered: 'ok', expired: '', cancelled: '' };
  function stateChip(state) { return h('span', { class: 'chip ' + (STATE_CHIP[state] || '') }, t('fs_' + state)); }
  const PICK_CHIP = { claimed: 'warn', on_way: 'info', picked_up: 'info', delivered: 'ok', missed: 'bad', cancelled: '' };
  function pickChip(status) { return h('span', { class: 'chip ' + (PICK_CHIP[status] || '') }, t('ps_' + status)); }
  const sameAsState = (state, status) => ({ claimed: 'claimed', on_way: 'moving', delivered: 'delivered', cancelled: 'cancelled' }[status] === state);
  function dietMark(d) { return h('span', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'diet ' + d, 'aria-hidden': 'true' }), t('diet_' + d)); }
  function clock(f) {
    if (f.state === 'open') {
      const left = fmtLeft(f.pickupBy);
      return h('span', { class: 'clock' + (left ? '' : ' done'), 'data-until': left ? f.pickupBy : '' }, icon('clock'), h('span', { class: 'txt' }, left ? t('closes_in', { t: left }) : t('pickup_closed')));
    }
    if (f.state === 'claimed' || f.state === 'moving') return h('span', { class: 'clock' }, icon('clock'), h('span', { class: 'txt' }, t('pickup_by_time', { t: fmtTime(f.pickupBy) })));
    return h('span', { class: 'clock done' }, icon('clock'), h('span', { class: 'txt' }, t('pickup_closed')));
  }

  // Updates every countdown on screen once a minute, and refreshes the view when one runs out.
  setInterval(() => {
    let expired = false;
    document.querySelectorAll('.clock[data-until]').forEach((el) => {
      const until = el.getAttribute('data-until');
      if (!until) return;
      const left = fmtLeft(until);
      if (left) el.querySelector('.txt').textContent = t('closes_in', { t: left });
      else { el.classList.add('done'); el.querySelector('.txt').textContent = t('pickup_closed'); el.setAttribute('data-until', ''); expired = true; }
    });
    if (expired) refreshRegions(['food']);
  }, 30000);

  // ---------- photos ----------
  function gallery(photos) {
    if (!photos || !photos.length) return null;
    return h('div', { class: 'gallery' }, photos.map((p) => h('div', { class: 'photo' },
      h('img', { src: p.url, alt: t('proof_photo'), loading: 'lazy', decoding: 'async' }),
      p.demo ? h('span', { class: 'lab' }, t('demo_picture')) : (!p.isPublic ? h('span', { class: 'lab' }, t('private')) : null),
      h('button', { class: 'open', type: 'button', 'aria-label': t('open_photo'), onclick: () => lightbox(p.url) }))));
  }
  function lightbox(url) {
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const box = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('proof_photo'), onclick: (e) => { if (e.target === box) close(); } },
      h('img', { src: url, alt: t('proof_photo') }), h('button', { class: 'iconbtn close', type: 'button', 'aria-label': t('close'), onclick: close }, icon('x')));
    document.body.appendChild(box);
    document.addEventListener('keydown', onKey);
    box.querySelector('.close').focus();
  }
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const max = 1280;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.78));
    } finally { URL.revokeObjectURL(url); }
  }
  // Photo form with the child-protection rule in plain words. Re-encoding on the phone strips location data.
  function photoForm(refType, refId, onDone, { publicDefault = false } = {}) {
    const file = h('input', { type: 'file', name: 'photo', accept: 'image/*', capture: 'environment', class: 'input' });
    const form = h('form', { class: 'inline-form', novalidate: true },
      h('div', { class: 'guide' }, h('b', {}, t('photo_rule_t')), ' ', t('photo_rule')),
      field(t('choose_photo'), file),
      check('consent', t('photo_consent'), t('photo_consent_sub'), false),
      check('isPublic', t('photo_public'), t('photo_public_sub'), publicDefault),
      formError(),
      h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, icon('camera', 's'), t('upload_photo'))));
    onSubmit(form, async (v) => {
      if (!file.files[0]) throw { data: { field: 'photo' }, code: 'no_photo' };
      if (!v.consent) throw { data: { field: 'consent' }, code: 'consent' };
      const blob = await shrink(file.files[0]).catch(() => null);
      if (!blob) throw { code: 'bad_photo' };
      const res = await api('POST', `/api/photos?refType=${refType}&refId=${refId}&consent=1&public=${v.isPublic ? 1 : 0}`, blob);
      toast(t('photo_added'));
      form.remove();
      onDone && onDone(res.photo);
    });
    return form;
  }
  function photoToggle(label, refType, refId, onDone, opts) {
    const holder = h('div', {});
    const btn = h('button', { type: 'button', class: 'btn sm', onclick: () => { btn.remove(); holder.appendChild(photoForm(refType, refId, onDone, opts)); } }, icon('camera', 's'), label || t('add_photo'));
    holder.appendChild(btn);
    return holder;
  }

  // ---------- live regions ----------
  // A part of the screen that reloads when the server says something changed. It never reloads while
  // someone is typing inside it; it waits until they leave the field.
  // A small error line with a retry, for side panels: one failed panel should not fill the screen.
  function errorLine(err, retry) {
    if (err && err.status === 401) return signInPrompt();
    return h('div', { class: 'banner bad', role: 'alert' }, icon(err && err.status === 0 ? 'wifi' : 'alert', 's'),
      h('div', { class: 'grow' }, errText(err)), h('button', { class: 'btn sm', type: 'button', onclick: retry }, t('try_again')));
  }
  function liveRegion(kinds, load, render, opts = {}) {
    const box = h('div', { class: 'live' });
    const reg = { kinds, box, loaded: false, pending: false, busy: false };
    // Never redraw under someone who is typing or has a small form open; redraw once they are done.
    const inUse = () => {
      const active = document.activeElement;
      return reg.loaded && ((active && box.contains(active) && active.matches('input, textarea, select')) || box.querySelector('.inline-form'));
    };
    reg.run = async () => {
      if (reg.busy) { reg.pending = true; return; }
      if (inUse()) { reg.pending = true; return; }
      reg.busy = true;
      try {
        const data = await load();
        // A form may have opened while this was loading on a slow network.
        if (inUse()) { reg.pending = true; return; }
        box.replaceChildren(render(data, reg.run));
        reg.loaded = true;
      } catch (err) {
        if (!reg.loaded) box.replaceChildren(opts.compact ? errorLine(err, reg.run) : errorCard(err, reg.run));
      } finally {
        reg.busy = false;
        if (reg.pending) { reg.pending = false; setTimeout(reg.run, 60); }
      }
    };
    box.addEventListener('focusout', () => { if (reg.pending) setTimeout(() => { if (!box.contains(document.activeElement)) { reg.pending = false; reg.run(); } }, 200); });
    box.appendChild(skeleton(2));
    S.regions.push(reg);
    reg.run();
    return box;
  }
  let refreshTimer = null;
  const pendingKinds = new Set();
  function refreshRegions(kinds) {
    for (const k of kinds) pendingKinds.add(k);
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      const ks = [...pendingKinds];
      pendingKinds.clear();
      for (const r of S.regions) if (r.box.isConnected && r.kinds.some((k) => ks.includes(k))) r.run();
    }, 350);
  }

  function connectLive() {
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch { /* ignore */ } S.ws = null; }
    clearInterval(S.pingTimer);
    const params = new URLSearchParams();
    if (S.me && S.me.city) params.set('city', S.me.city);
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/live' + (params.toString() ? '?' + params : '');
    let ws;
    try { ws = new WebSocket(url); } catch { return; }
    S.ws = ws;
    ws.onopen = () => {
      if (S.wsTry > 0) refreshRegions(['food', 'need', 'org']); // catch up on anything missed while away
      S.wsTry = 0;
      S.pingTimer = setInterval(() => { try { ws.send('ping'); } catch { /* closed */ } }, 25000);
    };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      let ev;
      try { ev = JSON.parse(e.data); } catch { return; }
      if (ev.t === 'inbox') refreshUnread();
      if (ev.t === 'org') loadMe().then(() => renderNav()).catch(() => {});
      if (ev.t === 'food' || ev.t === 'need' || ev.t === 'org') refreshRegions([ev.t]);
    };
    ws.onclose = () => {
      clearInterval(S.pingTimer);
      if (S.ws !== ws) return;
      S.ws = null;
      S.wsTry = Math.min(S.wsTry + 1, 6);
      setTimeout(() => { if (!S.ws && document.visibilityState !== 'hidden') connectLive(); }, Math.min(30000, 1000 * 2 ** S.wsTry));
    };
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !S.ws) connectLive(); });

  async function refreshUnread() {
    if (!S.me) return;
    try {
      const d = await api('GET', '/api/me');
      S.unread = d.unread;
      paintBell();
      if (location.hash === '#/inbox') refreshRegions(['inbox']);
    } catch { /* keep the old number */ }
  }

  // ---------- shell ----------
  async function loadMe() {
    const d = await api('GET', '/api/me');
    S.me = d.user;
    S.orgs = d.orgs || [];
    S.unread = d.unread || 0;
    if (S.me && S.me.lang && S.me.lang !== PA.getLang()) PA.setLang(S.me.lang);
    saveMe();
  }
  // Kept on the phone so the app opens saved pages (a pledge slip) with no signal, and draws the next start at once.
  function saveMe() {
    try {
      if (S.me) localStorage.setItem('pa_me', JSON.stringify({ user: S.me, orgs: S.orgs }));
      else localStorage.removeItem('pa_me');
    } catch { /* storage full or blocked */ }
  }

  function logo() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<rect width="32" height="32" rx="9" fill="#0b5d4f"/><path d="M8 22.5c0-6.9 5.1-12 11.5-12" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><circle cx="22.5" cy="10.5" r="3.4" fill="#f2b51d"/>';
    return svg;
  }

  function langChanged(code) {
    if (S.me) {
      api('PATCH', '/api/me', { lang: code }).catch(() => {});
      // The next start draws from the saved copy, so it must open in the language just picked.
      S.me.lang = code;
      saveMe();
    }
    renderShell();
    route();
  }

  function paintBell() {
    const b = document.getElementById('bell');
    if (!b) return;
    const badge = b.querySelector('.badge');
    if (badge) badge.remove();
    if (S.unread > 0) b.appendChild(h('span', { class: 'badge num', 'aria-hidden': 'true' }, S.unread > 99 ? '99+' : String(S.unread)));
    b.setAttribute('aria-label', S.unread > 0 ? t('inbox_unread', { n: S.unread }) : t('inbox'));
  }

  const NAV = [['home', '#/', 'home', 'nav_home'], ['needs', '#/needs', 'box', 'nav_needs'], ['food', '#/food', 'bowl', 'nav_food'], ['impact', '#/impact', 'chart', 'nav_impact'], ['more', '#/more', 'menu', 'nav_more']];
  function renderNav(active) {
    const nav = document.getElementById('nav');
    if (!nav) return;
    if (active !== undefined) nav.dataset.active = active;
    const cur = nav.dataset.active;
    nav.replaceChildren(...NAV.map(([key, href, ic, label]) => h('a', { href, 'aria-current': key === cur ? 'page' : null }, icon(ic), h('span', { class: 'lbl' }, t(label)))));
  }

  function renderShell() {
    const strips = [];
    if (S.me && S.me.isDemo) {
      strips.push(h('div', { class: 'topstrip demo-strip no-print', role: 'note' }, h('div', { class: 'in' }, icon('flag', 's'),
        h('span', { class: 'grow' }, h('b', {}, t('demo_word')), h('span', { class: 'sep', 'aria-hidden': 'true' }, ' · '), t('demo_as', { role: t('role_' + S.me.demoRole) })),
        h('a', { class: 'btn sm', href: '#/demo' }, t('switch_role')),
        actBtn(t('leave_demo'), 'sm quiet wide-only', leaveOrSignOut))));
    }
    if (!S.online) strips.push(h('div', { class: 'topstrip offline', role: 'status' }, h('div', { class: 'in' }, icon('wifi', 's'), t('offline_strip'))));
    const top = h('header', { class: 'top no-print' }, h('div', { class: 'top-in' },
      h('a', { class: 'brand', href: S.me ? '#/' : '/', 'aria-label': t('brand_home') }, logo(), h('span', {}, 'Pahunch')),
      h('div', { class: 'spacer' }),
      h('div', { class: 'desk-only' }, PA.langSwitch(langChanged)),
      S.me ? h('a', { id: 'bell', class: 'iconbtn', href: '#/inbox', 'aria-label': t('inbox') }, icon('bell')) : h('a', { class: 'btn sm primary', href: '#/signin' }, t('sign_in'))));
    const nav = h('nav', { id: 'nav', class: 'nav no-print', 'aria-label': t('main_nav') });
    const main = h('main', { id: 'main', tabindex: '-1' });
    document.body.replaceChildren(h('a', { class: 'skip', href: '#main', onclick: (e) => { e.preventDefault(); main.focus(); } }, t('skip')), ...strips, top, h('div', { class: 'shell' }, nav, main));
    renderNav('home');
    paintBell();
  }

  window.addEventListener('online', async () => { S.online = true; try { await loadMe(); } catch { /* still flaky */ } renderShell(); route(); });
  window.addEventListener('offline', () => { S.online = false; renderShell(); route(); });

  // ---------- router ----------
  const ROUTES = [
    [/^$/, viewHome, 'home', true],
    [/^signin$/, viewSignin, 'more', true],
    [/^signup$/, viewSignup, 'more', true],
    [/^reset$/, viewReset, 'more', true],
    [/^welcome$/, viewWelcome, 'home'],
    [/^needs$/, viewNeeds, 'needs', true],
    [/^need\/(n[a-z2-9]{15})$/, viewNeed, 'needs', true],
    [/^need\/(n[a-z2-9]{15})\/edit$/, (id) => viewNeedForm(null, id), 'needs'],
    [/^pledge\/(p[a-z2-9]{15})$/, viewPledge, 'needs'],
    [/^my\/pledges$/, viewMyPledges, 'needs'],
    [/^food$/, viewFood, 'food', true],
    [/^food\/new$/, viewFoodNew, 'food'],
    [/^food\/(f[a-z2-9]{15})$/, viewFoodOne, 'food'],
    [/^org\/new\/(ngo|team)$/, viewOrgNew, 'more'],
    [/^org\/(o[a-z2-9]{15})\/settings$/, viewOrgSettings, 'more'],
    [/^org\/(o[a-z2-9]{15})\/people$/, viewPeople, 'more'],
    [/^org\/(o[a-z2-9]{15})\/needs$/, viewOrgNeeds, 'needs'],
    [/^org\/(o[a-z2-9]{15})\/needs\/new$/, (id) => viewNeedForm(id, null), 'needs'],
    [/^join\/([A-Za-z0-9_-]{32})$/, viewJoin, 'more', true],
    [/^impact$/, viewImpact, 'impact', true],
    [/^impact\/(o[a-z2-9]{15})$/, viewImpact, 'impact'],
    [/^inbox$/, viewInbox, 'more'],
    [/^account$/, viewAccount, 'more'],
    [/^admin$/, viewAdmin, 'more'],
    [/^demo$/, viewDemo, 'more', true],
    [/^more$/, viewMore, 'more', true],
  ];

  function query() {
    const raw = location.hash.slice(2);
    const i = raw.indexOf('?');
    return new URLSearchParams(i >= 0 ? raw.slice(i + 1) : '');
  }

  async function route() {
    const token = ++S.routeToken;
    S.regions = [];
    const raw = location.hash.replace(/^#\/?/, '');
    const path = raw.split('?')[0].replace(/\/$/, '');
    const main = document.getElementById('main');
    if (!main) return;
    let found = null;
    let params = [];
    for (const r of ROUTES) {
      const m = path.match(r[0]);
      if (m) { found = r; params = m.slice(1); break; }
    }
    if (!found) {
      renderNav('home');
      main.replaceChildren(h('div', { class: 'page' }, empty('alert', t('page_missing'), t('page_missing_sub'), [h('a', { class: 'btn primary', href: '#/' }, t('go_home'))])));
      return;
    }
    renderNav(found[2]);
    if (!found[3] && !S.me) {
      main.replaceChildren(h('div', { class: 'page' }, signInPrompt()));
      return;
    }
    main.replaceChildren(h('div', { class: 'page' }, skeleton(3)));
    let node;
    try { node = await found[1](...params); } catch (err) { node = h('div', { class: 'page' }, errorCard(err, route)); }
    if (token !== S.routeToken) return;
    main.replaceChildren(node);
    const h1 = main.querySelector('h1');
    document.title = (h1 ? h1.textContent + ' · ' : '') + 'Pahunch';
    if (!route.first) { route.first = true; } else {
      window.scrollTo(0, 0);
      // Screen readers start reading the new screen from its title, not from wherever focus was left.
      if (h1 && !main.contains(document.activeElement)) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
    }
  }
  window.addEventListener('hashchange', route);

  // Arrow keys move between tabs, as people expect from a tab list.
  document.addEventListener('keydown', (e) => {
    const tab = e.target.closest && e.target.closest('.tab');
    if (!tab || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
    const all = [...tab.parentElement.querySelectorAll('.tab')];
    let i = all.indexOf(tab);
    i = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
    e.preventDefault();
    all[i].click();
    const again = [...document.querySelectorAll('.tab')].find((x) => x.textContent === all[i].textContent);
    if (again) again.focus();
  });

  // ---------- auth screens ----------
  function nextHash(fallback) {
    const n = query().get('next');
    return n && n.startsWith('#/') ? n : fallback;
  }
  async function afterAuth(hash) {
    await loadMe();
    renderShell();
    connectLive();
    pushResync();
    go(hash);
  }

  // Says why an account is needed when someone arrives from "Post extra food" or "Register your NGO".
  function nextReason() {
    const n = query().get('next') || '';
    if (n.startsWith('#/org/new/ngo')) return t('why_ngo');
    if (n.startsWith('#/org/new/team')) return t('why_team');
    if (n.startsWith('#/food')) return t('why_food');
    if (n.startsWith('#/need/')) return t('why_pledge');
    if (n.startsWith('#/join/')) return t('why_join');
    return '';
  }

  function viewSignin() {
    if (S.me && !S.me.isDemo) { setTimeout(() => go(nextHash('#/')), 0); return h('div', {}); }
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      field(t('email'), input('email', '', { type: 'email', autocomplete: 'email', required: true, inputmode: 'email' })),
      field(t('password'), input('password', '', { type: 'password', autocomplete: 'current-password', required: true })),
      formError(),
      h('button', { class: 'btn primary block', type: 'submit' }, t('sign_in')),
      h('div', { class: 'row between wrap small authlinks' }, h('a', { href: '#/reset' }, t('forgot_password')), h('a', { href: '#/signup' + (query().get('next') ? '?next=' + encodeURIComponent(query().get('next')) : '') }, t('create_account'))));
    onSubmit(form, async (v) => {
      if (S.me && S.me.isDemo) await api('POST', '/api/demo/leave', {});
      await api('POST', '/api/auth/signin', { email: v.email, password: v.password });
      await afterAuth(nextHash('#/'));
    });
    return h('div', { class: 'page authwrap stack' }, h('h1', {}, t('sign_in')), h('p', { class: 'muted' }, nextReason() || t('signin_sub')), form,
      h('p', { class: 'small muted' }, t('or_try'), ' ', h('a', { href: '#/demo' }, t('try_demo'))));
  }

  function viewSignup() {
    if (S.me && !S.me.isDemo) { setTimeout(() => go('#/'), 0); return h('div', {}); }
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      field(t('your_name'), input('name', '', { autocomplete: 'name', required: true, maxlength: 60 })),
      field(t('email'), input('email', '', { type: 'email', autocomplete: 'email', required: true, inputmode: 'email' })),
      field(t('password'), input('password', '', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8 }), t('password_hint')),
      formError(),
      h('button', { class: 'btn primary block', type: 'submit' }, t('create_account')),
      h('p', { class: 'small muted' }, t('have_account'), ' ', h('a', { href: '#/signin' + (query().get('next') ? '?next=' + encodeURIComponent(query().get('next')) : '') }, t('sign_in'))));
    onSubmit(form, async (v) => {
      if (S.me && S.me.isDemo) await api('POST', '/api/demo/leave', {});
      const d = await api('POST', '/api/auth/signup', { name: v.name, email: v.email, password: v.password, lang: PA.getLang() });
      S.recovery = d.recoveryCode;
      await afterAuth('#/welcome' + (query().get('next') ? '?next=' + encodeURIComponent(query().get('next')) : ''));
    });
    return h('div', { class: 'page authwrap stack' }, h('h1', {}, t('create_account')), h('p', { class: 'muted' }, nextReason() || t('signup_sub')), form);
  }

  function recoveryBlock(code) {
    return h('div', { class: 'card pad-l stack' },
      h('h2', {}, t('recovery_t')),
      h('p', { class: 'muted' }, t('recovery_sub')),
      h('div', { class: 'recovery num' }, code),
      h('div', { class: 'btns' },
        h('button', { type: 'button', class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(code); toast(t('copied')); } catch { toast(t('copy_failed'), 'bad'); } } }, icon('copy', 's'), t('copy')),
        h('button', { type: 'button', class: 'btn', onclick: () => {
          const a = h('a', { href: URL.createObjectURL(new Blob([`Pahunch recovery code\n${code}\n`], { type: 'text/plain' })), download: 'pahunch-recovery-code.txt' });
          document.body.appendChild(a); a.click(); a.remove();
        } }, icon('download', 's'), t('save_file'))));
  }

  function viewWelcome() {
    const code = S.recovery;
    const next = nextHash('');
    const choices = h('div', { class: 'stack' }, h('h2', {}, t('what_brings')),
      h('div', { class: 'actions' },
        h('a', { class: 'action', href: next || '#/needs' }, h('div', { class: 'dot' }, icon('box')), h('div', {}, h('b', {}, t('give_items')), h('span', {}, t('give_items_sub')))),
        h('a', { class: 'action foodish', href: '#/food/new' }, h('div', { class: 'dot' }, icon('bowl')), h('div', {}, h('b', {}, t('post_food')), h('span', {}, t('post_food_sub')))),
        h('a', { class: 'action haldi', href: '#/org/new/ngo' }, h('div', { class: 'dot' }, icon('shield')), h('div', {}, h('b', {}, t('register_ngo')), h('span', {}, t('register_ngo_sub'))))),
      h('p', { class: 'small muted' }, t('team_hint'), ' ', h('a', { href: '#/org/new/team' }, t('create_team'))));
    if (!code) return h('div', { class: 'page stack-l' }, h('h1', {}, t('welcome', { name: first(S.me.name) })), choices);
    const ok = check('saved', t('saved_code'), '', false);
    const cont = h('div', { hidden: true }, choices);
    ok.querySelector('input').addEventListener('change', (e) => { cont.hidden = !e.target.checked; if (e.target.checked) { S.recovery = null; cont.scrollIntoView({ behavior: 'smooth' }); } });
    return h('div', { class: 'page stack-l' }, h('h1', {}, t('welcome', { name: first(S.me.name) })), recoveryBlock(code), ok, cont);
  }

  function viewReset() {
    let newCode = null;
    const wrap = h('div', { class: 'page authwrap stack' });
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      field(t('email'), input('email', '', { type: 'email', autocomplete: 'email', inputmode: 'email' })),
      field(t('recovery_code'), input('recoveryCode', '', { autocomplete: 'off', placeholder: 'ABCD-EFGH-JKLM-NPQR', autocapitalize: 'characters' }), t('recovery_code_hint')),
      field(t('new_password'), input('password', '', { type: 'password', autocomplete: 'new-password', minlength: 8 }), t('password_hint')),
      formError(),
      h('button', { class: 'btn primary block', type: 'submit' }, t('reset_password')));
    onSubmit(form, async (v) => {
      const d = await api('POST', '/api/auth/reset', v);
      newCode = d.recoveryCode;
      await loadMe();
      renderShell();
      connectLive();
      wrap.replaceChildren(h('h1', {}, t('password_changed')), h('p', { class: 'muted' }, t('new_code_sub')), recoveryBlock(newCode), h('a', { class: 'btn primary', href: '#/' }, t('continue')));
    });
    wrap.append(h('h1', {}, t('reset_password')), h('p', { class: 'muted' }, t('reset_sub')), form,
      h('p', { class: 'small muted' }, t('no_code_help')));
    return wrap;
  }

  // ---------- home ----------
  function actionsGrid() {
    const myNgo = ngos(['admin', 'staff'])[0];
    const team = teams()[0];
    const action = (cls, href, ic, title, sub) => h('a', { class: 'action ' + cls, href }, h('div', { class: 'dot' }, icon(ic)), h('div', {}, h('b', {}, title), h('span', {}, sub)));
    const items = [
      myNgo ? action('haldi', `#/org/${myNgo.id}/needs/new`, 'plus', t('post_need'), t('post_need_sub', { org: myNgo.name })) : null,
      action('', '#/needs', 'box', t('give_items'), t('give_items_sub')),
      action('foodish', '#/food/new', 'bowl', t('post_food'), t('post_food_sub')),
      myNgo ? null : action('haldi', '#/org/new/ngo', 'shield', t('register_ngo'), t('register_ngo_sub')),
      team ? null : action('', '#/org/new/team', 'users', t('create_team'), t('create_team_sub')),
    ].filter(Boolean);
    return h('div', { class: 'actions' + (items.length === 4 ? ' a4' : '') }, items);
  }

  // On an NGO's home: extra food in its city that it can still claim, soonest closing first.
  function foodNearCard(o) {
    return liveRegion(['food'], () => api('GET', `/api/orgs/${o.id}/food`), (d) => {
      const open = d.nearby.filter((f) => !f.claimedByUs);
      if (!open.length) return h('div', {});
      return h('section', { class: 'card hotcard stack' },
        h('div', { class: 'section-h' }, h('h2', {}, t('food_to_claim_n', { n: open.length })), h('span', { class: 'chip food' }, t('live'))),
        h('div', { class: 'divlist' }, open.slice(0, 2).map((f) => h('a', { class: 'mini', href: `#/food/${f.id}` },
          h('div', { class: 'grow' }, h('b', {}, f.dishes), h('div', { class: 'small muted' }, [`${fmtNum(f.remaining)} ${unitWord(f.unit, f.remaining)}`, f.area, f.donorName].filter(Boolean).join(' · '))),
          clock(f)))),
        h('div', { class: 'btns' }, h('a', { class: 'btn food', href: '#/food?tab=near' }, t('see_and_claim'))));
    }, { compact: true });
  }

  // On a giver's home: a few open needs in their city, or anywhere when their city has none.
  function neededNow() {
    const city = S.me && S.me.city ? citySlug(S.me.city) : '';
    return liveRegion(['need'], async () => {
      let d = await api('GET', '/api/needs' + (city ? '?city=' + encodeURIComponent(city) : ''));
      let local = Boolean(city);
      if (city && !d.needs.length) { d = await api('GET', '/api/needs'); local = false; }
      return { needs: d.needs.slice(0, 3), local };
    }, (d) => {
      if (!d.needs.length) return h('div', {});
      return h('section', { class: 'stack' },
        h('div', { class: 'section-h' }, h('h2', {}, d.local ? t('needed_in', { city: S.me.city }) : t('needed_now')), h('a', { class: 'small', href: '#/needs' }, t('see_all'))),
        h('div', { class: 'list' }, d.needs.map((n) => needCard(n))));
    }, { compact: true });
  }

  function statusBanner(o, full) {
    if (o.status === 'pending') return h('div', { class: 'banner warn' }, icon('clock', 's'), h('div', {}, h('b', {}, t('st_pending_t')), ' ', t('st_pending')));
    if (o.status === 'rejected') return h('div', { class: 'banner bad' }, icon('alert', 's'), h('div', {}, h('b', {}, t('st_rejected_t')), ' ', full && full.reviewNote ? t('reason_x', { x: full.reviewNote }) : '', ' ', t('st_rejected')));
    if (o.status === 'suspended') return h('div', { class: 'banner bad' }, icon('alert', 's'), h('div', {}, h('b', {}, t('st_suspended_t')), ' ', full && full.reviewNote ? t('reason_x', { x: full.reviewNote }) : '', ' ', t('st_suspended')));
    return null;
  }

  function orgPanel(o) {
    return liveRegion(['need', 'food', 'org'], () => api('GET', `/api/orgs/${o.id}`), (d) => {
      const c = d.counts || {};
      return h('section', { class: 'stack' },
        h('div', { class: 'section-h' }, h('div', { class: 'row wrap' }, h('h2', {}, d.org.name), orgBadge(d.org)), h('a', { class: 'small', href: `#/org/${o.id}/settings` }, t('profile'))),
        statusBanner(d.org, d.org),
        h('div', { class: 'tiles t4' },
          h('a', { class: 'tile' + (c.to_receive ? ' hot' : ''), href: `#/org/${o.id}/needs?tab=pledges` }, h('span', { class: 'n' }, fmtNum(c.to_receive)), h('span', { class: 'l' }, t('t_to_receive'))),
          h('a', { class: 'tile', href: `#/org/${o.id}/needs` }, h('span', { class: 'n' }, fmtNum(c.open_needs)), h('span', { class: 'l' }, t('t_open_needs'))),
          h('a', { class: 'tile' + (c.waiting_volunteer ? ' hot' : ''), href: '#/food' }, h('span', { class: 'n' }, fmtNum(c.waiting_volunteer)), h('span', { class: 'l' }, t('t_need_volunteer'))),
          h('a', { class: 'tile', href: '#/food' }, h('span', { class: 'n' }, fmtNum(c.moving)), h('span', { class: 'l' }, t('t_on_way')))));
    }, { compact: true });
  }

  function tasksPanel() {
    return liveRegion(['food'], () => api('GET', '/api/me/tasks'), (d) => {
      if (!d.mine.length && !d.open.length) return h('div', {});
      return h('section', { class: 'stack' },
        h('div', { class: 'section-h' }, h('h2', {}, t('your_pickups')), h('a', { class: 'small', href: '#/food?tab=tasks' }, t('see_all'))),
        ...d.mine.map((f) => foodCard(f, { link: true })),
        d.open.length ? h('a', { class: 'banner info', href: '#/food?tab=tasks', style: { textDecoration: 'none' } }, icon('bike', 's'), h('div', {}, h('b', {}, t('open_tasks_n', { n: d.open.length })), ' ', t('open_tasks_sub')))
          : null);
    }, { compact: true });
  }

  function myActivity() {
    return liveRegion(['need', 'food'], async () => {
      const [p, f] = await Promise.all([api('GET', '/api/me/pledges'), api('GET', '/api/me/food')]);
      return { pledges: p.pledges.filter((x) => x.status === 'pledged').slice(0, 3), food: f.posts.filter((x) => ['open', 'claimed', 'moving'].includes(x.state)).slice(0, 3) };
    }, (d) => {
      const out = h('div', { class: 'stack-l' });
      if (d.food.length) out.append(h('section', { class: 'stack' }, h('div', { class: 'section-h' }, h('h2', {}, t('your_food_live')), h('a', { class: 'small', href: '#/food?tab=mine' }, t('see_all'))), ...d.food.map((f) => foodCard(f, { link: true }))));
      if (d.pledges.length) out.append(h('section', { class: 'stack' }, h('div', { class: 'section-h' }, h('h2', {}, t('your_pledges')), h('a', { class: 'small', href: '#/my/pledges' }, t('see_all'))), ...d.pledges.map(pledgeRow)));
      return out;
    }, { compact: true });
  }

  function viewHome() {
    if (!S.me) return viewAnonHome();
    const page = h('div', { class: 'page stack-l' });
    page.append(h('div', {}, h('h1', {}, t('hello', { name: first(S.me.name) })), h('p', { class: 'muted' }, t('home_sub'))));
    const staffOrgs = ngos(['admin', 'staff']).slice(0, 3);
    for (const o of staffOrgs) {
      page.append(orgPanel(o));
      if (o.status === 'verified' && o.acceptsCooked) page.append(foodNearCard(o));
    }
    if (ngos().length) page.append(tasksPanel());
    page.append(myActivity());
    if (!staffOrgs.length) page.append(neededNow());
    page.append(h('section', { class: 'stack' }, h('h2', { class: 'sr' }, t('quick_actions')), actionsGrid()));
    return page;
  }

  function viewAnonHome() {
    return h('div', { class: 'page stack-l' },
      h('div', {}, h('h1', {}, t('anon_h1')), h('p', { class: 'muted', style: { marginTop: '8px' } }, t('anon_sub'))),
      h('div', { class: 'actions' },
        h('a', { class: 'action', href: '#/needs' }, h('div', { class: 'dot' }, icon('box')), h('div', {}, h('b', {}, t('give_items')), h('span', {}, t('give_items_sub')))),
        h('a', { class: 'action foodish', href: '#/signup?next=' + encodeURIComponent('#/food/new') }, h('div', { class: 'dot' }, icon('bowl')), h('div', {}, h('b', {}, t('post_food')), h('span', {}, t('post_food_sub')))),
        h('a', { class: 'action haldi', href: '#/signup?next=' + encodeURIComponent('#/org/new/ngo') }, h('div', { class: 'dot' }, icon('shield')), h('div', {}, h('b', {}, t('register_ngo')), h('span', {}, t('register_ngo_sub'))))),
      h('div', { class: 'card stack' }, h('h2', {}, t('try_demo')), h('p', { class: 'muted' }, t('try_demo_sub')), h('div', { class: 'btns' }, h('a', { class: 'btn primary', href: '#/demo' }, t('try_demo')), h('a', { class: 'btn', href: '#/signin' }, t('sign_in')))));
  }

  // ---------- needs ----------
  async function viewNeeds() {
    const q = query();
    const state = { city: citySlug(q.get('city') || (S.me && S.me.city) || ''), category: q.get('category') || '', q: q.get('q') || '', all: q.get('all') === '1' };
    const paramsOf = (cur) => {
      const params = new URLSearchParams();
      if (state.city) params.set('city', state.city);
      if (state.category) params.set('category', state.category);
      if (state.q) params.set('q', state.q);
      if (state.all) params.set('all', '1');
      if (cur) params.set('cursor', cur);
      return params.toString();
    };
    // The list and the city names load together, one wait instead of two on a slow line. The list is
    // fetched again only when the city in the link is not one Pahunch knows.
    const earlyKey = paramsOf(null);
    let early = api('GET', '/api/needs?' + earlyKey);
    early.catch(() => {});
    const citiesData = await api('GET', '/api/cities').catch(() => ({ cities: [] }));
    const cityOpts = [['', t('all_cities')], ...citiesData.cities.map((c) => [c.slug, c.needs ? `${c.name} (${fmtNum(c.needs)})` : c.name])];
    if (state.city && !cityOpts.some(([v]) => v === state.city)) state.city = '';
    const list = h('div', { class: 'list', 'aria-live': 'polite' });
    const more = h('div', {});
    let cursor = null;
    const load = async (reset) => {
      if (reset) { list.replaceChildren(skeleton(2)); cursor = null; more.replaceChildren(); }
      const key = paramsOf(cursor);
      const pending = reset && early && key === earlyKey ? early : null;
      early = null;
      try {
        const d = await (pending || api('GET', '/api/needs?' + key));
        if (reset) list.replaceChildren();
        if (reset && !d.needs.length) {
          const filtered = state.city || state.category || state.q;
          // A board with nothing on it yet still tells a visitor what to do next.
          const firstSteps = [staffOrg ? h('a', { class: 'btn primary', href: `#/org/${staffOrg.id}/needs/new` }, t('post_need'))
            : h('a', { class: 'btn primary', href: S.me ? '#/org/new/ngo' : '#/signup?next=' + encodeURIComponent('#/org/new/ngo') }, t('register_ngo')),
            S.me && !S.me.isDemo ? null : h('a', { class: 'btn', href: '#/demo' }, t('try_demo'))];
          list.append(empty('box', filtered ? t('no_needs') : t('no_needs_yet'), filtered ? t('no_needs_filtered') : t('no_needs_yet_sub'),
            filtered ? [h('button', { class: 'btn', type: 'button', onclick: () => { state.city = ''; state.category = ''; state.q = ''; citySel.value = ''; catSel.value = ''; search.value = ''; load(true); } }, t('clear_filters'))] : firstSteps));
        }
        for (const n of d.needs) list.append(needCard(n));
        cursor = d.cursor;
        more.replaceChildren(...(cursor ? [actBtn(t('load_more'), 'block', () => load(false))] : []));
      } catch (err) {
        if (reset) list.replaceChildren(errorCard(err, () => load(true))); else toast(errText(err), 'bad');
      }
    };
    const citySel = select('city', cityOpts, state.city, { 'aria-label': t('city') });
    const catSel = select('category', [['', t('all_categories')], ...CATEGORIES.map((c) => [c, t('cat_' + c)])], state.category, { 'aria-label': t('category') });
    const search = input('q', state.q, { type: 'search', placeholder: t('search_needs'), 'aria-label': t('search_needs'), enterkeyhint: 'search' });
    let timer = null;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.q = search.value.trim(); load(true); }, 400); });
    citySel.addEventListener('change', () => { state.city = citySel.value; load(true); });
    catSel.addEventListener('change', () => { state.category = catSel.value; load(true); });
    const allBox = check('all', t('show_unverified'), t('show_unverified_sub'), state.all);
    allBox.querySelector('input').addEventListener('change', (e) => { state.all = e.target.checked; load(true); });
    const staffOrg = pickOrg(ngos(['admin', 'staff']));
    load(true);
    return h('div', { class: 'page stack' },
      pageHead(t('needs_h1'), t('needs_sub'), [
        staffOrg ? h('a', { class: 'btn', href: `#/org/${staffOrg.id}/needs` }, t('our_needs')) : null,
        S.me ? h('a', { class: 'btn', href: '#/my/pledges' }, t('your_pledges')) : null]),
      h('div', { class: 'filters' }, h('div', { class: 'search' }, icon('search'), search), citySel, catSel),
      allBox, list, more);
  }

  function pledgeForm(n, d, rerun) {
    if (!S.me) return signInPrompt(t('signin_to_pledge'));
    const max = Math.max(1, n.remaining);
    const methods = [['dropoff', t('m_dropoff')], ['courier', t('m_courier')]];
    if (n.shopUrl) methods.push(['shop', t('m_shop')]);
    const teamSel = d.teams.length ? field(t('give_as'), select('teamId', [['', t('give_as_me')], ...d.teams.map((x) => [x.id, t('give_as_team', { team: x.name })])], ''), t('give_as_hint')) : null;
    const qty = qtyInput('qty', Math.min(max, 1), 1, max);
    const unit = n.unit || t('items');
    const submit = h('button', { class: 'btn primary block', type: 'submit' }, t('pledge_n', { n: 1, unit }));
    const sync = () => { submit.textContent = t('pledge_n', { n: fmtNum(parseInt(qty.querySelector('input').value, 10) || 0), unit }); };
    qty.querySelector('input').addEventListener('input', sync);
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      h('h2', {}, t('pledge_h')),
      h('div', { class: 'field' }, h('div', { class: 'lab' }, t('how_many', { n: fmtNum(n.remaining), unit })), qty, h('div', { class: 'err' })),
      seg('method', methods, 'dropoff', t('how_send')),
      teamSel,
      field(t('note_optional'), input('note', '', { maxlength: 200, placeholder: t('note_ph') })),
      formError(), submit,
      h('p', { class: 'xs muted' }, t('no_80g')));
    sync();
    onSubmit(form, async (v) => {
      const body = { qty: parseInt(v.qty, 10), method: v.method || 'dropoff', note: v.note };
      if (v.teamId) body.teamId = v.teamId;
      const r = await api('POST', `/api/needs/${n.id}/pledges`, body);
      toast(t('pledged_toast'));
      go(`#/pledge/${r.pledge.id}`);
    });
    return form;
  }

  function staffPledgeRow(p, rerun) {
    const actions = h('div', { class: 'btns' });
    if (p.status === 'pledged') {
      actions.append(
        h('button', { class: 'btn sm primary', type: 'button', onclick: () => {
          actions.replaceChildren(receiveForm(p, rerun));
        } }, icon('check', 's'), t('mark_received')),
        actBtn(t('not_received'), 'sm', async () => {
          if (!confirm(t('confirm_not_received'))) return;
          await api('POST', `/api/pledges/${p.id}/not-received`, {});
          toast(t('saved'));
          rerun();
        }));
    }
    return h('div', { class: 'stack' },
      h('div', { class: 'row between wrap' },
        h('div', { class: 'grow' }, h('b', {}, p.donor ? p.donor.name : ''), p.team ? h('span', { class: 'small muted' }, ' · ' + p.team.name) : null,
          h('div', { class: 'small muted' }, t('pledge_line', { n: fmtNum(p.qty), code: p.code, m: t('m_' + p.method), d: fmtDate(p.createdAt) })),
          p.note ? h('div', { class: 'small' }, '“' + p.note + '”') : null),
        pledgeChip(p)),
      actions,
      h('a', { class: 'morelink', href: `#/pledge/${p.id}` }, t('open_slip'), icon('chev', 's')));
  }
  function receiveForm(p, rerun) {
    const form = h('form', { class: 'inline-form', novalidate: true },
      h('div', { class: 'field' }, h('div', { class: 'lab' }, t('how_many_arrived')), qtyInput('receivedQty', p.qty, 1, p.qty), h('div', { class: 'err' })),
      formError(),
      h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, t('confirm_received')), h('button', { class: 'btn quiet', type: 'button', onclick: () => { form.remove(); rerun(); } }, t('cancel'))));
    onSubmit(form, async (v) => {
      const r = await api('POST', `/api/pledges/${p.id}/receive`, { receivedQty: parseInt(v.receivedQty, 10) });
      toast(r.needStatus === 'fulfilled' ? t('need_done_toast') : t('received_toast'));
      form.remove();
      rerun();
    });
    return form;
  }
  const PLEDGE_CHIP = { pledged: 'warn', received: 'ok', cancelled: '', not_received: 'bad' };
  function pledgeChip(p) { return h('span', { class: 'chip ' + (PLEDGE_CHIP[p.status] || '') }, t('pl_' + p.status)); }

  function viewNeed(id) {
    return h('div', { class: 'page stack' }, liveRegion(['need'], () => api('GET', `/api/needs/${id}`), (d, rerun) => {
      const n = d.need;
      const staff = d.role === 'admin' || d.role === 'staff';
      const unit = n.unit ? ' ' + n.unit : '';
      const open = n.status === 'open' && n.remaining > 0 && n.org.status !== 'suspended';
      const out = h('div', { class: 'stack-l' });
      out.append(h('div', {}, back(staff ? `#/org/${n.orgId}/needs` : '#/needs', staff ? t('our_needs') : t('nav_needs')),
        h('div', { class: 'row wrap small muted' }, h('a', { class: 'orglink', href: `/n/${n.org.slug}` }, n.org.name), orgBadge(n.org)),
        h('h1', { style: { marginTop: '6px' } }, n.title),
        h('div', { class: 'chips', style: { marginTop: '10px' } }, h('span', { class: 'chip' }, t('cat_' + n.category)), n.neededBy ? h('span', { class: 'chip' }, icon('clock'), t('by_date', { d: fmtDate(n.neededBy) })) : null,
          n.status !== 'open' ? h('span', { class: 'chip ' + (n.status === 'fulfilled' ? 'ok' : '') }, t('need_' + n.status)) : null)));
      if (n.org.status === 'pending') out.append(h('div', { class: 'banner warn' }, icon('alert', 's'), h('div', {}, t('unverified_note'))));
      out.append(h('div', { class: 'card stack' },
        h('div', { class: 'row between wrap' }, h('div', {}, h('div', { class: 'qtybig' }, t('of_needed', { r: fmtNum(n.received), q: fmtNum(n.quantity), unit })), h('div', { class: 'small muted' }, t('received_so_far'))),
          n.remaining > 0 && n.status === 'open' ? h('span', { class: 'chip brand' }, t('still_needed_n', { n: fmtNum(n.remaining) })) : null),
        needBar(n),
        h('dl', { class: 'kv' },
          n.spec ? [h('dt', {}, t('details')), h('dd', {}, n.spec)] : null,
          n.forWhom ? [h('dt', {}, t('for_whom')), h('dd', {}, n.forWhom)] : null,
          [h('dt', {}, t('dropoff_at')), h('dd', {}, n.dropoff)],
          n.timings ? [h('dt', {}, t('timings')), h('dd', {}, n.timings)] : null)));
      if (n.status === 'open' && n.remaining <= 0) out.append(h('div', { class: 'banner ok' }, icon('check', 's'), h('div', {}, t('fully_pledged'))));
      if (n.status === 'fulfilled') out.append(h('div', { class: 'banner ok' }, icon('check', 's'), h('div', {}, t('need_fulfilled_note'))));
      if (n.status === 'closed') out.append(h('div', { class: 'banner info' }, icon('alert', 's'), h('div', {}, t('need_closed_note'))));
      // The NGO's own staff manage the need here; they do not pledge to themselves.
      if (open && !staff) {
        out.append(pledgeForm(n, d, rerun));
        if (n.shopUrl) out.append(h('div', { class: 'card stack' }, h('b', {}, t('shop_t')), h('p', { class: 'small muted' }, t('shop_sub')),
          h('a', { class: 'btn', href: n.shopUrl, target: '_blank', rel: 'noopener noreferrer nofollow' }, icon('link', 's'), t('open_shop'))));
      }
      if (!staff && d.pledges.length) {
        out.append(h('section', { class: 'stack' }, h('h2', {}, t('your_pledges_here')), h('div', { class: 'card divlist' }, d.pledges.map((p) => h('a', { class: 'row between wrap', href: `#/pledge/${p.id}`, style: { textDecoration: 'none', color: 'inherit' } },
          h('div', {}, h('b', {}, t('you_pledged', { n: fmtNum(p.qty), unit })), h('div', { class: 'small muted' }, t('code_x', { code: p.code }) + ' · ' + fmtDate(p.createdAt))), pledgeChip(p))))));
      }
      if (staff) {
        const pending = d.pledges.filter((p) => p.status === 'pledged');
        const done = d.pledges.filter((p) => p.status !== 'pledged');
        out.append(h('section', { class: 'card stack' },
          h('div', { class: 'section-h' }, h('h2', {}, t('manage_need')), null),
          h('div', { class: 'btns' },
            h('a', { class: 'btn', href: `#/need/${n.id}/edit` }, icon('edit', 's'), t('edit')),
            n.status === 'open' ? actBtn(t('close_need'), 'danger', async () => { if (!confirm(t('confirm_close_need'))) return; await api('POST', `/api/needs/${n.id}/close`, {}); toast(t('saved')); rerun(); }) : null,
            n.status === 'closed' && n.received < n.quantity ? actBtn(t('reopen_need'), '', async () => { await api('POST', `/api/needs/${n.id}/reopen`, {}); toast(t('saved')); rerun(); }) : null,
            h('button', { class: 'btn', type: 'button', onclick: () => share(t('share_need', { item: n.title, org: n.org.name }), `${ORIGIN}/app#/need/${n.id}`) }, icon('share', 's'), t('share'))),
          photoToggle(t('add_proof'), 'need', n.id, () => rerun(), { publicDefault: false })));
        out.append(h('section', { class: 'stack' }, h('h2', {}, t('pledges_waiting', { n: pending.length })),
          pending.length ? h('div', { class: 'card divlist' }, pending.map((p) => staffPledgeRow(p, rerun))) : h('p', { class: 'muted small' }, t('no_pending_pledges'))));
        if (done.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('pledges_done')), h('div', { class: 'card divlist' }, done.map((p) => staffPledgeRow(p, rerun)))));
      }
      if (d.photos.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('proof_photos')), gallery(d.photos)));
      return out;
    }));
  }

  function pledgeRow(p) {
    return h('a', { class: 'card', href: `#/pledge/${p.id}` }, h('div', { class: 'row between wrap' },
      h('div', { class: 'grow' }, h('b', {}, p.need ? p.need.title : ''), h('div', { class: 'small muted' }, t('pledge_to', { n: fmtNum(p.qty), org: p.org ? p.org.name : '' })),
        h('div', { class: 'xs muted' }, t('code_x', { code: p.code }) + ' · ' + fmtDate(p.createdAt))), pledgeChip(p)));
  }

  function viewMyPledges() {
    let cursor = null;
    const list = h('div', { class: 'list' });
    const more = h('div', {});
    const load = async (reset) => {
      const d = await api('GET', '/api/me/pledges' + (cursor && !reset ? '?cursor=' + cursor : ''));
      if (reset) list.replaceChildren();
      if (reset && !d.pledges.length) list.append(empty('box', t('no_pledges'), t('no_pledges_sub'), [h('a', { class: 'btn primary', href: '#/needs' }, t('browse_needs'))]));
      d.pledges.forEach((p) => list.append(pledgeRow(p)));
      cursor = d.cursor;
      more.replaceChildren(...(cursor ? [actBtn(t('load_more'), 'block', () => load(false))] : []));
    };
    return load(true).then(() => h('div', { class: 'page stack' }, back('#/needs', t('nav_needs')), pageHead(t('your_pledges'), t('your_pledges_sub')), list, more));
  }

  function slipView(d, rerun) {
    const p = d.pledge;
    const unit = p.need.unit || t('items');
    const out = h('div', { class: 'stack-l' });
    out.append(h('div', { class: 'print-head' }, h('b', {}, 'Pahunch'), ' · ', t('pledge_slip')));
    out.append(h('div', {}, back(d.isStaff ? `#/need/${p.needId}` : '#/my/pledges', d.isStaff ? t('back_need') : t('your_pledges')), h('h1', {}, t('pledge_slip'))));
    out.append(h('div', { class: 'slip stack' },
      h('div', { class: 'row between wrap' }, h('div', {}, h('div', { class: 'kicker' }, t('show_code')), h('div', { class: 'code' }, p.code)), pledgeChip(p)),
      h('div', { class: 'qtybig' }, `${fmtNum(p.qty)} × ${p.need.title}`),
      p.need.spec ? h('p', { class: 'small muted' }, p.need.spec) : null,
      h('dl', { class: 'kv' },
        h('dt', {}, t('for_org')), h('dd', {}, p.org.name),
        h('dt', {}, t('how_send')), h('dd', {}, t('m_' + p.method)),
        h('dt', {}, t('dropoff_at')), h('dd', {}, p.need.dropoff),
        p.need.timings ? [h('dt', {}, t('timings')), h('dd', {}, p.need.timings)] : null,
        p.org.phone ? [h('dt', {}, t('phone')), h('dd', {}, h('a', { href: 'tel:' + p.org.phone }, p.org.phone))] : null,
        d.isStaff && p.donor ? [h('dt', {}, t('donor')), h('dd', {}, p.donor.name, p.donor.phone ? [' · ', h('a', { href: 'tel:' + p.donor.phone }, p.donor.phone)] : null)] : null,
        p.team ? [h('dt', {}, t('team')), h('dd', {}, p.team.name)] : null,
        h('dt', {}, t('pledged_on')), h('dd', {}, fmtWhen(p.createdAt)),
        p.receivedAt ? [h('dt', {}, t('received_on')), h('dd', {}, t('received_x_on', { n: fmtNum(p.receivedQty), d: fmtWhen(p.receivedAt) }))] : null,
        p.note ? [h('dt', {}, t('note')), h('dd', {}, p.note)] : null),
      h('p', { class: 'xs muted' }, t('no_80g'))));
    if (d.isDonor && p.status === 'pledged') {
      out.append(h('div', { class: 'card stack' }, h('h2', {}, t('next_steps')), h('ol', { class: 'small', style: { margin: 0, paddingLeft: '20px', display: 'grid', gap: '6px' } },
        h('li', {}, p.method === 'courier' ? t('step_courier', { addr: p.need.dropoff }) : p.method === 'shop' ? t('step_shop') : t('step_drop', { addr: p.need.dropoff })),
        h('li', {}, t('step_code', { code: p.code })),
        h('li', {}, t('step_proof')))));
    }
    const acts = h('div', { class: 'btns no-print' },
      h('button', { class: 'btn', type: 'button', onclick: () => window.print() }, icon('print', 's'), t('print')),
      h('a', { class: 'btn', href: waLink(t('wa_slip', { n: p.qty, unit, item: p.need.title, org: p.org.name, code: p.code, addr: p.need.dropoff })), target: '_blank', rel: 'noopener' }, icon('share', 's'), t('share_wa')),
      p.method === 'shop' && p.need.shopUrl ? h('a', { class: 'btn', href: p.need.shopUrl, target: '_blank', rel: 'noopener noreferrer nofollow' }, icon('link', 's'), t('open_shop')) : null,
      d.isDonor && p.status === 'pledged' ? actBtn(t('cancel_pledge'), 'danger', async () => { if (!confirm(t('confirm_cancel_pledge'))) return; await api('POST', `/api/pledges/${p.id}/cancel`, {}); toast(t('pledge_cancelled')); rerun(); }) : null);
    out.append(acts);
    if (d.isStaff && p.status === 'pledged') {
      const holder = h('div', { class: 'card stack no-print' }, h('h2', {}, t('at_desk')), h('p', { class: 'small muted' }, t('at_desk_sub')));
      const acts2 = h('div', { class: 'btns' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => acts2.replaceChildren(receiveForm(p, rerun)) }, icon('check', 's'), t('mark_received')),
        actBtn(t('not_received'), '', async () => { if (!confirm(t('confirm_not_received'))) return; await api('POST', `/api/pledges/${p.id}/not-received`, {}); toast(t('saved')); rerun(); }));
      holder.append(acts2);
      out.append(holder);
    }
    if (d.isStaff && p.status === 'received') out.append(h('div', { class: 'card stack no-print' }, h('h2', {}, t('proof_for_donor')), h('p', { class: 'small muted' }, t('proof_for_donor_sub')), photoToggle(t('add_proof'), 'pledge', p.id, () => rerun(), { publicDefault: false })));
    if (d.photos.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('proof_photos')), gallery(d.photos)));
    else if (d.isDonor && p.status === 'received') out.append(h('p', { class: 'small muted' }, t('proof_soon')));
    return out;
  }

  function viewPledge(id) {
    return h('div', { class: 'page stack' }, liveRegion(['need'], async () => {
      try {
        const d = await api('GET', `/api/pledges/${id}`);
        if (d.isDonor) { try { localStorage.setItem('pa_slip_' + id, JSON.stringify({ ...d, savedAt: Date.now() })); } catch { /* full */ } }
        return d;
      } catch (err) {
        // A donor at the drop-off desk with no signal still sees the slip they opened before.
        if (err.status === 0) {
          const saved = localStorage.getItem('pa_slip_' + id);
          if (saved) { const d = JSON.parse(saved); d.offline = true; return d; }
        }
        throw err;
      }
    }, (d, rerun) => {
      const view = slipView(d, rerun);
      if (d.offline) view.prepend(h('div', { class: 'banner info' }, icon('wifi', 's'), h('div', {}, t('saved_copy', { when: fmtWhen(new Date(d.savedAt).toISOString()) }))));
      return view;
    }));
  }

  // NGO side: open needs, pledges to receive, done.
  function viewOrgNeeds(orgId) {
    const org = S.orgs.find((o) => o.id === orgId);
    if (!org) return Promise.resolve(h('div', { class: 'page' }, empty('alert', t('not_member'), t('not_member_sub'))));
    rememberOrg(orgId);
    const tabNames = ['open', 'pledges', 'done'];
    let tab = tabNames.includes(query().get('tab')) ? query().get('tab') : 'open';
    const body = h('div', {});
    const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
    const paint = () => {
      tabsEl.replaceChildren(...tabNames.map((k) => h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': k === tab ? 'true' : 'false', onclick: () => { tab = k; paint(); } }, t('ontab_' + k))));
      body.replaceChildren(tab === 'pledges' ? orgPledgesPanel(orgId) : orgNeedsPanel(orgId, tab === 'done'));
    };
    paint();
    return Promise.resolve(h('div', { class: 'page stack' },
      orgSwitch(ngos(['admin', 'staff', 'volunteer']), orgId, (id) => go(`#/org/${id}/needs`)),
      pageHead(t('our_needs'), org.name, isStaff(org) ? [h('a', { class: 'btn primary', href: `#/org/${orgId}/needs/new` }, icon('plus', 's'), t('post_need'))] : null),
      tabsEl, body));
  }
  function orgSwitch(list, current, onPick) {
    if (list.length < 2) return null;
    const sel = select('org', list.map((o) => [o.id, o.name]), current, { 'aria-label': t('organisation') });
    sel.addEventListener('change', () => { rememberOrg(sel.value); onPick(sel.value); });
    return h('div', { class: 'field' }, h('label', { for: sel.id || (sel.id = 'orgsw') }, t('working_for')), sel);
  }
  function orgNeedsPanel(orgId, done) {
    let cursor = null;
    const more = h('div', {});
    return liveRegion(['need'], async () => { cursor = null; return api('GET', `/api/orgs/${orgId}/needs?status=${done ? 'done' : 'open'}`); }, (d) => {
      const list = h('div', { class: 'list' });
      if (!d.needs.length) {
        const org = S.orgs.find((o) => o.id === orgId);
        return empty('box', done ? t('no_done_needs') : t('no_open_needs'), done ? '' : t('no_open_needs_sub'), !done && isStaff(org) ? [h('a', { class: 'btn primary', href: `#/org/${orgId}/needs/new` }, t('post_need'))] : null);
      }
      d.needs.forEach((n) => list.append(needCard(n, { showOrg: false })));
      cursor = d.cursor;
      const loadMore = async () => {
        const r = await api('GET', `/api/orgs/${orgId}/needs?status=${done ? 'done' : 'open'}&cursor=${cursor}`);
        r.needs.forEach((n) => list.append(needCard(n, { showOrg: false })));
        cursor = r.cursor;
        more.replaceChildren(...(cursor ? [actBtn(t('load_more'), 'block', loadMore)] : []));
      };
      more.replaceChildren(...(cursor ? [actBtn(t('load_more'), 'block', loadMore)] : []));
      return h('div', { class: 'stack' }, list, more);
    });
  }
  function orgPledgesPanel(orgId) {
    const org = S.orgs.find((o) => o.id === orgId);
    if (!isStaff(org)) return empty('user', t('staff_only'), t('staff_only_sub'));
    const st = { status: 'pledged', q: '' };
    const search = input('q', '', { type: 'search', placeholder: t('search_pledges'), 'aria-label': t('search_pledges') });
    const statusSel = select('status', [['pledged', t('pl_pledged')], ['received', t('pl_received')], ['all', t('all')]], 'pledged', { 'aria-label': t('status') });
    const box = h('div', {});
    let region;
    const mount = () => {
      region = liveRegion(['need'], () => api('GET', `/api/orgs/${orgId}/pledges?status=${st.status}&q=${encodeURIComponent(st.q)}`), (d, rerun) => {
        if (!d.pledges.length) return empty('box', st.q ? t('no_match') : t('no_pending_pledges'), st.q ? t('no_match_sub') : '');
        return h('div', { class: 'card divlist' }, d.pledges.map((p) => h('div', { class: 'stack' },
          h('a', { class: 'ptitle', href: `#/need/${p.needId}` }, p.need.title),
          staffPledgeRow(p, rerun))));
      });
      box.replaceChildren(region);
    };
    let timer;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { st.q = search.value.trim(); mount(); }, 350); });
    statusSel.addEventListener('change', () => { st.status = statusSel.value; mount(); });
    mount();
    return h('div', { class: 'stack' }, h('div', { class: 'filters' }, h('div', { class: 'search' }, icon('search'), search), statusSel), box);
  }

  async function viewNeedForm(orgId, needId) {
    let n = null;
    if (needId) {
      const d = await api('GET', `/api/needs/${needId}`);
      n = d.need;
      orgId = n.orgId;
    }
    const org = S.orgs.find((o) => o.id === orgId);
    if (!isStaff(org)) return h('div', { class: 'page' }, empty('user', t('staff_only'), t('staff_only_sub')));
    const full = await api('GET', `/api/orgs/${orgId}`);
    const f = n || {};
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      field(t('f_title'), input('title', f.title, { maxlength: 80, required: true, placeholder: t('title_ph') })),
      h('div', { class: 'grid2' },
        field(t('f_quantity'), input('quantity', f.quantity || '', { type: 'number', min: 1, max: 100000, inputmode: 'numeric', required: true })),
        field(t('f_unit'), input('unit', f.unit, { maxlength: 20, placeholder: t('unit_ph') }))),
      field(t('f_category'), select('category', CATEGORIES.map((c) => [c, t('cat_' + c)]), f.category || 'education')),
      field(t('f_spec'), textarea('spec', f.spec, { maxlength: 200, rows: 2, placeholder: t('spec_ph') }), t('spec_hint')),
      field(t('f_forWhom'), input('forWhom', f.forWhom, { maxlength: 120, placeholder: t('forwhom_ph') })),
      field(t('f_neededBy'), input('neededBy', f.neededBy || '', { type: 'date' })),
      field(t('f_dropoff'), textarea('dropoff', f.dropoff || full.org.address || '', { maxlength: 300, rows: 2 })),
      field(t('f_timings'), input('timings', f.timings, { maxlength: 120, placeholder: t('timings_ph') })),
      field(t('f_shopUrl'), input('shopUrl', f.shopUrl, { type: 'url', maxlength: 500, placeholder: 'https://', inputmode: 'url' }), t('shop_hint')),
      formError(),
      h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, needId ? t('save_changes') : t('post_need')), h('a', { class: 'btn quiet', href: needId ? `#/need/${needId}` : `#/org/${orgId}/needs` }, t('cancel'))));
    onSubmit(form, async (v) => {
      const body = { ...v, quantity: parseInt(v.quantity, 10) || v.quantity };
      if (!body.neededBy) body.neededBy = null;
      const r = needId ? await api('PATCH', `/api/needs/${needId}`, body) : await api('POST', `/api/orgs/${orgId}/needs`, body);
      toast(needId ? t('saved') : t('need_posted'));
      go(`#/need/${r.need.id}`);
    });
    // One sentence in any language fills the form; the person checks it before posting.
    const aiText = textarea('aitext', '', { rows: 2, maxlength: 300, placeholder: t('ai_ph') });
    const aiMsg = h('p', { class: 'small', 'aria-live': 'polite' });
    const aiBox = needId ? null : h('div', { class: 'card aibox stack' },
      h('div', { class: 'row' }, icon('sparkle'), h('b', {}, t('ai_t'))),
      h('p', { class: 'small muted' }, t('ai_sub')),
      field(t('ai_label'), aiText),
      h('div', { class: 'btns' }, actBtn(t('ai_fill'), '', async () => {
        aiMsg.textContent = '';
        const r = await api('POST', '/api/ai/need', { text: aiText.value });
        if (r.status !== 'ok') { aiMsg.textContent = t('ai_' + r.status); return; }
        const set = (name, val) => { const el = form.querySelector(`[name="${name}"]`); if (el && val !== undefined && val !== null && val !== '' && val !== 0) el.value = val; };
        set('title', r.fields.title); set('quantity', r.fields.quantity); set('unit', r.fields.unit); set('spec', r.fields.spec); set('forWhom', r.fields.forWhom); set('category', r.fields.category);
        aiMsg.textContent = t('ai_done');
        form.querySelector('[name=title]').focus();
      })), aiMsg);
    return h('div', { class: 'page stack' }, back(needId ? `#/need/${needId}` : `#/org/${orgId}/needs`, needId ? t('back_need') : t('our_needs')),
      pageHead(needId ? t('edit_need') : t('post_need'), org.name), aiBox, form);
  }

  // ---------- food ----------
  function foodCard(f, opts = {}) {
    const p0 = f.pickups && f.pickups[0];
    const card = h(opts.link ? 'a' : 'div', { class: 'card ncard fcard' + (['delivered', 'expired', 'cancelled'].includes(f.state) ? ' calm' : ''), href: opts.link ? `#/food/${f.id}` : null },
      h('div', { class: 'row between wrap' }, h('div', { class: 'org' }, h('span', {}, f.donorName)), stateChip(f.state)),
      h('div', { class: 't' }, f.dishes),
      h('div', { class: 'row wrap', style: { gap: '8px 16px' } },
        h('span', { class: 'qtybig' }, opts.remaining && f.state === 'open' ? t('left_of', { r: fmtNum(f.remaining), q: fmtNum(f.qty), unit: unitWord(f.unit, f.qty) }) : `${fmtNum(f.qty)} ${unitWord(f.unit, f.qty)}`),
        dietMark(f.diet), ['open', 'claimed', 'moving'].includes(f.state) ? clock(f) : null),
      h('div', { class: 'meta' },
        h('span', {}, icon('pin'), [f.area, f.city].filter(Boolean).join(', ')),
        f.distanceKm !== undefined && f.distanceKm !== null ? h('span', {}, t('km_away', { n: f.distanceKm })) : null,
        h('span', {}, icon('clock'), t('cooked_at', { t: fmtTime(f.cookedAt) }))),
      p0 && opts.showPickup ? h('div', { class: 'row wrap small' }, sameAsState(f.state, p0.status) ? null : pickChip(p0.status), p0.volunteer ? h('span', { class: 'muted' }, p0.isMine ? t('vol_you') : t('vol_x', { name: p0.volunteer.name })) : null) : null);
    if (opts.extra) card.append(opts.extra);
    if (!opts.link) card.append(h('a', { class: 'morelink', href: `#/food/${f.id}` }, t('open_details'), icon('chev', 's')));
    return card;
  }

  // Where the food is and who to call: on the food page, and on a volunteer's pickup card while they are on the way.
  function mapHref(f) {
    return `https://www.google.com/maps/search/?api=1&query=${f.lat !== null && f.lat !== undefined ? `${f.lat},${f.lng}` : encodeURIComponent(f.address + ', ' + f.city)}`;
  }
  function goButtons(f) {
    return h('div', { class: 'btns' },
      h('a', { class: 'btn sm', href: mapHref(f), target: '_blank', rel: 'noopener' }, icon('map', 's'), t('open_maps')),
      f.contactPhone ? h('a', { class: 'btn sm', href: 'tel:' + f.contactPhone }, icon('phone', 's'), t('call')) : null);
  }

  function claimForm(f, org, rerun) {
    const cap = f.unit === 'kg' ? org.capKg : org.capPlates;
    const max = Math.max(1, Math.min(f.remaining, cap || f.remaining));
    const form = h('form', { class: 'inline-form', novalidate: true },
      h('div', { class: 'field' }, h('div', { class: 'lab' }, t('claim_how_many', { unit: unitWord(f.unit, 2) })), qtyInput('qty', max, 1, Math.max(1, f.remaining)),
        h('div', { class: 'hint' }, cap ? t('capacity_hint', { n: fmtNum(cap), unit: unitWord(f.unit, cap) }) : t('capacity_none')), h('div', { class: 'err' })),
      formError(),
      h('div', { class: 'btns' }, h('button', { class: 'btn food', type: 'submit' }, t('claim_food')), h('button', { class: 'btn quiet', type: 'button', onclick: () => { form.remove(); rerun(); } }, t('cancel'))));
    onSubmit(form, async (v) => {
      await api('POST', `/api/food/${f.id}/claim`, { orgId: org.id, qty: parseInt(v.qty, 10) });
      toast(t('claimed_toast'));
      form.remove();
      rerun();
    });
    return form;
  }

  function orgFoodPanel(org) {
    return liveRegion(['food', 'org'], () => api('GET', `/api/orgs/${org.id}/food`), (d, rerun) => {
      const o = d.org;
      const out = h('div', { class: 'stack-l' });
      if (o.status !== 'verified') out.append(h('div', { class: 'banner warn' }, icon('alert', 's'), h('div', {}, t('claim_needs_verified'))));
      else if (!o.acceptsCooked) out.append(h('div', { class: 'banner info' }, icon('alert', 's'), h('div', {}, t('claim_needs_cooked'), ' ', h('a', { href: `#/org/${org.id}/settings` }, t('open_profile')))));
      const canClaim = o.status === 'verified' && o.acceptsCooked && (o.myRole === 'admin' || o.myRole === 'staff');
      out.append(h('section', { class: 'stack' },
        h('div', { class: 'section-h' }, h('h2', {}, t('surplus_near', { city: o.city })), h('span', { class: 'chip food' }, t('live'))),
        d.nearby.length ? h('div', { class: 'list' }, d.nearby.map((f) => {
          const extra = h('div', {});
          if (f.claimedByUs) extra.append(h('p', { class: 'small' }, icon('check', 's'), ' ', t('claimed_by_you')));
          else if (canClaim) extra.append(h('div', { class: 'btns', style: { marginTop: '4px' } }, h('button', { class: 'btn food', type: 'button', onclick: (e) => { e.target.closest('.btns').replaceWith(claimForm(f, o, rerun)); } }, t('claim_food'))));
          return foodCard(f, { extra, remaining: true });
        })) : empty('bowl', t('no_surplus'), t('no_surplus_sub'))));
      out.append(h('section', { class: 'stack' },
        h('div', { class: 'section-h' }, h('h2', {}, t('our_pickups'))),
        d.active.length ? h('div', { class: 'list' }, d.active.map((f) => {
          const p = f.pickups.find((x) => ['claimed', 'on_way', 'picked_up'].includes(x.status));
          const extra = h('div', { class: 'stack', style: { marginTop: '4px' } });
          if (p) {
            extra.append(h('div', { class: 'row wrap small' }, sameAsState(f.state, p.status) ? null : pickChip(p.status), h('span', {}, t('our_share', { n: fmtNum(p.qty), unit: unitWord(f.unit, p.qty) })), p.volunteer ? h('span', { class: 'muted' }, t('vol_x', { name: p.volunteer.name })) : null));
            const btns = h('div', { class: 'btns' });
            if (p.status === 'claimed') btns.append(actBtn(t('i_will_pick'), 'primary sm', async () => { await api('POST', `/api/pickups/${p.id}/accept`, {}); toast(t('accepted_toast')); rerun(); }));
            if (p.status !== 'picked_up' && (o.myRole === 'admin' || o.myRole === 'staff')) btns.append(actBtn(t('cancel_claim'), 'danger sm', async () => { if (!confirm(t('confirm_cancel_claim'))) return; await api('POST', `/api/pickups/${p.id}/cancel`, {}); toast(t('claim_cancelled')); rerun(); }));
            extra.append(btns);
          }
          return foodCard(f, { extra });
        })) : h('p', { class: 'muted small' }, t('no_active_pickups'))));
      if (d.recent.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('recent_pickups')), h('div', { class: 'list' }, d.recent.map((f) => foodCard(f, { link: true, showPickup: true })))));
      return out;
    });
  }

  function taskActions(f, p, rerun) {
    const btns = h('div', { class: 'stack', style: { marginTop: '4px' } });
    if (p.status === 'claimed' && !p.volunteer) {
      btns.append(h('div', { class: 'btns' }, actBtn(t('i_will_pick'), 'primary', async () => { await api('POST', `/api/pickups/${p.id}/accept`, {}); toast(t('accepted_toast')); rerun(); })));
    } else if (p.isMine && p.status === 'on_way') {
      const b = h('div', { class: 'btns' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => b.replaceWith(pickedForm(f, p, rerun)) }, icon('check', 's'), t('mark_picked')),
        actBtn(t('cant_go'), 'danger', async () => { if (!confirm(t('confirm_release'))) return; await api('POST', `/api/pickups/${p.id}/release`, {}); toast(t('released_toast')); rerun(); }));
      btns.append(b);
    } else if (p.isMine && p.status === 'picked_up') {
      const b = h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'button', onclick: () => b.replaceWith(deliveredForm(f, p, rerun)) }, icon('check', 's'), t('mark_delivered')));
      btns.append(b);
    }
    return btns;
  }
  function pickedForm(f, p, rerun) {
    const file = h('input', { type: 'file', name: 'photo', accept: 'image/*', capture: 'environment', class: 'input' });
    const form = h('form', { class: 'inline-form', novalidate: true },
      h('div', { class: 'guide' }, t('picked_guide')),
      field(t('photo_optional'), file),
      check('consent', t('photo_consent'), t('photo_consent_sub'), false),
      field(t('note_optional'), input('note', '', { maxlength: 200, placeholder: t('picked_note_ph') })),
      formError(),
      h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, t('confirm_picked')), h('button', { class: 'btn quiet', type: 'button', onclick: () => { form.remove(); rerun(); } }, t('cancel'))));
    onSubmit(form, async (v) => {
      if (file.files[0] && !v.consent) throw { data: { field: 'consent' }, code: 'consent' };
      await api('POST', `/api/pickups/${p.id}/picked`, { note: v.note });
      if (file.files[0]) {
        const blob = await shrink(file.files[0]).catch(() => null);
        if (blob) await api('POST', `/api/photos?refType=pickup&refId=${p.id}&consent=1&public=0`, blob).catch((e) => toast(errText(e), 'bad'));
      }
      toast(t('picked_toast'));
      form.remove();
      rerun();
    });
    return form;
  }
  function deliveredForm(f, p, rerun) {
    const file = h('input', { type: 'file', name: 'photo', accept: 'image/*', capture: 'environment', class: 'input' });
    const form = h('form', { class: 'inline-form', novalidate: true },
      field(t('people_served'), input('peopleServed', '', { type: 'number', min: 1, max: 20000, inputmode: 'numeric', required: true }), t('people_served_hint')),
      h('div', { class: 'guide' }, h('b', {}, t('photo_rule_t')), ' ', t('photo_rule')),
      field(t('photo_optional'), file),
      check('consent', t('photo_consent'), t('photo_consent_sub'), false),
      field(t('note_optional'), input('note', '', { maxlength: 200 })),
      formError(),
      h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, t('confirm_delivered')), h('button', { class: 'btn quiet', type: 'button', onclick: () => { form.remove(); rerun(); } }, t('cancel'))));
    onSubmit(form, async (v) => {
      if (file.files[0] && !v.consent) throw { data: { field: 'consent' }, code: 'consent' };
      await api('POST', `/api/pickups/${p.id}/delivered`, { peopleServed: parseInt(v.peopleServed, 10) || v.peopleServed, note: v.note });
      if (file.files[0]) {
        const blob = await shrink(file.files[0]).catch(() => null);
        if (blob) await api('POST', `/api/photos?refType=delivery&refId=${p.id}&consent=1&public=0`, blob).catch((e) => toast(errText(e), 'bad'));
      }
      toast(t('delivered_toast'));
      form.remove();
      rerun();
    });
    return form;
  }

  function tasksFullPanel() {
    return liveRegion(['food'], () => api('GET', '/api/me/tasks'), (d, rerun) => {
      const out = h('div', { class: 'stack-l' });
      out.append(h('section', { class: 'stack' }, h('h2', {}, t('your_pickups')),
        d.mine.length ? h('div', { class: 'list' }, d.mine.map((f) => {
          const p = f.pickups[0];
          const extra = h('div', { class: 'stack' });
          if (p && p.status === 'on_way' && f.address) {
            extra.append(h('div', { class: 'goto' }, icon('pin', 's'), h('div', {}, h('b', {}, f.address), f.notes ? h('div', { class: 'small muted' }, f.notes) : null)), goButtons(f));
          }
          extra.append(taskActions(f, p, rerun));
          return foodCard(f, { extra, showPickup: true });
        }))
          : h('p', { class: 'muted small' }, t('no_my_pickups'))));
      out.append(h('section', { class: 'stack' }, h('div', { class: 'section-h' }, h('h2', {}, t('pickups_to_take')), h('span', { class: 'chip food' }, t('live'))),
        d.open.length ? h('div', { class: 'list' }, d.open.map((f) => foodCard(f, { extra: taskActions(f, f.pickups[0], rerun) })))
          : empty('bike', t('no_open_tasks'), t('no_open_tasks_sub'))));
      if (d.done.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('your_past_runs')), h('div', { class: 'list' }, d.done.map((f) => foodCard(f, { link: true, showPickup: true })))));
      return out;
    });
  }

  function myFoodPanel() {
    return liveRegion(['food'], () => api('GET', '/api/me/food'), (d) => {
      if (!d.posts.length) return empty('bowl', t('no_food_posts'), t('no_food_posts_sub'), [h('a', { class: 'btn food', href: '#/food/new' }, t('post_food'))]);
      return h('div', { class: 'list' }, d.posts.map((f) => foodCard(f, { link: true, showPickup: true })));
    });
  }

  // Signed out: what food rescue is and how to start, instead of a bare sign-in wall.
  function viewAnonFood() {
    const step = (n, title, sub) => h('li', {}, h('span', { class: 'mk num' }, String(n)), h('b', {}, title), h('span', {}, sub));
    return h('div', { class: 'page stack-l' },
      pageHead(t('food_h1'), t('food_sub')),
      h('div', { class: 'card pad-l stack' }, h('h2', {}, t('food_how_t')),
        h('ol', { class: 'steps numbered' },
          step(1, t('food_how_1'), t('food_how_1_sub')),
          step(2, t('food_how_2'), t('food_how_2_sub')),
          step(3, t('food_how_3'), t('food_how_3_sub')))),
      h('div', { class: 'actions' },
        h('a', { class: 'action foodish', href: '#/signup?next=' + encodeURIComponent('#/food/new') }, h('div', { class: 'dot' }, icon('bowl')), h('div', {}, h('b', {}, t('post_food')), h('span', {}, t('food_anon_caterer')))),
        h('a', { class: 'action haldi', href: '#/signup?next=' + encodeURIComponent('#/org/new/ngo') }, h('div', { class: 'dot' }, icon('shield')), h('div', {}, h('b', {}, t('register_ngo')), h('span', {}, t('food_anon_ngo')))),
        h('a', { class: 'action', href: '#/demo' }, h('div', { class: 'dot' }, icon('flag')), h('div', {}, h('b', {}, t('try_demo')), h('span', {}, t('try_demo_sub'))))),
      h('p', { class: 'small muted' }, t('have_account'), ' ', h('a', { href: '#/signin?next=' + encodeURIComponent('#/food') }, t('sign_in'))));
  }

  function viewFood() {
    if (!S.me) return viewAnonFood();
    const staffNgos = ngos(['admin', 'staff']);
    const memberNgos = ngos();
    const tabs = [];
    if (staffNgos.length) tabs.push('near');
    if (memberNgos.length) tabs.push('tasks');
    tabs.push('mine');
    let tab = tabs.includes(query().get('tab')) ? query().get('tab') : tabs[0];
    let org = pickOrg(staffNgos);
    const body = h('div', {});
    const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
    const paint = () => {
      S.regions = S.regions.filter((r) => r.box.isConnected);
      tabsEl.replaceChildren(...tabs.map((k) => h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': k === tab ? 'true' : 'false', onclick: () => { tab = k; history.replaceState(null, '', '#/food?tab=' + k); paint(); } }, t('ftab_' + k))));
      if (tab === 'near') body.replaceChildren(h('div', { class: 'stack' }, orgSwitch(staffNgos, org.id, (id) => { org = staffNgos.find((o) => o.id === id); paint(); }), orgFoodPanel(org)));
      else if (tab === 'tasks') body.replaceChildren(tasksFullPanel());
      else body.replaceChildren(myFoodPanel());
    };
    paint();
    return h('div', { class: 'page stack' },
      // For shelter staff and volunteers the job here is claiming and picking up, so posting food is the quieter button.
      pageHead(t('food_h1'), t('food_sub'), [h('a', { class: memberNgos.length ? 'btn' : 'btn food', href: '#/food/new' }, icon('plus', 's'), t('post_food'))]),
      tabs.length > 1 ? tabsEl : null, body);
  }

  function localTime(date) {
    return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  }
  // Turns a time picked today into a full date: a cooking time later than now was yesterday,
  // a pickup time earlier than now is tomorrow (just after midnight).
  function timeToIso(hhmm, kind) {
    const [hh, mm] = String(hhmm || '').split(':').map(Number);
    if (!Number.isInteger(hh) || !Number.isInteger(mm)) return '';
    const d = new Date();
    d.setHours(hh, mm, 0, 0);
    if (kind === 'cooked' && d.getTime() > Date.now() + 5 * 60000) d.setDate(d.getDate() - 1);
    if (kind === 'pickup' && d.getTime() < Date.now() - 60 * 60000) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }

  function viewFoodNew() {
    const me = S.me;
    const now = new Date();
    const cooked = new Date(now.getTime() - 30 * 60000);
    const pickup = new Date(Math.min(now.getTime() + 2 * 3600000, cooked.getTime() + 4 * 3600000 - 5 * 60000));
    let coords = null;
    const locMsg = h('span', { class: 'small muted', 'aria-live': 'polite' });
    const locBtn = h('button', { type: 'button', class: 'btn sm', onclick: () => {
      if (!navigator.geolocation) { locMsg.textContent = t('loc_unavailable'); return; }
      locMsg.textContent = t('loc_finding');
      navigator.geolocation.getCurrentPosition((pos) => { coords = { lat: pos.coords.latitude, lng: pos.coords.longitude }; locMsg.textContent = t('loc_added'); },
        () => { locMsg.textContent = t('loc_denied'); }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
    } }, icon('pin', 's'), t('use_location'));
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      field(t('f_donorName'), input('donorName', me.donorName || me.name, { maxlength: 80, required: true }), t('donor_name_hint')),
      field(t('f_dishes'), input('dishes', '', { maxlength: 200, required: true, placeholder: t('dishes_ph') })),
      seg('diet', [['veg', t('diet_veg'), h('span', { class: 'diet veg', 'aria-hidden': 'true' })], ['nonveg', t('diet_nonveg'), h('span', { class: 'diet nonveg', 'aria-hidden': 'true' })], ['egg', t('diet_egg'), h('span', { class: 'diet egg', 'aria-hidden': 'true' })]], 'veg', t('f_diet')),
      h('div', { class: 'grid2' },
        field(t('f_qty'), input('qty', '', { type: 'number', min: 1, max: 5000, inputmode: 'numeric', required: true })),
        seg('unit', [['plates', t('plates')], ['kg', t('kg')]], 'plates', t('f_unit'))),
      h('div', { class: 'grid2' },
        field(t('f_cookedAt'), input('cookedAt', localTime(cooked), { type: 'time', required: true }), t('cooked_hint')),
        field(t('f_pickupBy'), input('pickupBy', localTime(pickup), { type: 'time', required: true }), t('pickup_hint'))),
      h('div', { class: 'grid2' },
        field(t('f_city'), input('city', me.city || '', { maxlength: 60, required: true, list: 'cities-dl', autocomplete: 'address-level2' })),
        field(t('f_area'), input('area', me.area || '', { maxlength: 60, required: true, placeholder: t('area_ph') }))),
      field(t('f_address'), textarea('address', '', { maxlength: 300, rows: 2, required: true, placeholder: t('address_ph') }), t('address_hint')),
      h('div', { class: 'row wrap' }, locBtn, locMsg),
      field(t('f_contactPhone'), input('contactPhone', me.phone || '', { type: 'tel', maxlength: 20, required: true, inputmode: 'tel', autocomplete: 'tel' }), t('phone_hint')),
      field(t('note_optional'), input('notes', '', { maxlength: 300, placeholder: t('food_note_ph') })),
      h('fieldset', { class: 'field', style: { border: 0, padding: 0, margin: 0 } }, h('legend', { class: 'lab', style: { marginBottom: '8px' } }, t('safety_t')),
        h('div', { class: 'checks', 'data-name': 'safety' },
          check('fresh', t('safe_fresh'), t('safe_fresh_sub')),
          check('covered', t('safe_covered'), t('safe_covered_sub')),
          check('untouched', t('safe_untouched'), t('safe_untouched_sub')),
          check('packed', t('safe_packed'), t('safe_packed_sub'))),
        h('input', { type: 'hidden', name: 'safety' }), h('div', { class: 'err' })),
      formError(),
      h('button', { class: 'btn food block', type: 'submit' }, t('post_food_btn')),
      h('datalist', { id: 'cities-dl' }, ['Mumbai', 'Thane', 'Navi Mumbai', 'Pune', 'Palghar', 'Delhi', 'Bengaluru', 'Hyderabad', 'Chennai', 'Kolkata', 'Ahmedabad', 'Surat', 'Vadodara', 'Jaipur', 'Lucknow', 'Indore', 'Nagpur', 'Bhopal', 'Patna', 'Chandigarh'].map((c) => h('option', { value: c }))));
    onSubmit(form, async (v) => {
      if (!(v.fresh && v.covered && v.untouched && v.packed)) throw { code: 'safety', data: { field: 'safety' } };
      const body = {
        donorName: v.donorName, dishes: v.dishes, diet: v.diet, qty: parseInt(v.qty, 10) || v.qty, unit: v.unit,
        cookedAt: timeToIso(v.cookedAt, 'cooked'), pickupBy: timeToIso(v.pickupBy, 'pickup'), city: v.city, area: v.area, address: v.address,
        contactPhone: v.contactPhone, notes: v.notes, safety: { fresh: true, covered: true, untouched: true, packed: true },
      };
      if (coords) Object.assign(body, coords);
      const r = await api('POST', '/api/food', body);
      toast(t('food_posted'));
      if (!S.me.city) { S.me.city = v.city; connectLive(); }
      go(`#/food/${r.food.id}`);
    });
    return h('div', { class: 'page stack' }, back('#/food', t('food_h1')), pageHead(t('post_food'), t('post_food_page_sub')), form);
  }

  function foodSteps(f, p) {
    const st = p ? p.status : null;
    const order = ['claimed', 'on_way', 'picked_up', 'delivered'];
    const reached = st ? order.indexOf(st) : -1;
    const stopped = st === 'missed' || st === 'cancelled' || (!p && (f.state === 'expired' || f.state === 'cancelled'));
    const li = (done, now, title, sub) => h('li', { class: done ? 'done' : now ? 'now' : '' }, h('span', { class: 'mk' }, done ? icon('check') : null), h('b', {}, title), sub ? h('span', {}, sub) : null);
    const items = [li(true, false, t('step_posted'), fmtWhen(f.createdAt))];
    items.push(li(reached >= 0, !p && f.state === 'open', p ? t('step_claimed_by', { org: p.org ? p.org.name : '' }) : t('step_waiting_claim'), p ? fmtWhen(p.createdAt) : null));
    items.push(li(reached >= 1, reached === 0, reached >= 1 && p.volunteer ? t('step_vol', { name: p.volunteer.name }) : t('step_vol_wait'), p && p.acceptedAt ? fmtWhen(p.acceptedAt) : null));
    items.push(li(reached >= 2, reached === 1, t('step_picked'), p && p.pickedAt ? fmtWhen(p.pickedAt) : null));
    items.push(li(reached >= 3, reached === 2, t('step_delivered'), p && p.deliveredAt ? t('served_when', { n: fmtNum(p.peopleServed), when: fmtWhen(p.deliveredAt) }) : null));
    if (stopped) items.push(h('li', { class: 'stop' }, h('span', { class: 'mk' }, icon('x')), h('b', {}, st ? t('ps_' + st) : t('fs_' + f.state)), h('span', {}, st === 'missed' ? t('missed_sub') : f.state === 'expired' ? t('expired_sub') : '')));
    return h('ol', { class: 'steps' }, items);
  }

  function viewFoodOne(id) {
    return h('div', { class: 'page stack' }, liveRegion(['food'], () => api('GET', `/api/food/${id}`), (d, rerun) => {
      const f = d.food;
      const out = h('div', { class: 'stack-l' });
      out.append(h('div', {}, back('#/food', t('food_h1')),
        h('div', { class: 'row between wrap' }, h('span', { class: 'small muted' }, f.donorName), stateChip(f.state)),
        h('h1', { style: { marginTop: '6px' } }, f.dishes),
        h('div', { class: 'row wrap', style: { marginTop: '10px', gap: '8px 16px' } }, h('span', { class: 'qtybig' }, `${fmtNum(f.qty)} ${unitWord(f.unit, f.qty)}`), dietMark(f.diet), clock(f))));
      if (f.state === 'expired') out.append(h('div', { class: 'banner info' }, icon('clock', 's'), h('div', {}, h('b', {}, t('fs_expired')), ' ', t('expired_sub'))));
      if (f.state === 'cancelled') out.append(h('div', { class: 'banner info' }, icon('x', 's'), h('div', {}, t('food_cancelled_note'))));
      out.append(h('div', { class: 'card' }, h('dl', { class: 'kv' },
        h('dt', {}, t('cooked')), h('dd', {}, fmtWhen(f.cookedAt)),
        h('dt', {}, t('pickup_until')), h('dd', {}, fmtWhen(f.pickupBy)),
        h('dt', {}, t('area')), h('dd', {}, [f.area, f.city].filter(Boolean).join(', ')),
        f.address ? [h('dt', {}, t('address')), h('dd', {}, f.address)] : null,
        f.contactPhone ? [h('dt', {}, t('phone')), h('dd', {}, h('a', { href: 'tel:' + f.contactPhone }, f.contactPhone))] : null,
        f.notes ? [h('dt', {}, t('note')), h('dd', {}, f.notes)] : null,
        f.state === 'open' || f.remaining ? [h('dt', {}, t('still_open')), h('dd', {}, `${fmtNum(f.remaining)} ${unitWord(f.unit, f.remaining)}`)] : null),
        f.address ? h('div', { style: { marginTop: '12px' } }, goButtons(f)) : null));
      // Claim right here, for a verified NGO in the same city.
      const eligible = ngos(['admin', 'staff']).filter((o) => o.status === 'verified' && o.acceptsCooked && o.citySlug === citySlug(f.city));
      const mineClaimed = f.pickups.some((p) => p.myRole && !['cancelled', 'missed'].includes(p.status));
      if (f.state === 'open' && !f.isMine && eligible.length && !mineClaimed) {
        const holder = h('div', { class: 'card stack' }, h('h2', {}, t('claim_this')), h('p', { class: 'small muted' }, t('claim_this_sub')));
        const capOrg = eligible[0];
        holder.append(h('div', { class: 'btns' }, actBtn(t('claim_food'), 'food', async (b) => {
          const full = await api('GET', `/api/orgs/${capOrg.id}`);
          b.closest('.btns').replaceWith(claimForm(f, { id: capOrg.id, capPlates: full.org.capPlates, capKg: full.org.capKg }, rerun));
        })));
        out.append(holder);
      }
      if (f.pickups.length) {
        for (const p of f.pickups) {
          const card = h('div', { class: 'card stack' },
            h('div', { class: 'row between wrap' }, h('h2', {}, p.org ? p.org.name : t('pickup')), pickChip(p.status)),
            h('p', { class: 'small muted' }, t('their_share', { n: fmtNum(p.qty), unit: unitWord(f.unit, p.qty) })),
            p.volunteer && p.volunteer.phone && !p.isMine ? h('div', { class: 'btns' }, h('a', { class: 'btn sm', href: 'tel:' + p.volunteer.phone }, icon('phone', 's'), t('call_x', { name: first(p.volunteer.name) }))) : null,
            foodSteps(f, p));
          const canAct = p.isMine || (p.myRole && ['claimed'].includes(p.status));
          if (canAct) card.append(taskActions(f, p, rerun));
          if ((p.myRole === 'admin' || p.myRole === 'staff') && ['claimed', 'on_way'].includes(p.status)) {
            card.append(h('div', { class: 'btns' }, actBtn(t('cancel_claim'), 'danger sm', async () => { if (!confirm(t('confirm_cancel_claim'))) return; await api('POST', `/api/pickups/${p.id}/cancel`, {}); toast(t('claim_cancelled')); rerun(); })));
          }
          out.append(card);
        }
      } else {
        out.append(h('div', { class: 'card stack' }, h('h2', {}, t('progress')), foodSteps(f, null)));
      }
      if (f.otherPickups > 0) out.append(h('p', { class: 'small muted' }, t('other_pickups', { n: f.otherPickups })));
      if (d.photos.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('photos')), gallery(d.photos)));
      const shareText = t('wa_food', { dishes: f.dishes, n: f.qty, unit: unitWord(f.unit, f.qty), state: t('fs_' + f.state), area: f.area });
      out.append(h('div', { class: 'btns no-print' },
        h('a', { class: 'btn', href: waLink(shareText + ' ' + ORIGIN + '/app#/food/' + f.id), target: '_blank', rel: 'noopener' }, icon('share', 's'), t('share_wa')),
        f.isMine && f.status === 'open' && ['open', 'claimed', 'moving'].includes(f.state) ? actBtn(t('cancel_post'), 'danger', async () => { if (!confirm(t('confirm_cancel_post'))) return; await api('POST', `/api/food/${f.id}/cancel`, {}); toast(t('post_cancelled')); rerun(); }) : null));
      return out;
    }));
  }

  // ---------- organisations ----------
  function orgForm(kind, o, submitLabel, onSave) {
    o = o || {};
    let coords = o.lat !== undefined && o.lat !== null ? { lat: o.lat, lng: o.lng } : null;
    const locMsg = h('span', { class: 'small muted', 'aria-live': 'polite' }, coords ? t('loc_saved') : '');
    const types = (kind === 'ngo' ? NGO_TYPES : TEAM_TYPES).map((x) => [x, t((kind === 'ngo' ? 'ot_' : 'tt_') + x)]);
    const cooked = check('acceptsCooked', t('accepts_cooked'), t('accepts_cooked_sub'), o.acceptsCooked);
    const capWrap = h('div', { class: 'grid2' },
      field(t('f_capPlates'), input('capPlates', o.capPlates || 0, { type: 'number', min: 0, max: 5000, inputmode: 'numeric' }), t('cap_hint')),
      field(t('f_capKg'), input('capKg', o.capKg || 0, { type: 'number', min: 0, max: 2000, inputmode: 'numeric' })));
    capWrap.hidden = !o.acceptsCooked;
    cooked.querySelector('input').addEventListener('change', (e) => { capWrap.hidden = !e.target.checked; });
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      field(t(kind === 'ngo' ? 'f_orgName' : 'f_teamName'), input('name', o.name, { maxlength: 80, required: true })),
      field(t('f_orgType'), select('orgType', types, o.orgType)),
      h('div', { class: 'grid2' },
        field(t('f_city'), input('city', o.city || (S.me && S.me.city) || '', { maxlength: 60, required: true, list: 'org-cities' })),
        field(t('f_area'), input('area', o.area, { maxlength: 60 }))),
      kind === 'ngo' ? field(t('f_address'), textarea('address', o.address, { maxlength: 300, rows: 2 }), t('org_address_hint')) : null,
      kind === 'ngo' ? field(t('f_phone'), input('phone', o.phone, { type: 'tel', maxlength: 20, inputmode: 'tel' })) : null,
      field(t('f_about'), textarea('about', o.about, { maxlength: 600, rows: 3 })),
      kind === 'ngo' ? h('fieldset', { class: 'field', style: { border: 0, padding: 0, margin: 0 } }, h('legend', { class: 'lab', style: { marginBottom: '8px' } }, t('we_accept')),
        h('div', { class: 'checks' }, check('acceptsItems', t('accepts_items'), t('accepts_items_sub'), o.acceptsItems !== false), check('acceptsRation', t('accepts_ration'), '', o.acceptsRation), cooked)) : null,
      kind === 'ngo' ? capWrap : null,
      kind === 'ngo' ? h('div', { class: 'stack' }, h('div', { class: 'lab small' }, t('reg_t')), h('p', { class: 'xs muted' }, t('reg_sub')),
        h('div', { class: 'grid2' }, field(t('f_darpanId'), input('darpanId', o.darpanId, { maxlength: 30, placeholder: 'MH/2018/0123456', autocapitalize: 'characters' })),
          field(t('f_reg12a'), input('reg12a', o.reg12a, { maxlength: 40 }))), field(t('f_reg80g'), input('reg80g', o.reg80g, { maxlength: 40 }))) : null,
      kind === 'ngo' ? h('div', { class: 'row wrap' }, h('button', { type: 'button', class: 'btn sm', onclick: () => {
        if (!navigator.geolocation) { locMsg.textContent = t('loc_unavailable'); return; }
        locMsg.textContent = t('loc_finding');
        navigator.geolocation.getCurrentPosition((pos) => { coords = { lat: pos.coords.latitude, lng: pos.coords.longitude }; locMsg.textContent = t('loc_added'); }, () => { locMsg.textContent = t('loc_denied'); }, { timeout: 10000, maximumAge: 300000 });
      } }, icon('pin', 's'), t('use_location_org')), locMsg) : null,
      formError(),
      h('button', { class: 'btn primary block', type: 'submit' }, submitLabel),
      h('datalist', { id: 'org-cities' }, ['Mumbai', 'Thane', 'Navi Mumbai', 'Pune', 'Palghar', 'Delhi', 'Bengaluru', 'Hyderabad', 'Chennai', 'Kolkata', 'Ahmedabad', 'Surat', 'Jaipur', 'Lucknow', 'Indore', 'Nagpur'].map((c) => h('option', { value: c }))));
    onSubmit(form, async (v) => {
      const body = { ...v, kind, capPlates: parseInt(v.capPlates, 10) || 0, capKg: parseInt(v.capKg, 10) || 0 };
      if (coords) Object.assign(body, coords);
      await onSave(body);
    });
    return form;
  }

  function viewOrgNew(kind) {
    const form = orgForm(kind, null, kind === 'ngo' ? t('register_btn') : t('create_team_btn'), async (body) => {
      const r = await api('POST', '/api/orgs', body);
      await loadMe();
      rememberOrg(r.org.id);
      renderShell();
      connectLive();
      go(`#/org/${r.org.id}/settings?created=1`);
    });
    return h('div', { class: 'page stack' }, back('#/more', t('nav_more')),
      pageHead(kind === 'ngo' ? t('register_ngo') : t('create_team'), kind === 'ngo' ? t('register_page_sub') : t('team_page_sub')),
      kind === 'ngo' ? h('div', { class: 'banner info' }, icon('shield', 's'), h('div', {}, t('verify_explain'))) : null, form);
  }

  function publicShare(o) {
    const url = `${ORIGIN}/n/${o.slug}`;
    return h('div', { class: 'card stack' }, h('h2', {}, t('public_page')), h('p', { class: 'small muted' }, t('public_page_sub')),
      h('div', { class: 'qrbox' }, h('img', { src: `/api/public/orgs/${o.slug}/qr.svg`, alt: t('qr_alt', { org: o.name }), width: 148, height: 148 }),
        h('div', { class: 'stack grow' }, h('a', { href: url, class: 'small' }, url.replace(/^https?:\/\//, '')),
          h('div', { class: 'btns' },
            h('a', { class: 'btn sm', href: waLink(t('wa_org', { org: o.name }) + ' ' + url), target: '_blank', rel: 'noopener' }, icon('share', 's'), t('share_wa')),
            h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(url); toast(t('copied')); } catch { toast(t('copy_failed'), 'bad'); } } }, icon('copy', 's'), t('copy_link')),
            h('a', { class: 'btn sm', href: `/api/public/orgs/${o.slug}/qr.svg`, download: `${o.slug}-qr.svg` }, icon('download', 's'), t('download_qr'))))));
  }

  async function viewOrgSettings(orgId) {
    const d = await api('GET', `/api/orgs/${orgId}`);
    const o = d.org;
    rememberOrg(orgId);
    const admin = o.myRole === 'admin';
    const out = h('div', { class: 'page stack-l' });
    out.append(h('div', {}, back('#/more', t('nav_more')), pageHead(o.name, t((o.kind === 'ngo' ? 'ot_' : 'tt_') + o.orgType) + ' · ' + [o.area, o.city].filter(Boolean).join(', '),
      [o.kind === 'ngo' ? h('a', { class: 'btn', href: `#/org/${orgId}/needs` }, t('our_needs')) : null, h('a', { class: 'btn', href: `#/org/${orgId}/people` }, icon('users', 's'), t('people')), h('a', { class: 'btn', href: `#/impact/${orgId}` }, icon('chart', 's'), t('nav_impact'))])));
    if (query().get('created') === '1') {
      out.append(h('div', { class: 'banner ok' }, icon('check', 's'), h('div', {}, h('b', {}, t(o.kind === 'ngo' ? 'created_ngo' : 'created_team')), ' ', t(o.kind === 'ngo' ? 'created_ngo_next' : 'created_team_next'),
        h('div', { class: 'acts' }, o.kind === 'ngo' ? h('a', { class: 'btn sm primary', href: `#/org/${orgId}/needs/new` }, t('post_need')) : null, h('a', { class: 'btn sm', href: `#/org/${orgId}/people` }, t('invite_people'))))));
    }
    if (o.kind === 'ngo') out.append(statusBanner(o, o) || h('div', { class: 'banner ok' }, icon('shield', 's'), h('div', {}, t('st_verified'))));
    if (o.kind === 'ngo' && o.status !== 'rejected') out.append(publicShare(o));
    if (admin) {
      out.append(h('section', { class: 'stack' }, h('h2', {}, t('profile')),
        o.kind === 'ngo' && o.status === 'verified' ? h('p', { class: 'small muted' }, t('rereview_note')) : null,
        orgForm(o.kind, o, t('save_changes'), async (body) => {
          const r = await api('PATCH', `/api/orgs/${orgId}`, body);
          await loadMe();
          toast(r.reReview ? t('sent_for_review') : t('saved'));
          route();
        })));
    } else {
      out.append(h('div', { class: 'card' }, h('dl', { class: 'kv' },
        o.address ? [h('dt', {}, t('address')), h('dd', {}, o.address)] : null,
        o.phone ? [h('dt', {}, t('phone')), h('dd', {}, o.phone)] : null,
        o.about ? [h('dt', {}, t('f_about')), h('dd', {}, o.about)] : null,
        h('dt', {}, t('your_role')), h('dd', {}, t('role_' + o.myRole)))));
    }
    // A person's own volunteer details for this NGO.
    if (o.kind === 'ngo') {
      const mine = await api('GET', `/api/orgs/${orgId}/me`).catch(() => null);
      if (mine && mine.membership) {
        const m = mine.membership;
        const f2 = h('form', { class: 'card pad-l formcard', novalidate: true },
          h('h2', {}, t('your_details')), h('p', { class: 'small muted' }, t('your_details_sub')),
          seg('vehicle', [['none', t('veh_none')], ['bike', t('veh_bike')], ['car', t('veh_car')], ['tempo', t('veh_tempo')]], m.vehicle, t('f_vehicle')),
          field(t('f_area'), input('area', m.area, { maxlength: 60 })),
          field(t('f_availability'), input('availability', m.availability, { maxlength: 120, placeholder: t('availability_ph') })),
          formError(), h('div', { class: 'btns' }, h('button', { class: 'btn', type: 'submit' }, t('save'))));
        onSubmit(f2, async (v) => { await api('PATCH', `/api/orgs/${orgId}/me`, v); toast(t('saved')); });
        out.append(f2);
      }
    }
    out.append(h('div', { class: 'btns' }, actBtn(t('leave_org'), 'danger', async () => {
      if (!confirm(t('confirm_leave', { org: o.name }))) return;
      await api('POST', `/api/orgs/${orgId}/leave`, {});
      await loadMe();
      renderShell();
      toast(t('left_org'));
      go('#/more');
    })));
    return out;
  }

  function viewPeople(orgId) {
    const org = S.orgs.find((o) => o.id === orgId);
    if (!org) return h('div', { class: 'page' }, empty('alert', t('not_member'), t('not_member_sub')));
    const admin = org.role === 'admin';
    const out = h('div', { class: 'page stack-l' });
    out.append(h('div', {}, back(`#/org/${orgId}/settings`, org.name), pageHead(t('people'), org.kind === 'ngo' ? t('people_sub_ngo') : t('people_sub_team'))));
    if (admin) {
      const roles = org.kind === 'ngo' ? [['volunteer', t('role_volunteer')], ['staff', t('role_staff')], ['admin', t('role_admin')]] : [['member', t('role_member')], ['admin', t('role_admin')]];
      const result = h('div', {});
      const roleSel = select('role', roles, roles[0][0]);
      const inviteCard = h('div', { class: 'card stack' }, h('h2', {}, t('invite_t')), h('p', { class: 'small muted' }, t('invite_sub')),
        h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, field(t('invite_as'), roleSel))),
        h('div', { class: 'btns' }, actBtn(t('make_link'), 'primary', async () => {
          const r = await api('POST', `/api/orgs/${orgId}/invites`, { role: roleSel.value });
          const msg = t('wa_invite', { org: org.name, role: t('role_' + r.invite.role) }) + ' ' + r.invite.url;
          result.replaceChildren(h('div', { class: 'banner ok' }, icon('link', 's'), h('div', { class: 'grow' }, h('b', {}, t('link_ready')), h('div', { class: 'small', style: { wordBreak: 'break-all', marginTop: '4px' } }, r.invite.url),
            h('div', { class: 'acts' },
              h('a', { class: 'btn sm', href: waLink(msg), target: '_blank', rel: 'noopener' }, icon('share', 's'), t('share_wa')),
              h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(r.invite.url); toast(t('copied')); } catch { toast(t('copy_failed'), 'bad'); } } }, icon('copy', 's'), t('copy_link'))),
            h('p', { class: 'xs', style: { marginTop: '6px' } }, t('link_once')))));
          invites.run && invites.run();
        })), result);
      out.append(inviteCard);
      const invites = { run: null };
      const invBox = liveRegion(['org'], () => api('GET', `/api/orgs/${orgId}/invites`), (d, rerun) => {
        invites.run = rerun;
        if (!d.invites.length) return h('div', {});
        return h('section', { class: 'stack' }, h('h2', {}, t('active_links')), h('div', { class: 'card divlist' }, d.invites.map((i) => h('div', { class: 'row between wrap' },
          h('div', {}, h('b', {}, t('role_' + i.role)), h('div', { class: 'small muted' }, t('link_meta', { used: i.uses, max: i.maxUses, d: fmtDate(i.expiresAt) }))),
          actBtn(t('turn_off'), 'sm danger', async () => { await api('DELETE', `/api/orgs/${orgId}/invites/${i.id}`); toast(t('link_off')); rerun(); })))));
      });
      out.append(invBox);
    }
    if (admin || org.role === 'staff') {
      out.append(liveRegion(['org', 'food'], () => api('GET', `/api/orgs/${orgId}/members`), (d, rerun) => {
        const wrap = h('div', { class: 'stack-l' });
        wrap.append(h('section', { class: 'stack' }, h('h2', {}, t('members_n', { n: d.members.length })), h('div', { class: 'card divlist' }, d.members.map((m) => {
          const row = h('div', { class: 'stack' },
            h('div', { class: 'row between wrap' }, h('div', { class: 'grow' }, h('b', {}, m.name), h('div', { class: 'small muted' }, [t('role_' + m.role), m.vehicle !== 'none' ? t('veh_' + m.vehicle) : null, m.area || null].filter(Boolean).join(' · ')),
              m.availability ? h('div', { class: 'xs muted' }, m.availability) : null),
            org.kind === 'ngo' ? h('div', { class: 'small num' }, t('runs_n', { n: m.delivered }), m.active ? h('span', { class: 'chip info', style: { marginLeft: '6px' } }, t('on_run')) : null) : null),
            h('div', { class: 'row wrap small muted' }, m.phone ? h('a', { href: 'tel:' + m.phone }, m.phone) : null, m.lastAt ? h('span', {}, t('last_active', { d: fmtAgo(m.lastAt) })) : null));
          if (admin && m.userId !== S.me.id) {
            const rs = select('role', (org.kind === 'ngo' ? ['volunteer', 'staff', 'admin'] : ['member', 'admin']).map((r) => [r, t('role_' + r)]), m.role, { 'aria-label': t('role_for', { name: m.name }) });
            rs.addEventListener('change', async () => { try { await api('PATCH', `/api/orgs/${orgId}/members/${m.userId}`, { role: rs.value }); toast(t('saved')); } catch (err) { toast(errText(err), 'bad'); rs.value = m.role; } });
            row.append(h('div', { class: 'row wrap' }, h('div', { style: { minWidth: '160px' } }, rs), actBtn(t('remove'), 'sm danger', async () => { if (!confirm(t('confirm_remove', { name: m.name }))) return; await api('DELETE', `/api/orgs/${orgId}/members/${m.userId}`); toast(t('removed')); rerun(); })));
          }
          return row;
        }))));
        if (org.kind === 'ngo') {
          wrap.append(h('section', { class: 'stack' }, h('h2', {}, t('who_did_what')),
            d.activity.length ? h('div', { class: 'card divlist' }, d.activity.map((a) => h('div', { class: 'row between wrap' },
              h('div', { class: 'grow' }, h('b', {}, a.dishes), h('div', { class: 'small muted' }, [a.donorName, `${fmtNum(a.qty)} ${unitWord(a.unit, a.qty)}`, a.volunteer ? t('vol_x', { name: a.volunteer }) : t('no_volunteer_yet')].join(' · ')),
                h('div', { class: 'xs muted' }, a.deliveredAt ? t('served_when', { n: fmtNum(a.peopleServed), when: fmtWhen(a.deliveredAt) }) : fmtWhen(a.createdAt))), pickChip(a.status))))
              : h('p', { class: 'small muted' }, t('no_activity'))));
        }
        return wrap;
      }));
    } else {
      out.append(h('p', { class: 'muted' }, t('staff_only_sub')));
    }
    return out;
  }

  async function viewJoin(token) {
    const d = await api('GET', `/api/invites/${token}`);
    const inv = d.invite;
    const out = h('div', { class: 'page authwrap stack' });
    out.append(h('h1', {}, t('join_x', { org: inv.orgName })), h('p', { class: 'muted' }, t('join_sub', { role: t('role_' + inv.role), city: inv.city })));
    if (!inv.valid) { out.append(empty('alert', t('link_expired'), t('link_expired_sub'))); return out; }
    if (inv.member) { out.append(h('div', { class: 'banner ok' }, icon('check', 's'), h('div', {}, t('already_member'))), h('a', { class: 'btn primary', href: '#/' }, t('go_home'))); return out; }
    if (!S.me) { out.append(signInPrompt(t('signin_to_join'))); return out; }
    const isVol = inv.orgKind === 'ngo';
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      isVol ? seg('vehicle', [['none', t('veh_none')], ['bike', t('veh_bike')], ['car', t('veh_car')], ['tempo', t('veh_tempo')]], 'none', t('f_vehicle')) : null,
      isVol ? field(t('f_area'), input('area', S.me.area || '', { maxlength: 60 })) : null,
      isVol ? field(t('f_availability'), input('availability', '', { maxlength: 120, placeholder: t('availability_ph') })) : null,
      formError(),
      h('button', { class: 'btn primary block', type: 'submit' }, t('join_btn')));
    onSubmit(form, async (v) => {
      const r = await api('POST', `/api/invites/${token}/accept`, v);
      await loadMe();
      rememberOrg(r.orgId);
      renderShell();
      connectLive();
      toast(t('joined_toast', { org: inv.orgName }));
      go(inv.orgKind === 'ngo' ? '#/food?tab=tasks' : '#/');
    });
    out.append(form);
    return out;
  }

  // ---------- impact ----------
  function timelineList(items, kind) {
    if (!items.length) return h('p', { class: 'small muted' }, t('no_timeline'));
    return h('div', { class: 'card divlist' }, items.map((x) => h('div', { class: 'row between wrap' },
      h('div', { class: 'grow' },
        h('b', {}, x.what),
        h('div', { class: 'small muted' }, kind === 'team'
          ? [x.donor, `${fmtNum(x.status === 'received' ? x.receivedQty : x.qty)} ${x.unit || ''}`, x.org].filter(Boolean).join(' · ')
          : x.kind === 'items' ? [`${fmtNum(x.qty)} ${x.unit || ''}`.trim(), x.org].filter(Boolean).join(' · ')
            : [`${fmtNum(x.qty)} ${unitWord(x.unit, x.qty)}`, x.people ? t('people_n', { n: fmtNum(x.people) }) : null, x.org].filter(Boolean).join(' · '))),
      h('div', { class: 'row', style: { gap: '8px' } }, kind === 'team' ? h('span', { class: 'chip ' + (x.status === 'received' ? 'ok' : 'warn') }, t('pl_' + x.status)) : h('span', { class: 'chip ' + (x.kind === 'items' ? 'brand' : 'food') }, t('tl_' + x.kind)), h('span', { class: 'xs muted' }, fmtDate(x.at))))));
  }

  async function viewImpact(orgId) {
    if (!S.me) return h('div', { class: 'page stack-l' }, pageHead(t('impact_h1'), t('impact_anon_sub')), signInPrompt(t('signin_impact')));
    const choices = [{ id: '', name: t('my_giving') }, ...S.orgs.map((o) => ({ id: o.id, name: o.name }))];
    const current = orgId || '';
    const sel = choices.length > 1 ? select('who', choices.map((c) => [c.id, c.name]), current) : null;
    if (sel) sel.addEventListener('change', () => go(sel.value ? `#/impact/${sel.value}` : '#/impact'));
    const out = h('div', { class: 'page stack-l' });
    // The "whose impact" picker sits above the title so a long organisation name never squeezes the heading.
    if (sel) out.append(h('div', { class: 'no-print picker' }, field(t('impact_for'), sel)));
    const today = fmtDate(new Date().toISOString(), true);
    if (!current) {
      const d = await api('GET', '/api/me/impact');
      const x = d.totals;
      out.append(h('div', { class: 'print-head' }, h('b', {}, 'Pahunch'), ' · ', t('report_for', { name: S.me.name, d: today })));
      out.append(pageHead(t('impact_h1'), t('impact_me_sub')));
      out.append(h('div', { class: 'tiles t4' },
        tile(x.items, t('i_items')), tile(x.orgs_helped, t('i_orgs')), tile(x.plates, t('i_plates')), tile(x.people, t('i_people'))));
      if (x.promised || x.kg || x.runs) out.append(h('p', { class: 'small muted' }, [x.promised ? t('i_promised', { n: fmtNum(x.promised) }) : null, x.kg ? t('i_kg', { n: fmtNum(x.kg) }) : null, x.runs ? t('i_runs', { n: fmtNum(x.runs) }) : null].filter(Boolean).join(' · ')));
      out.append(reportButtons('/api/me/export.csv'));
      out.append(h('section', { class: 'stack' }, h('h2', {}, t('timeline')), timelineList(d.timeline)));
      if (d.gallery.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('proof_photos')), gallery(d.gallery)));
      out.append(h('p', { class: 'xs muted' }, t('no_80g')));
      return out;
    }
    const d = await api('GET', `/api/orgs/${current}/impact`);
    const o = d.org;
    const x = d.totals;
    out.append(h('div', { class: 'print-head' }, h('b', {}, 'Pahunch'), ' · ', t('report_for', { name: o.name, d: today })));
    out.append(pageHead(o.name, o.kind === 'ngo' ? t('impact_ngo_sub') : t('impact_team_sub')));
    if (o.kind === 'ngo') {
      // A shelter that rescues food sees meals first. A school that only takes items never sees a row of food zeros.
      if (x.plates || x.pickups) {
        out.append(h('div', { class: 'tiles t4' }, tile(x.plates, t('i_meals')), tile(x.people, t('i_people')), tile(x.items, t('i_items_recv')), tile(x.donors, t('i_donors'))));
        out.append(h('p', { class: 'small muted' }, [t('i_kg', { n: fmtNum(x.kg) }), t('i_pickups', { n: fmtNum(x.pickups) }), t('i_needs_done', { n: fmtNum(x.needs_done) }), t('i_volunteers', { n: fmtNum(x.volunteers) })].join(' · ')));
      } else {
        out.append(h('div', { class: 'tiles t4' }, tile(x.items, t('i_items_recv')), tile(x.donors, t('i_donors')), tile(x.needs_done, t('i_needs_done_t')), tile(x.volunteers, t('i_volunteers_t'))));
      }
    } else {
      out.append(h('div', { class: 'tiles t4' }, tile(x.items, t('i_items')), tile(x.promised, t('i_promised_t')), tile(x.orgs_helped, t('i_orgs')), tile(x.givers, t('i_givers'))));
      out.append(h('p', { class: 'small muted' }, [t('i_needs_helped', { n: fmtNum(x.needs_helped) }), t('i_members', { n: fmtNum(x.members) })].join(' · ')));
    }
    out.append(reportButtons(o.myRole === 'volunteer' ? null : `/api/orgs/${current}/export.csv`, o.kind === 'ngo' ? `/n/${o.slug}` : null));
    out.append(h('section', { class: 'stack' }, h('h2', {}, t('timeline')), timelineList(d.timeline, o.kind === 'team' ? 'team' : null)));
    if (d.gallery && d.gallery.length) out.append(h('section', { class: 'stack' }, h('h2', {}, t('proof_photos')), gallery(d.gallery)));
    return out;
  }
  function tile(n, label) { return h('div', { class: 'tile' }, h('span', { class: 'n' }, fmtNum(n)), h('span', { class: 'l' }, label)); }
  function reportButtons(csv, pub) {
    return h('div', { class: 'btns no-print' },
      h('button', { class: 'btn', type: 'button', onclick: () => window.print() }, icon('print', 's'), t('print_report')),
      csv ? h('a', { class: 'btn', href: csv, download: '' }, icon('download', 's'), t('download_csv')) : null,
      pub ? h('a', { class: 'btn', href: pub }, icon('globe', 's'), t('public_page')) : null);
  }

  // ---------- inbox ----------
  const FOOD_KINDS = /^food_/;
  function noteText(n) {
    const p = { ...n.params };
    if (p.unit === 'plates' || p.unit === 'kg') p.unit = unitWord(p.unit, p.qty);
    if (p.role) p.role = t('role_' + p.role);
    return t('n_' + n.kind, p);
  }
  function viewInbox() {
    let before = null;
    const list = h('div', { class: 'list' });
    const more = h('div', {});
    const render = (items) => items.map((n) => h('a', { class: 'note' + (n.read ? '' : ' unread') + (FOOD_KINDS.test(n.kind) ? ' food' : ''), href: n.link || '#/' },
      h('div', { class: 'dot' }, icon(FOOD_KINDS.test(n.kind) ? 'bowl' : n.kind.startsWith('org_') ? 'shield' : 'box')),
      h('div', { class: 'grow' }, h('div', {}, noteText(n)), h('div', { class: 'xs muted' }, fmtAgo(n.createdAt)))));
    const load = async (reset) => {
      const d = await api('GET', '/api/inbox' + (before && !reset ? '?before=' + before : ''));
      if (reset) list.replaceChildren();
      if (reset && !d.items.length) list.append(empty('bell', t('inbox_empty'), t('inbox_empty_sub')));
      list.append(...render(d.items));
      before = d.before;
      more.replaceChildren(...(before ? [actBtn(t('load_more'), 'block', () => load(false))] : []));
    };
    return load(true).then(() => {
      if (S.unread) api('POST', '/api/inbox/read', {}).then(() => { S.unread = 0; paintBell(); }).catch(() => {});
      return h('div', { class: 'page stack' }, pageHead(t('inbox'), t('inbox_sub')), pushCard(), list, more);
    });
  }

  // ---------- account ----------
  function viewAccount() {
    const me = S.me;
    const out = h('div', { class: 'page stack-l' });
    out.append(h('div', {}, back('#/more', t('nav_more')), pageHead(t('account'), me.email || t('demo_person'))));
    const form = h('form', { class: 'card pad-l formcard', novalidate: true },
      h('h2', {}, t('your_details_h')),
      field(t('your_name'), input('name', me.name, { maxlength: 60 })),
      field(t('f_phone'), input('phone', me.phone, { type: 'tel', maxlength: 20, inputmode: 'tel' }), t('phone_private')),
      h('div', { class: 'grid2' }, field(t('f_city'), input('city', me.city, { maxlength: 60 }), t('city_hint')), field(t('f_area'), input('area', me.area, { maxlength: 60 }))),
      field(t('f_donorName'), input('donorName', me.donorName, { maxlength: 80 }), t('donor_name_hint')),
      formError(), h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'submit' }, t('save'))));
    onSubmit(form, async (v) => {
      const r = await api('PATCH', '/api/me', v);
      const cityChanged = r.user.city !== S.me.city;
      S.me = r.user;
      saveMe();
      toast(t('saved'));
      if (cityChanged) connectLive();
    });
    out.append(form);
    out.append(h('div', { class: 'card pad-l langrow' }, h('h2', {}, t('language')), PA.langSwitch(langChanged)));
    out.append(pushCard());
    if (!me.isDemo) {
      const pw = h('form', { class: 'card pad-l formcard', novalidate: true },
        h('h2', {}, t('change_password')),
        field(t('current_password'), input('current', '', { type: 'password', autocomplete: 'current-password' })),
        field(t('new_password'), input('password', '', { type: 'password', autocomplete: 'new-password', minlength: 8 }), t('password_hint')),
        formError(), h('div', { class: 'btns' }, h('button', { class: 'btn', type: 'submit' }, t('change_password'))));
      onSubmit(pw, async (v) => { await api('POST', '/api/auth/password', v); pw.reset(); toast(t('password_changed')); });
      out.append(pw);
      const rcHolder = h('div', {});
      const rc = h('form', { class: 'card pad-l formcard', novalidate: true },
        h('h2', {}, t('recovery_t')), h('p', { class: 'small muted' }, t('recovery_new_sub')),
        field(t('current_password'), input('current', '', { type: 'password', autocomplete: 'current-password' })),
        formError(), h('div', { class: 'btns' }, h('button', { class: 'btn', type: 'submit' }, t('make_new_code'))), rcHolder);
      onSubmit(rc, async (v) => { const r = await api('POST', '/api/auth/recovery', v); rc.querySelector('[name=current]').value = ''; rcHolder.replaceChildren(recoveryBlock(r.recoveryCode)); });
      out.append(rc);
      // Other phones and computers: one tap signs them all out, this one stays signed in.
      out.append(h('section', { class: 'card pad-l stack' }, h('h2', {}, t('other_devices_t')), h('p', { class: 'small muted' }, t('other_devices_sub')),
        h('div', { class: 'btns' }, actBtn(t('other_devices_btn'), '', async () => {
          const r = await api('POST', '/api/auth/signout-others', {});
          toast(r.signedOut ? t('other_devices_done', { n: fmtNum(r.signedOut) }) : t('other_devices_none'));
        }))));
      // Delete account: says what happens first, asks for the password, and asks once more.
      const del = h('form', { class: 'card pad-l formcard danger-zone', novalidate: true },
        h('h2', {}, t('delete_t')),
        h('ul', { class: 'small muted plain' }, h('li', {}, t('delete_1')), h('li', {}, t('delete_2')), h('li', {}, t('delete_3')), h('li', {}, t('delete_4'))),
        field(t('current_password'), input('password', '', { type: 'password', autocomplete: 'current-password' })),
        formError(), h('div', { class: 'btns' }, h('button', { class: 'btn danger', type: 'submit' }, t('delete_btn'))));
      onSubmit(del, async (v) => {
        if (!v.password) throw { code: 'invalid', data: { field: 'password', reason: 'required' } };
        if (!confirm(t('delete_confirm'))) return;
        try {
          await api('POST', '/api/me/delete', { password: v.password });
        } catch (err) {
          if (err.code === 'sole_admin') err.data.names = (err.data.orgs || []).map((o) => o.name).join(', ');
          throw err;
        }
        await pushForget();
        try { Object.keys(localStorage).filter((k) => k.startsWith('pa_')).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
        location.href = '/?deleted=1';
      });
      out.append(del);
    }
    out.append(h('div', { class: 'btns' }, actBtn(me.isDemo ? t('leave_demo') : t('sign_out'), 'danger', leaveOrSignOut)));
    return out;
  }

  // ---------- admin ----------
  function viewAdmin() {
    if (!S.me.isAdmin) return h('div', { class: 'page' }, empty('alert', t('page_missing'), t('page_missing_sub')));
    const tabsList = ['pending', 'verified', 'suspended', 'rejected'];
    let tab = 'pending';
    const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
    const body = h('div', {});
    const paint = (counts = {}) => {
      tabsEl.replaceChildren(...tabsList.map((k) => h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': k === tab ? 'true' : 'false', onclick: () => { tab = k; mount(); } }, t('adm_' + k), h('span', { class: 'cnt num' }, fmtNum(counts[k] || 0)))));
    };
    const mount = () => {
      paint(S.adminCounts || {});
      body.replaceChildren(liveRegion(['org'], () => api('GET', `/api/admin/orgs?status=${tab}`), (d, rerun) => {
        S.adminCounts = d.counts;
        paint(d.counts);
        if (!d.orgs.length) return empty('shield', t('adm_none'), tab === 'pending' ? t('adm_none_sub') : '');
        return h('div', { class: 'list' }, d.orgs.map((o) => {
          const note = textarea('note', '', { rows: 2, maxlength: 300, placeholder: t('adm_note_ph') });
          const noteField = field(t('adm_note'), note);
          const phone = o.creator.phone || o.phone;
          // Not approving or suspending needs a reason the NGO will read, and suspending moves its food and donors.
          const act = (action, cls) => actBtn(t('adm_' + action), cls, async () => {
            const err = noteField.querySelector('.err');
            err.textContent = '';
            note.removeAttribute('aria-invalid');
            if (action === 'reject' || action === 'suspend') {
              if (!note.value.trim()) { err.textContent = t('adm_note_needed'); note.setAttribute('aria-invalid', 'true'); note.focus(); return; }
              if (!confirm(t('adm_confirm_' + action, { org: o.name }))) return;
            }
            await api('POST', `/api/admin/orgs/${o.id}/${action}`, { note: note.value });
            toast(t('adm_done_' + action));
            rerun();
          });
          return h('div', { class: 'card stack' },
            h('div', { class: 'row between wrap' }, h('h2', {}, o.name), orgBadge(o)),
            h('dl', { class: 'kv' },
              h('dt', {}, t('f_orgType')), h('dd', {}, t('ot_' + o.orgType)),
              h('dt', {}, t('area')), h('dd', {}, [o.area, o.city].filter(Boolean).join(', ')),
              o.address ? [h('dt', {}, t('address')), h('dd', {}, o.address)] : null,
              h('dt', {}, t('f_darpanId')), h('dd', {}, o.darpanId || t('not_given')),
              h('dt', {}, t('f_reg12a')), h('dd', {}, o.reg12a || t('not_given')),
              h('dt', {}, t('f_reg80g')), h('dd', {}, o.reg80g || t('not_given')),
              h('dt', {}, t('adm_contact')), h('dd', {}, [o.creator.name, o.creator.email].filter(Boolean).join(' · '), phone ? [h('br'), h('a', { href: 'tel:' + phone }, phone)] : null),
              o.about ? [h('dt', {}, t('f_about')), h('dd', {}, o.about)] : null,
              h('dt', {}, t('adm_joined')), h('dd', {}, fmtWhen(o.createdAt)),
              o.reviewNote ? [h('dt', {}, t('adm_last_note')), h('dd', {}, o.reviewNote)] : null),
            h('p', { class: 'xs muted' }, t('adm_check_hint')),
            phone ? h('div', { class: 'btns' }, h('a', { class: 'btn sm', href: 'tel:' + phone }, icon('phone', 's'), t('call'))) : null,
            noteField,
            h('div', { class: 'btns' },
              tab === 'pending' ? [act('verify', 'primary'), act('reject', 'danger')] : null,
              tab === 'rejected' ? act('verify', 'primary') : null,
              tab === 'verified' ? act('suspend', 'danger') : null,
              tab === 'suspended' ? act('reinstate', 'primary') : null,
              h('a', { class: 'btn quiet', href: `/n/${o.slug}` }, t('public_page'))));
        }));
      }));
    };
    mount();
    return h('div', { class: 'page stack' }, back('#/more', t('nav_more')), pageHead(t('admin_h1'), t('admin_sub')), tabsEl, body);
  }

  // ---------- demo ----------
  const DEMO = [
    ['ngo', 'home', 'demo_ngo', 'demo_ngo_sub', 'Meera Kulkarni · Asha Ghar Night Shelter, Mumbai'],
    ['school', 'box', 'demo_school', 'demo_school_sub', 'Sunita Patil · Zilla Parishad School, Wada, Palghar'],
    ['donor', 'heart', 'demo_donor', 'demo_donor_sub', 'Rohan Mehta · Sagar Heights Residents, Mumbai'],
    ['caterer', 'bowl', 'demo_caterer', 'demo_caterer_sub', 'Prakash Shetty · Shree Ganesh Caterers, Mumbai'],
    ['volunteer', 'bike', 'demo_volunteer', 'demo_volunteer_sub', 'Imran Shaikh · Asha Ghar volunteer, Mumbai'],
    ['reviewer', 'shield', 'demo_reviewer', 'demo_reviewer_sub', 'demo_reviewer_who'],
  ];
  const DEMO_START = { ngo: '#/', school: '#/org/', donor: '#/needs', caterer: '#/food?tab=mine', volunteer: '#/food?tab=tasks', reviewer: '#/admin' };
  function viewDemo() {
    const inDemo = S.me && S.me.isDemo;
    const realUser = S.me && !S.me.isDemo;
    return h('div', { class: 'page stack-l' },
      pageHead(t('demo_h1'), t('demo_sub')),
      h('div', { class: 'banner demo' }, icon('flag', 's'), h('div', {}, t('demo_note'), realUser ? ' ' + t('demo_note_real') : '')),
      h('div', { class: 'roles' }, DEMO.map(([role, ic, title, sub, who]) => {
        const b = h('button', { class: 'role', type: 'button', 'aria-current': inDemo && S.me.demoRole === role ? 'true' : null },
          h('div', { class: 'dot' }, icon(ic)), h('div', {}, h('b', {}, t(title)), h('span', {}, t(sub)), h('div', { class: 'who' }, who.startsWith('demo_') ? t(who) : who)));
        b.addEventListener('click', async () => {
          if (b.disabled) return;
          const all = [...document.querySelectorAll('.role')];
          all.forEach((x) => { x.disabled = true; });
          b.setAttribute('aria-busy', 'true');
          b.querySelector('b').textContent = t('working');
          try {
            if (inDemo) {
              // A demo that has ended (24 hours, or left in another tab) starts fresh instead.
              await api('POST', '/api/demo/as', { role }).catch((err) => { if (err.status === 401 || err.status === 403) return api('POST', '/api/demo/start', { role, lang: PA.getLang() }); throw err; });
            } else await api('POST', '/api/demo/start', { role, lang: PA.getLang() });
            await loadMe();
            renderShell();
            connectLive();
            let dest = DEMO_START[role];
            if (role === 'school') { const o = S.orgs[0]; dest = o ? `#/org/${o.id}/needs?tab=pledges` : '#/'; }
            go(dest);
          } catch (err) { toast(errText(err), 'bad'); all.forEach((x) => { x.disabled = false; }); b.removeAttribute('aria-busy'); b.querySelector('b').textContent = t(title); }
        });
        return b;
      })),
      inDemo ? h('div', { class: 'btns' }, actBtn(t('reset_demo'), '', async () => { await api('POST', '/api/demo/start', { role: S.me.demoRole, lang: PA.getLang() }); await loadMe(); renderShell(); connectLive(); toast(t('demo_reset_done')); go('#/'); })) : null);
  }

  // ---------- more ----------
  function viewMore() {
    const links = [];
    const link = (href, ic, label, sub) => h('a', { class: 'card', href }, h('div', { class: 'row' }, icon(ic), h('div', { class: 'grow' }, h('b', {}, label), sub ? h('div', { class: 'small muted' }, sub) : null), icon('chev', 's')));
    if (S.me) {
      links.push(link('#/inbox', 'bell', t('inbox'), S.unread ? t('unread_n', { n: fmtNum(S.unread) }) : null));
      links.push(link('#/account', 'user', t('account'), S.me.email || t('demo_person')));
      for (const o of S.orgs) links.push(link(`#/org/${o.id}/settings`, o.kind === 'ngo' ? 'home' : 'users', o.name, t('role_' + o.role) + (o.kind === 'ngo' && o.status !== 'verified' ? ' · ' + t(o.status === 'pending' ? 'not_verified' : o.status) : '')));
      if (!ngos().length) links.push(link('#/org/new/ngo', 'shield', t('register_ngo'), t('register_ngo_sub')));
      if (!teams().length) links.push(link('#/org/new/team', 'users', t('create_team'), t('create_team_sub')));
      if (S.me.isAdmin) links.push(link('#/admin', 'shield', t('admin_h1'), t('admin_sub')));
    } else {
      links.push(link('#/signin', 'user', t('sign_in'), t('signin_sub')));
      links.push(link('#/signup', 'plus', t('create_account'), t('signup_sub')));
    }
    links.push(link('#/demo', 'flag', S.me && S.me.isDemo ? t('switch_role') : t('try_demo'), t('try_demo_sub')));
    links.push(link('/', 'globe', t('about_pahunch'), t('about_pahunch_sub')));
    return h('div', { class: 'page stack' }, pageHead(t('nav_more'), null), h('div', { class: 'card langrow mob-only' }, h('b', {}, t('language')), PA.langSwitch(langChanged)), h('div', { class: 'list' }, links),
      S.me ? h('div', { class: 'btns' }, actBtn(S.me.isDemo ? t('leave_demo') : t('sign_out'), 'danger', leaveOrSignOut)) : null);
  }

  function share(textMsg, url) {
    if (navigator.share) navigator.share({ text: textMsg, url }).catch(() => {});
    else window.open(waLink(textMsg + ' ' + url), '_blank', 'noopener');
  }

  // ---------- leaving ----------
  // Leaving a demo brings a signed-in person back to their own account. Signing out also stops this
  // phone's notifications and forgets saved pledge slips.
  async function leaveOrSignOut() {
    if (S.me && S.me.isDemo) {
      const r = await api('POST', '/api/demo/leave', {});
      try { localStorage.removeItem('pa_me'); } catch { /* ignore */ }
      location.href = r && r.restored ? '/app#/' : '/';
      return;
    }
    await pushForget();
    await api('POST', '/api/auth/signout', {});
    try { Object.keys(localStorage).filter((k) => k.startsWith('pa_slip_') || k === 'pa_me').forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
    location.href = '/';
  }

  // ---------- phone notifications (web push) ----------
  // A push carries no message. It wakes the service worker, which asks the API for the newest unread
  // inbox item and shows it. The browser is tied to the person who switched it on here.
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  function keyBytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  }
  function swReady(ms = 4000) {
    return Promise.race([navigator.serviceWorker.ready, new Promise((res) => setTimeout(() => res(null), ms))]);
  }
  async function pushForget() {
    try {
      localStorage.removeItem('pa_push_uid');
      if (!pushSupported()) return;
      const reg = await swReady(1500);
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    } catch { /* nothing to undo */ }
  }
  // Keeps the server's copy in step after a new sign-in on the same phone by the same person, at most once a day.
  async function pushResync() {
    try {
      if (!S.me || !pushSupported() || Notification.permission !== 'granted') return;
      if (localStorage.getItem('pa_push_uid') !== S.me.id) return;
      const last = Number(localStorage.getItem('pa_push_sync') || 0);
      if (Date.now() - last < 86400000) return;
      const reg = await swReady();
      const sub = reg && await reg.pushManager.getSubscription();
      if (!sub) return;
      const j = sub.toJSON();
      await api('POST', '/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
      localStorage.setItem('pa_push_sync', String(Date.now()));
    } catch { /* try again another day */ }
  }
  function pushCard() {
    const box = h('div', { class: 'no-print' });
    if (!S.me) return box;
    if (!pushSupported()) { box.append(h('p', { class: 'small muted' }, t('push_unsupported'))); return box; }
    (async () => {
      let key = null;
      try { key = (await api('GET', '/api/push/key')).key; } catch { return; }
      if (!key) return; // not switched on for this site yet: say nothing
      const reg = await swReady();
      if (!reg) return;
      const paint = async () => {
        const sub = await reg.pushManager.getSubscription().catch(() => null);
        const perm = Notification.permission;
        const on = Boolean(sub) && perm === 'granted' && localStorage.getItem('pa_push_uid') === S.me.id;
        let btn = null;
        if (on) {
          btn = actBtn(t('push_turn_off'), 'sm', async () => { await pushForget(); toast(t('push_stopped')); paint(); });
        } else if (perm !== 'denied') {
          btn = actBtn(t('push_turn_on'), 'primary sm', async () => {
            const asked = await Notification.requestPermission();
            if (asked !== 'granted') { toast(t('push_denied'), 'bad'); paint(); return; }
            let fresh = sub;
            if (!fresh) {
              // Some phones have no push service (or it is switched off); say so in plain words.
              try { fresh = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }); } catch { toast(t('push_failed'), 'bad'); return; }
            }
            const j = fresh.toJSON();
            await api('POST', '/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
            localStorage.setItem('pa_push_uid', S.me.id);
            localStorage.setItem('pa_push_sync', String(Date.now()));
            toast(t('push_done'));
            paint();
          });
        }
        box.replaceChildren(h('section', { class: 'card pad-l stack' },
          h('div', { class: 'row' }, icon('bell'), h('h2', { class: 'grow' }, t('push_t')), on ? h('span', { class: 'chip ok' }, t('push_on_chip')) : null),
          h('p', { class: 'small muted' }, on ? t('push_is_on') : perm === 'denied' ? t('push_denied') : t('push_sub')),
          btn ? h('div', { class: 'btns' }, btn) : null));
      };
      paint();
    })();
    return box;
  }
  if ('serviceWorker' in navigator) {
    // A tap on a notification while the app is open moves it to the right screen.
    navigator.serviceWorker.addEventListener('message', (e) => {
      const go2 = e.data && e.data.go;
      if (typeof go2 === 'string' && go2.startsWith('#/')) location.hash = go2;
    });
  }

  // ---------- boot ----------
  // A returning person sees their screen at once, drawn from what this phone saved, while the session is
  // checked alongside: on a slow network that saves a whole round trip before anything useful shows.
  async function boot() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem('pa_me') || 'null'); } catch { /* ignore */ }
    const sig = () => JSON.stringify([S.me && [S.me.id, S.me.isDemo, S.me.demoRole, S.me.lang, S.me.isAdmin, S.me.name, S.me.city], S.orgs.map((o) => [o.id, o.role, o.status, o.acceptsCooked])]);
    let drawn = null;
    if (saved && saved.user && S.online) {
      S.me = saved.user;
      S.orgs = saved.orgs || [];
      if (S.me.lang && S.me.lang !== PA.getLang()) PA.setLang(S.me.lang);
      renderShell();
      route();
      drawn = sig();
    }
    try { await loadMe(); } catch (err) {
      S.me = null;
      S.orgs = [];
      drawn = null;
      if (err.status === 0) {
        S.online = false;
        if (saved && saved.user) { S.me = saved.user; S.orgs = saved.orgs || []; }
      }
    }
    if (drawn === null || sig() !== drawn) { renderShell(); route(); } else paintBell();
    connectLive();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').then(() => pushResync()).catch(() => {});
  }
  boot();
})();
