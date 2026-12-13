/* ui.js — небольшие помощники интерфейса: элементы, иконки, модальные окна, уведомления */
window.UI = (function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'readOnly', 'contentEditable']);

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'html') el.innerHTML = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (PROPS.has(k)) el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    append(el, children);
    return el;
  }
  // Заменяет содержимое; массивы разворачиваются, null/false пропускаются
  function fill(el, ...children) { el.replaceChildren(); return append(el, children); }
  function append(el, children) {
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const ICONS = {
    select: '<path d="M4.04 4.04 10.5 20l2.3-6.9L19.7 10.8z"/><path d="m13 13 6 6"/>',
    hand: '<path d="M18 11V6a2 2 0 0 0-4 0v5"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
    text: '<path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    note: '<path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z"/><path d="M15 3v6h6"/>',
    shapes: '<path d="M8.3 10a.7.7 0 0 1-.63-1.08L11.4 3a.7.7 0 0 1 1.2-.04L16.3 8.9a.7.7 0 0 1-.57 1.1Z"/><rect x="3" y="14" width="7" height="7" rx="1"/><circle cx="17.5" cy="17.5" r="3.5"/>',
    file: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
    redo: '<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/>',
    expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    fit: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6"/><path d="M22 11h-6"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    minus: '<path d="M5 12h14"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    board: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18"/><path d="M9 21V9"/>',
    chevronL: '<path d="m15 18-6-6 6-6"/>',
    chevronR: '<path d="m9 18 6-6-6-6"/>',
    chevronD: '<path d="m6 9 6 6 6-6"/>',
    cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/><path d="m9.5 14 2 2 3.5-3.5"/>',
    cloudOff: '<path d="m2 2 20 20"/><path d="M5.78 5.78A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.31-.2"/><path d="M21.53 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7 7 0 0 0 10.5 5.1"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    quiz: '<path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
    chart: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    sliders: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/>',
    eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    play: '<path d="M6 3l14 9-14 9V3z"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
    arrowUpRight: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
    layers: '<path d="m12 2 10 5-10 5L2 7l10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
    dup: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v12h14V9"/>',
    qr: '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>',
    s_rect: '<rect x="3" y="5" width="18" height="14" rx="2"/>',
    s_ellipse: '<ellipse cx="12" cy="12" rx="9" ry="7"/>',
    s_triangle: '<path d="M12 4 21 20H3z"/>',
    s_rtriangle: '<path d="M4 4v16h16z"/>',
    s_line: '<path d="M4 20 20 4"/>',
    s_arrow: '<path d="M4 20 20 4"/><path d="M10 4h10v10"/>',
    bold: '<path d="M6 12h9a4 4 0 0 1 0 8H6V4h8a4 4 0 0 1 0 8"/>',
    highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    timer: '<path d="M10 2h4"/><path d="M12 14l3-3"/><circle cx="12" cy="14" r="8"/>',
    minimize: '<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/><path d="m3 21 7-7"/>',
    award: '<circle cx="12" cy="8" r="6"/><path d="M15.48 12.89 17 22l-5-3-5 3 1.52-9.11"/>',
    server: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01"/><path d="M6 17h.01"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    wifi: '<path d="M5 13a10 10 0 0 1 14 0"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 20 0"/><path d="M12 20h.01"/>',
  };

  function svg(name, size = 20, sw = 1.8) {
    const p = ICONS[name] || '';
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  }
  function icon(name, size, sw) { return h('span', { class: 'ic', html: svg(name, size, sw) }); }

  // ---------- уведомления ----------
  function toast(msg, type = 'info', ms = 3200) {
    let box = $('#toasts');
    if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
    const t = h('div', { class: 'toast ' + type, role: 'status' }, msg);
    box.append(t);
    requestAnimationFrame(() => t.classList.add('show'));
    setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
  }

  // ---------- модальные окна ----------
  function modal({ title, body, actions = [], wide = false, onClose, dismissible = true, className = '' }) {
    const back = h('div', { class: 'modal-back' });
    const closeBtn = dismissible ? h('button', { class: 'icon-btn', 'aria-label': 'Закрыть', html: svg('x'), onclick: () => close() }) : null;
    const foot = actions.length ? h('div', { class: 'modal-foot' },
      actions.map(a => h('button', { class: 'btn ' + (a.kind || ''), type: 'button', onclick: () => a.onClick ? a.onClick(close) : close() }, a.label))) : null;
    const box = h('div', { class: 'modal ' + (wide ? 'wide ' : '') + className, role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'modal-head' }, h('h3', null, title), closeBtn),
      h('div', { class: 'modal-body' }, body),
      foot);
    back.append(box);
    if (dismissible) back.addEventListener('pointerdown', e => { if (e.target === back) close(); });
    const onKey = e => { if (e.key === 'Escape' && dismissible && back === $$('.modal-back').pop()) close(); };
    document.addEventListener('keydown', onKey);
    document.body.append(back);
    requestAnimationFrame(() => back.classList.add('open'));
    let closed = false;
    function close() {
      if (closed) return; closed = true;
      document.removeEventListener('keydown', onKey);
      back.remove();
      if (onClose) onClose();
    }
    return { el: box, body: box.querySelector('.modal-body'), foot, close };
  }

  function confirmDialog(text, { ok = 'Да', danger = false, title = 'Подтверждение' } = {}) {
    return new Promise(res => {
      let result = false;
      modal({
        title, body: h('p', { class: 'muted-p' }, text),
        actions: [
          { label: 'Отмена', onClick: c => c() },
          { label: ok, kind: danger ? 'danger' : 'primary', onClick: c => { result = true; c(); } },
        ],
        onClose: () => res(result),
      });
    });
  }

  // ---------- всплывающие меню ----------
  let openPop = null;
  function closePopover() { if (openPop) openPop.close(); }
  function popover(anchor, content, { align = 'right', className = '' } = {}) {
    if (openPop && openPop.anchor === anchor) { closePopover(); return null; }
    closePopover();
    const p = h('div', { class: 'popover ' + className }, content);
    document.body.append(p);
    const r = anchor.getBoundingClientRect();
    const pw = p.offsetWidth, ph = p.offsetHeight;
    let left = align === 'right' ? r.right - pw : r.left;
    left = Math.max(8, Math.min(left, innerWidth - pw - 8));
    let top = r.bottom + 8;
    if (top + ph > innerHeight - 8) top = Math.max(8, r.top - ph - 8);
    p.style.left = left + 'px'; p.style.top = top + 'px';
    const off = e => { if (!p.contains(e.target) && !anchor.contains(e.target)) close(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    setTimeout(() => { document.addEventListener('pointerdown', off, true); document.addEventListener('keydown', onKey); });
    function close() {
      p.remove();
      document.removeEventListener('pointerdown', off, true);
      document.removeEventListener('keydown', onKey);
      if (openPop && openPop.el === p) openPop = null;
    }
    openPop = { el: p, anchor, close };
    return openPop;
  }
  function menu(anchor, items, opts) {
    let pop;
    const list = h('div', { class: 'menu' }, items.filter(Boolean).map(it => it === '-' ? h('div', { class: 'menu-sep' }) :
      h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), disabled: !!it.disabled, onclick: () => { pop && pop.close(); it.onClick && it.onClick(); } },
        it.icon ? icon(it.icon, 18) : null, h('span', null, it.label))));
    pop = popover(anchor, list, opts);
    return pop;
  }

  // ---------- аватары ----------
  function soft(color, a = '24') { return /^#[0-9a-f]{6}$/i.test(color || '') ? color + a : '#EEEDFC'; }
  function initials(p) { return (((p.name || '')[0] || '') + ((p.surname || '')[0] || '')).toUpperCase() || '?'; }
  function avatar(p, size = 32) {
    const color = p.color || '#5B4FD6';
    const el = h('span', {
      class: 'avatar', title: [p.name, p.surname].filter(Boolean).join(' '),
      style: { width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.36) + 'px', background: soft(color), color },
    });
    if (p.avatar) el.append(h('img', { src: p.avatar, alt: '' }));
    else el.textContent = initials(p);
    return el;
  }

  // ---------- файлы ----------
  function readDataURL(file) {
    return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
  }
  function loadImg(src) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  }
  async function readImage(file, max = 1400, q = 0.82) {
    const url = await readDataURL(file);
    const img = await loadImg(url);
    const w = img.naturalWidth, hh = img.naturalHeight;
    const s = Math.min(1, max / Math.max(w, hh));
    if (s === 1 && file.size < 350000) return { src: url, w, h: hh };
    const c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(hh * s);
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0, c.width, c.height);
    return { src: c.toDataURL('image/jpeg', q), w: c.width, h: c.height };
  }
  async function readAvatar(file, size = 112) {
    const img = await loadImg(await readDataURL(file));
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement('canvas'); c.width = c.height = size;
    c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
    return c.toDataURL('image/jpeg', 0.85);
  }
  function dataURLtoBlob(url) {
    const i = url.indexOf(',');
    const head = url.slice(5, i);
    const mime = head.split(';')[0] || 'application/octet-stream';
    const body = url.slice(i + 1);
    if (/;base64/.test(head)) {
      const bin = atob(body); const arr = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
      return new Blob([arr], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
  }
  function openDataURL(url, name) {
    try {
      const blob = dataURLtoBlob(url);
      const href = URL.createObjectURL(blob);
      const a = h('a', { href, target: '_blank', rel: 'noopener' });
      if (!/^(application\/pdf|image\/|text\/plain)/.test(blob.type)) a.download = name || 'file';
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60000);
    } catch (e) {
      toast('Не удалось открыть файл', 'error');
    }
  }
  function download(blob, name) {
    const href = URL.createObjectURL(blob);
    const a = h('a', { href, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }
  function fmtSize(b) {
    if (b < 1024) return b + ' Б';
    if (b < 1048576) return Math.round(b / 1024) + ' КБ';
    return (b / 1048576).toFixed(1).replace('.', ',') + ' МБ';
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.ceil(sec));
    return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  }
  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
    return many;
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); toast('Скопировано'); }
    catch (e) {
      const ta = h('textarea', { value: t, style: { position: 'fixed', opacity: '0' } });
      document.body.append(ta); ta.select();
      try { document.execCommand('copy'); toast('Скопировано'); } catch (_) { toast('Не удалось скопировать', 'error'); }
      ta.remove();
    }
  }
  function isTyping(e) {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }
  function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  return {
    $, $$, h, append, fill, svg, icon, toast, modal, confirmDialog, popover, closePopover, menu, avatar, soft, initials,
    readDataURL, readImage, readAvatar, openDataURL, download, fmtSize, fmtTime, plural, copyText, isTyping, hash, loadImg,
  };
})();
