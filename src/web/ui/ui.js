/* Körpü — UI helpers: icons, toasts, modals, DOM utilities. */
(function (K) {
  'use strict';

  function gearPath() {
    const n = 8, ri = 7.3, ro = 9.9, cx = 12, cy = 12, half = Math.PI / n;
    const P = (r, a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
    let d = '';
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI - Math.PI / 2;
      const tw = half * 0.5, tw2 = half * 0.3;
      d += (i === 0 ? `M${P(ri, a - tw)}` : ` A${ri} ${ri} 0 0 1 ${P(ri, a - tw)}`) + ` L${P(ro, a - tw2)} L${P(ro, a + tw2)} L${P(ri, a + tw)}`;
    }
    return `${d} A${ri} ${ri} 0 0 1 ${P(ri, -Math.PI / 2 - half * 0.5)} Z`;
  }

  const P = {
    monitor: '<rect x="2.5" y="3.5" width="19" height="13" rx="2"/><path d="M8 20.5h8M12 16.5v4"/>',
    share: '<rect x="2.5" y="3.5" width="19" height="13" rx="2"/><path d="M8 20.5h8M12 16.5v4M12 13V7.5M9.3 10.2 12 7.5l2.7 2.7"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    settings: `<path d="${gearPath()}"/><circle cx="12" cy="12" r="3"/>`,
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="m3 3 18 18M10.6 5.1A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 7 10 7a10.6 10.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77 0"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    users: '<circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 3.13a4 4 0 0 1 0 7.75M21 21v-2a4 4 0 0 0-3-3.85"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
    gamepad: '<path d="M6 7h12a4 4 0 0 1 4 4v1.5a4.5 4.5 0 0 1-8.2 2.5h-3.6A4.5 4.5 0 0 1 2 12.5V11a4 4 0 0 1 4-4z"/><path d="M6.5 11h3M8 9.5v3"/><path d="M15.5 10.5h.01M17.5 12.5h.01" stroke-width="2.6"/>',
    keyboard: '<rect x="2" y="5.5" width="20" height="13" rx="2"/><path d="M6 9.5h.01M10 9.5h.01M14 9.5h.01M18 9.5h.01M7 14.5h10" stroke-width="2"/>',
    clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>',
    volumeX: '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="m22 9-6 6M16 9l6 6"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
    minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
    more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    pointer: '<path d="m4 4 7.07 17 2.51-7.39L21 11.07z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    arrowLeft: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
    terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
  };

  function icon(name, cls) {
    return `<span class="icon${cls ? ' ' + cls : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] || ''}</svg></span>`;
  }

  const LOGO = `<svg class="logo-mark" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="kg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5b8cff"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient></defs><rect x="2" y="2" width="60" height="60" rx="16" fill="url(#kg)"/><path d="M14 42 Q32 16 50 42" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M11 43.5h42" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M23 33.6v9.9M32 29v14.5M41 33.6v9.9" stroke="#fff" stroke-width="3.2" stroke-linecap="round" opacity=".92"/></svg>`;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

  function hydrateIcons(root) {
    for (const el of $$('[data-icon]', root)) {
      if (el.dataset.iconDone) continue;
      el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
      el.dataset.iconDone = '1';
    }
  }

  // ---- toasts ----
  function toastHost() {
    let el = $('.toasts');
    if (!el) { el = h('<div class="toasts" role="status" aria-live="polite"></div>'); document.body.appendChild(el); }
    return el;
  }
  const KIND_ICON = { ok: 'check', bad: 'alert', warn: 'alert', info: 'info' };
  function toast(title, body, opts) {
    const o = Object.assign({ kind: 'info', timeout: 4200, icon: null, progress: false, closable: true }, opts);
    const el = h(`<div class="toast ${o.kind}">${icon(o.icon || KIND_ICON[o.kind] || 'info')}<div class="t-main"><div class="t-title"></div><div class="t-body"></div>${o.progress ? '<div class="progress"><i></i></div>' : ''}</div>${o.closable ? `<button class="icon-btn t-close" aria-label="Bağla">${icon('x')}</button>` : ''}</div>`);
    $('.t-title', el).textContent = title || '';
    $('.t-body', el).textContent = body || '';
    if (!body) $('.t-body', el).remove();
    toastHost().appendChild(el);
    let timer = null;
    const api = {
      el,
      close() { clearTimeout(timer); el.classList.add('out'); setTimeout(() => el.remove(), 220); if (api.onclose) api.onclose(); },
      set(t, b, kind) {
        if (t != null) $('.t-title', el).textContent = t;
        const bodyEl = $('.t-body', el);
        if (b != null) { if (bodyEl) bodyEl.textContent = b; else $('.t-title', el).insertAdjacentHTML('afterend', `<div class="t-body">${K.util.escapeHtml(b)}</div>`); }
        if (kind) { el.className = `toast ${kind}`; el.firstElementChild.outerHTML = icon(KIND_ICON[kind] || 'info'); }
      },
      progress(frac) { const bar = $('.progress > i', el); if (bar) bar.style.width = `${Math.round(Math.min(1, Math.max(0, frac)) * 100)}%`; },
      autoclose(ms) { clearTimeout(timer); timer = setTimeout(() => api.close(), ms); },
    };
    const closeBtn = $('.t-close', el);
    if (closeBtn) closeBtn.onclick = () => api.close();
    if (o.timeout) api.autoclose(o.timeout);
    return api;
  }

  // ---- modal ----
  function modal(o) {
    return new Promise((resolve) => {
      const back = h('<div class="modal-backdrop"></div>');
      const m = h(`<div class="modal${o.wide ? ' wide' : ''}" role="dialog" aria-modal="true">
        ${o.icon ? `<div class="m-icon ${o.tone || ''}">${icon(o.icon)}</div>` : ''}
        <h3></h3>${o.text ? '<p class="m-text"></p>' : ''}<div class="m-body"></div><div class="actions"></div></div>`);
      $('h3', m).textContent = o.title || '';
      if (o.text) $('.m-text', m).textContent = o.text;
      const body = $('.m-body', m);
      if (o.html) body.innerHTML = o.html; else body.remove();
      const actions = $('.actions', m);
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearInterval(tick); back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      for (const a of o.actions || [{ label: 'Bağla', value: null }]) {
        const b = h(`<button class="btn ${a.kind === 'primary' ? 'btn-primary' : a.kind === 'danger' ? 'btn-danger' : a.kind === 'ghost' ? 'btn-ghost' : ''}"></button>`);
        b.textContent = a.label;
        b.onclick = () => {
          if (a.validate) { const r = a.validate(m); if (r === false) return; finish(r === true ? a.value : r); return; }
          finish(a.value);
        };
        if (a.default) setTimeout(() => b.focus(), 30);
        actions.appendChild(b);
      }
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(o.cancelValue === undefined ? null : o.cancelValue); } };
      document.addEventListener('keydown', onKey, true);
      back.addEventListener('mousedown', (e) => { if (e.target === back && o.dismissable !== false) finish(o.cancelValue === undefined ? null : o.cancelValue); });
      let tick = null;
      if (o.timeout) {
        let left = o.timeout;
        const lbl = h('<span class="muted" style="margin-right:auto;align-self:center;font-size:12.5px"></span>');
        actions.prepend(lbl);
        const upd = () => { lbl.textContent = `${left} san.`; };
        upd();
        tick = setInterval(() => { left--; upd(); if (left <= 0) finish(o.timeoutValue); }, 1000);
      }
      back.appendChild(m);
      document.body.appendChild(back);
      hydrateIcons(m);
      if (o.onOpen) o.onOpen(m, finish);
    });
  }

  async function copyText(text) {
    try {
      if (window.korpuNative) { window.korpuNative.clipboardWrite(text); return true; }
      await navigator.clipboard.writeText(text);
      return true;
    } catch { return false; }
  }

  K.ui = { icon, LOGO, $, $$, h, hydrateIcons, toast, modal, copyText };
})(globalThis.Korpu = globalThis.Korpu || {});
