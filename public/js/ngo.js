// Public NGO page: what they need now, what has reached them, and a QR code to share. Updates live.
(function () {
  'use strict';
  const { t, h, icon, api, errText, fmtNum, fmtDate, waLink } = PA;
  const slug = document.querySelector('meta[name="pahunch-slug"]').content;
  const content = document.getElementById('content');
  let data = null;
  let orgId = null;
  let ws = null;
  let tries = 0;

  function badge(o) {
    if (o.verified) return h('span', { class: 'chip ok' }, icon('shield'), t('verified'));
    if (o.status === 'pending') return h('span', { class: 'chip warn' }, t('not_verified'));
    return h('span', { class: 'chip bad' }, t('suspended'));
  }
  function bar(n) {
    const pct = (v) => Math.min(100, Math.round((v / Math.max(1, n.quantity)) * 100)) + '%';
    return h('div', { class: 'bar', role: 'img', 'aria-label': t('need_progress_aria', { r: n.received, p: n.pledged, q: n.quantity }) }, h('i', { class: 'p', style: { width: pct(n.pledged) } }), h('i', { class: 'r', style: { width: pct(n.received) } }));
  }
  function lightbox(url) {
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const box = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', onclick: (e) => { if (e.target === box) close(); } },
      h('img', { src: url, alt: t('proof_photo') }), h('button', { class: 'iconbtn close', type: 'button', 'aria-label': t('close'), onclick: close }, icon('x')));
    document.body.appendChild(box);
    document.addEventListener('keydown', onKey);
    box.querySelector('.close').focus();
  }

  function render() {
    const d = data;
    const o = d.org;
    const x = d.totals;
    document.querySelector('.org-hero').replaceChildren(
      h('div', { class: 'row wrap' }, badge(o), o.isDemo ? h('span', { class: 'chip warn' }, t('demo_strip_t').replace(/[.।]$/, '')) : null),
      h('h1', { class: 'mt' }, o.name),
      h('p', { class: 'muted' }, [t('ot_' + o.orgType), [o.area, o.city].filter(Boolean).join(', ')].join(' · ')));
    const out = h('div', { class: 'stack-l' });
    if (o.isDemo) out.append(h('div', { class: 'banner demo' }, icon('flag', 's'), h('div', {}, t('pub_demo'))));
    if (o.status === 'pending') out.append(h('div', { class: 'banner warn' }, icon('alert', 's'), h('div', {}, t('pub_unverified'))));
    if (o.status === 'suspended' || o.status === 'rejected') out.append(h('div', { class: 'banner bad' }, icon('alert', 's'), h('div', {}, t('pub_suspended'))));
    if (o.about) out.append(h('p', {}, o.about));
    const accepts = [o.acceptsItems ? t('accepts_items') : null, o.acceptsRation ? t('accepts_ration') : null, o.acceptsCooked ? t('accepts_cooked') : null].filter(Boolean);
    if (accepts.length) out.append(h('div', { class: 'row wrap' }, h('span', { class: 'small muted' }, t('pub_accepts')), h('div', { class: 'chips' }, accepts.map((a) => h('span', { class: 'chip brand' }, a)))));

    out.append(h('section', { class: 'stack' }, h('h2', {}, t('pub_needs')),
      d.needs.length ? h('div', { class: 'list' }, d.needs.map((n) => {
        const unit = n.unit ? ' ' + n.unit : '';
        const done = n.remaining <= 0;
        return h('div', { class: 'card ncard' },
          h('div', { class: 'row between wrap' }, h('div', { class: 't' }, n.title), done ? h('span', { class: 'chip ok' }, t('fully_pledged').split('.')[0]) : h('span', { class: 'chip brand' }, t('still_needed_n', { n: fmtNum(n.remaining) }))),
          n.spec ? h('p', { class: 'small muted' }, n.spec) : null,
          bar(n),
          h('div', { class: 'row between wrap' }, h('span', { class: 'small muted' }, t('of_needed', { r: fmtNum(n.received), q: fmtNum(n.quantity), unit }) + (n.neededBy ? ' · ' + t('by_date', { d: fmtDate(n.neededBy) }) : '')),
            done ? null : h('a', { class: 'btn primary sm', href: `/app#/need/${n.id}` }, t('pub_give'))));
      })) : h('div', { class: 'empty' }, icon('box'), h('b', {}, t('pub_no_needs')))));

    out.append(h('section', { class: 'stack' }, h('h2', {}, t('pub_impact')),
      h('div', { class: 'stats' },
        h('div', { class: 'tile' }, h('span', { class: 'n' }, fmtNum(x.items)), h('span', { class: 'l' }, t('i_items_recv'))),
        h('div', { class: 'tile' }, h('span', { class: 'n' }, fmtNum(x.plates)), h('span', { class: 'l' }, t('i_meals'))),
        h('div', { class: 'tile' }, h('span', { class: 'n' }, fmtNum(x.people)), h('span', { class: 'l' }, t('i_people'))),
        h('div', { class: 'tile' }, h('span', { class: 'n' }, fmtNum(x.donors)), h('span', { class: 'l' }, t('i_donors'))))));

    if (d.gallery.length) {
      out.append(h('section', { class: 'stack' }, h('h2', {}, t('proof_photos')), h('div', { class: 'gallery' }, d.gallery.map((p) => h('div', { class: 'photo' },
        h('img', { src: p.url, alt: t('proof_photo'), loading: 'lazy' }), p.demo ? h('span', { class: 'lab' }, t('demo_picture')) : null,
        h('button', { class: 'open', type: 'button', 'aria-label': t('open_photo'), onclick: () => lightbox(p.url) }))))));
    }
    if (o.darpanId || o.reg12a || o.reg80g) {
      out.append(h('section', { class: 'stack' }, h('h2', {}, t('pub_reg')), h('dl', { class: 'kv card' },
        o.darpanId ? [h('dt', {}, t('f_darpanId')), h('dd', {}, o.darpanId)] : null,
        o.reg12a ? [h('dt', {}, t('f_reg12a')), h('dd', {}, o.reg12a)] : null,
        o.reg80g ? [h('dt', {}, t('f_reg80g')), h('dd', {}, o.reg80g)] : null), h('p', { class: 'xs muted' }, t('no_80g'))));
    }
    out.append(h('section', { class: 'card stack' }, h('div', { class: 'qrbox' },
      h('img', { src: `/api/public/orgs/${slug}/qr.svg`, alt: t('qr_alt', { org: o.name }), width: 148, height: 148 }),
      h('div', { class: 'stack grow' }, h('b', {}, t('pub_scan')), h('div', { class: 'btns' },
        h('a', { class: 'btn sm', href: waLink(t('wa_org', { org: o.name }) + ' ' + d.url), target: '_blank', rel: 'noopener' }, icon('share', 's'), t('share_wa')),
        h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(d.url); PA.toast(t('copied')); } catch { PA.toast(t('copy_failed'), 'bad'); } } }, icon('copy', 's'), t('copy_link')))))));
    out.append(h('div', { class: 'banner info' }, icon('shield', 's'), h('div', {}, t('pub_cta'), ' ', h('a', { href: '/app#/signup?next=%23%2Forg%2Fnew%2Fngo' }, t('register_ngo')))));
    content.replaceChildren(out);
    content.removeAttribute('aria-busy');
    document.title = o.name + ' · Pahunch';
  }

  async function load() {
    try {
      data = await api('GET', `/api/public/orgs/${slug}`);
      orgId = data.org.id;
      render();
      if (!ws) connect();
    } catch (err) {
      content.replaceChildren(h('div', { class: 'empty', role: 'alert' }, icon('alert'), h('b', {}, err.status === 404 ? t('pub_missing') : t('err_title')), h('p', {}, errText(err)),
        h('div', { class: 'btns' }, h('button', { class: 'btn primary', type: 'button', onclick: load }, t('try_again')))));
    }
  }

  let timer = null;
  function connect() {
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/live?org=' + encodeURIComponent(orgId)); } catch { return; }
    ws.onopen = () => { tries = 0; };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      let ev; try { ev = JSON.parse(e.data); } catch { return; }
      if (ev.t === 'need' || ev.t === 'org') { clearTimeout(timer); timer = setTimeout(load, 400); }
    };
    ws.onclose = () => { ws = null; tries = Math.min(tries + 1, 6); setTimeout(() => { if (!ws) connect(); }, 1000 * 2 ** tries); };
    setInterval(() => { try { ws && ws.send('ping'); } catch { /* closed */ } }, 25000);
  }

  function paintStatic() {
    document.querySelectorAll('[data-t]').forEach((el) => { el.textContent = t(el.getAttribute('data-t')); });
    document.getElementById('langs').replaceChildren(PA.langSwitch(() => { paintStatic(); if (data) render(); }));
  }
  paintStatic();
  load();
})();
