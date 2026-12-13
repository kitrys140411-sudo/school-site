/*
 * board.js — интерактивная доска на Canvas.
 * Бесконечное полотно, кисть/ластик, текст, заметки, фигуры, изображения и файлы,
 * выделение/перемещение/масштаб элементов, отмена/повтор, курсоры участников,
 * синхронизация штрихов в реальном времени, режим показа (ученики следуют за учителем).
 *
 * Данные: sessions/{code}/elements/{boardId}/{elId}
 *         sessions/{code}/live/{uid}      — штрих, который рисуется прямо сейчас
 *         sessions/{code}/cursors/{uid}   — положение курсора
 */
window.Board = (function () {
  'use strict';
  const { h, svg, toast } = UI;

  const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const ACCENT = '#5B4FD6';

  let wrap, canvas, ctx, selBar, fileInput, editorEl = null;
  let W = 0, H = 0, dpr = 1, rect = { left: 0, top: 0 };
  const cam = { x: -80, y: -60, z: 1 };
  let code = null, me = null, boardId = null, hooks = {};
  let els = {}, sorted = [];
  const cache = new Map();
  let live = {}, cursors = {}, people = {};
  let tool = 'select';
  const opts = { color: '#1F1D2B', width: 4, eraser: false, hl: false, shape: 'rect', fill: false, size: 24, bold: false, note: '#FFF6D9' };
  let selected = null, drag = null, editing = null, pinch = null;
  const pointers = new Map();
  let spaceDown = false, penSeen = false, follow = null, locked = false, bg = 'dots';
  let undoStack = [], redoStack = [];
  let raf = 0, needFit = false, alive = false;
  let unsubs = [], boardUnsub = null, winL = [], ro = null;
  let lastTap = { id: null, t: 0 };
  let pendingFilePos = null;
  const throttles = {};

  // ---------------- утилиты ----------------
  const r1 = v => Math.round(v * 10) / 10;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const toWorld = (sx, sy) => ({ x: sx / cam.z + cam.x, y: sy / cam.z + cam.y });
  const toScreen = (wx, wy) => ({ x: (wx - cam.x) * cam.z, y: (wy - cam.y) * cam.z });
  const elPath = (id, b = boardId) => `sessions/${code}/elements/${b}/${id}`;
  const isTeacher = () => me && me.role === 'teacher';
  const canModify = el => isTeacher() || (el.by === me.uid && !locked);
  const canDraw = () => isTeacher() || !locked;

  function throttle(name, ms, fn) {
    const t = throttles[name] || (throttles[name] = { last: 0, timer: 0, fn: null });
    t.fn = fn;
    const now = performance.now(), wait = t.last + ms - now;
    if (wait <= 0) { t.last = now; clearTimeout(t.timer); t.timer = 0; fn(); }
    else if (!t.timer) t.timer = setTimeout(() => { t.timer = 0; t.last = performance.now(); t.fn(); }, wait);
  }
  function cancelThrottle(name) { const t = throttles[name]; if (t) { clearTimeout(t.timer); t.timer = 0; } }

  function onWin(type, fn, o) { window.addEventListener(type, fn, o); winL.push([type, fn, o]); }

  // ---------------- жизненный цикл ----------------
  function init(container, o) {
    destroy();
    alive = true;
    code = o.code; me = o.me; hooks = o.hooks || {};
    wrap = container;
    canvas = h('canvas', { class: 'board-canvas', 'aria-label': 'Интерактивная доска' });
    wrap.prepend(canvas);
    ctx = canvas.getContext('2d');
    selBar = h('div', { class: 'sel-bar hidden' });
    fileInput = h('input', { type: 'file', multiple: true, accept: 'image/*,.pdf,.txt,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt', style: { display: 'none' } });
    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      const at = pendingFilePos;
      pendingFilePos = null;
      addFiles(files, at);
      if (tool === 'file') setTool('select');
    });
    wrap.append(selBar, fileInput);

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', () => { if (!drag) DB.remove(`sessions/${code}/cursors/${me.uid}`); });
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    wrap.addEventListener('dragover', e => { e.preventDefault(); });
    wrap.addEventListener('drop', e => {
      e.preventDefault();
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (files.length) { updateRect(); addFiles(files, toWorld(e.clientX - rect.left, e.clientY - rect.top)); }
    });
    onWin('keydown', onKey);
    onWin('keyup', e => { if (e.code === 'Space') { spaceDown = false; updateCursorStyle(); } });
    onWin('blur', () => { spaceDown = false; });
    onWin('paste', onPaste);

    ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();
    unsubs.push(DB.on(`sessions/${code}/live`, v => { live = v || {}; requestRender(); }));
    unsubs.push(DB.on(`sessions/${code}/cursors`, v => { cursors = v || {}; requestRender(); }));
    setBackground(bg);
    updateCursorStyle();
    // после загрузки шрифта пересчитываем размеры текста и переносы в заметках
    if (document.fonts) {
      const relayout = () => { if (!alive) return; cache.forEach(c => { delete c.tl; delete c.nl; }); requestRender(); };
      document.fonts.ready.then(relayout);
      document.fonts.addEventListener && document.fonts.addEventListener('loadingdone', relayout);
      unsubs.push(() => document.fonts.removeEventListener && document.fonts.removeEventListener('loadingdone', relayout));
    }
  }

  function destroy() {
    if (!alive) return;
    alive = false;
    commitEdit();
    if (me && code) { DB.remove(`sessions/${code}/cursors/${me.uid}`); DB.remove(`sessions/${code}/live/${me.uid}`); }
    unsubs.forEach(f => f()); unsubs = [];
    if (boardUnsub) boardUnsub(); boardUnsub = null;
    winL.forEach(([t, f, o]) => window.removeEventListener(t, f, o)); winL = [];
    if (ro) ro.disconnect(); ro = null;
    Object.keys(throttles).forEach(cancelThrottle);
    if (raf) cancelAnimationFrame(raf); raf = 0;
    if (canvas) canvas.remove();
    if (selBar) selBar.remove();
    if (fileInput) fileInput.remove();
    els = {}; sorted = []; cache.clear(); live = {}; cursors = {};
    selected = null; drag = null; editing = null; pinch = null; pointers.clear();
    undoStack = []; redoStack = []; follow = null; locked = false; boardId = null;
  }

  function resize() {
    if (!wrap) return;
    const r = wrap.getBoundingClientRect();
    W = r.width; H = r.height; rect = r;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    if (follow) applyFollow();
    camChanged(true);
  }
  function updateRect() { rect = canvas.getBoundingClientRect(); }

  function setBoard(id) {
    if (id === boardId) return;
    commitEdit();
    if (boardUnsub) boardUnsub();
    boardId = id;
    els = {}; sorted = []; cache.clear(); setSelected(null);
    undoStack = []; redoStack = []; emitHistory();
    needFit = !follow;
    boardUnsub = DB.on(`sessions/${code}/elements/${id}`, syncEls);
    requestRender();
  }

  function syncEls(val) {
    val = val || {};
    const next = {};
    for (const [id, el] of Object.entries(val)) {
      if (!el || !el.type) continue;
      next[id] = (els[id] && els[id].v === el.v) ? els[id] : Object.assign({}, el, { id });
    }
    for (const id of Object.keys(els)) if (!next[id] || next[id] !== els[id]) cache.delete(id);
    els = next;
    sorted = Object.values(els).sort((a, b) => ((a.z || a.ts || 0) - (b.z || b.ts || 0)) || (a.id < b.id ? -1 : 1));
    if (selected && !els[selected]) setSelected(null);
    if (needFit) { needFit = false; if (sorted.length) fit(1); else resetCam(); }
    requestRender();
  }

  // ---------------- запись изменений ----------------
  function stripId(el) { const d = Object.assign({}, el); delete d.id; return d; }
  function put(el, b = boardId) {
    const data = stripId(el);
    data.v = DB.key();
    const p = DB.set(elPath(el.id, b), data);
    if (hooks.onSaving) hooks.onSaving(p);
    return p;
  }
  function del(id, b = boardId) {
    const p = DB.remove(elPath(id, b));
    if (hooks.onSaving) hooks.onSaving(p);
    return p;
  }
  function pushUndo(a) { a.b = boardId; undoStack.push(a); if (undoStack.length > 100) undoStack.shift(); redoStack = []; emitHistory(); }
  function emitHistory() { if (hooks.onHistory) hooks.onHistory(undoStack.length > 0, redoStack.length > 0); }

  function addEl(el, record = true) {
    el.id = el.id || DB.key();
    el.by = el.by || me.uid;
    el.ts = el.ts || DB.now();
    put(el);
    if (record) pushUndo({ t: 'add', el: Object.assign({}, el) });
    return el;
  }
  function removeEl(el, record = true) {
    del(el.id);
    if (record) pushUndo({ t: 'del', el: Object.assign({}, el) });
  }
  function updateEl(before, after, record = true) {
    put(after);
    if (record) pushUndo({ t: 'upd', before: Object.assign({}, before), after: Object.assign({}, after) });
  }
  function applyAction(a, reverse) {
    switch (a.t) {
      case 'add': reverse ? del(a.el.id, a.b) : put(a.el, a.b); break;
      case 'del': reverse ? put(a.el, a.b) : del(a.el.id, a.b); break;
      case 'upd': put(reverse ? a.before : a.after, a.b); break;
      case 'group': (reverse ? a.items.slice().reverse() : a.items).forEach(i => applyAction(Object.assign({ b: a.b }, i), reverse)); break;
      case 'clear': {
        const p = reverse
          ? DB.set(`sessions/${code}/elements/${a.b}`, Object.fromEntries(a.els.map(e => { const d = stripId(e); d.v = DB.key(); return [e.id, d]; })))
          : DB.remove(`sessions/${code}/elements/${a.b}`);
        if (hooks.onSaving) hooks.onSaving(p);
        break;
      }
    }
  }
  function undo() {
    commitEdit();
    if (!canDraw()) return denied();
    const a = undoStack.pop(); if (!a) return;
    if (a.b !== boardId) { undoStack = []; emitHistory(); return; }
    applyAction(a, true); redoStack.push(a); emitHistory();
  }
  function redo() {
    commitEdit();
    if (!canDraw()) return denied();
    const a = redoStack.pop(); if (!a) return;
    if (a.b !== boardId) { redoStack = []; emitHistory(); return; }
    applyAction(a, false); undoStack.push(a); emitHistory();
  }
  function clear() {
    if (!sorted.length) return;
    pushUndo({ t: 'clear', els: sorted.map(e => Object.assign({}, e)) });
    const p = DB.remove(`sessions/${code}/elements/${boardId}`);
    if (hooks.onSaving) hooks.onSaving(p);
  }

  // ---------------- геометрия ----------------
  function bbox(el) {
    switch (el.type) {
      case 'stroke': {
        const c = getCache(el);
        if (!c.bb) {
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          const p = el.pts || [];
          for (let i = 0; i < p.length; i += 2) { if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i]; if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1]; }
          const m = (el.w || 2) / 2;
          c.bb = isFinite(x0) ? { x: x0 - m, y: y0 - m, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m } : { x: 0, y: 0, w: 0, h: 0 };
        }
        return c.bb;
      }
      case 'shape': {
        const m = (el.w || 2) / 2;
        return { x: Math.min(el.x1, el.x2) - m, y: Math.min(el.y1, el.y2) - m, w: Math.abs(el.x2 - el.x1) + 2 * m, h: Math.abs(el.y2 - el.y1) + 2 * m };
      }
      case 'text': {
        const t = textLayout(el);
        return { x: el.x, y: el.y, w: t.w, h: t.h };
      }
      case 'note': return { x: el.x, y: el.y, w: el.w, h: noteLayout(el).h };
      default: return { x: el.x, y: el.y, w: el.w, h: el.h };
    }
  }
  function distSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
    t = clamp(t, 0, 1);
    const x = ax + t * dx - px, y = ay + t * dy - py;
    return Math.sqrt(x * x + y * y);
  }
  function nearStroke(el, x, y, tol) {
    const p = el.pts || [];
    if (p.length === 2) return Math.hypot(p[0] - x, p[1] - y) <= tol;
    for (let i = 0; i + 3 < p.length; i += 2) if (distSeg(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= tol) return true;
    return false;
  }
  function hitEl(el, x, y, tol) {
    const b = bbox(el);
    if (x < b.x - tol || x > b.x + b.w + tol || y < b.y - tol || y > b.y + b.h + tol) return false;
    if (el.type === 'stroke') return nearStroke(el, x, y, tol + (el.w || 2) / 2);
    if (el.type === 'shape' && (el.kind === 'line' || el.kind === 'arrow')) return distSeg(x, y, el.x1, el.y1, el.x2, el.y2) <= tol + (el.w || 2) / 2;
    return true;
  }
  function hit(x, y) {
    const tol = 6 / cam.z;
    for (let i = sorted.length - 1; i >= 0; i--) if (hitEl(sorted[i], x, y, tol)) return sorted[i];
    return null;
  }
  function moved(el, dx, dy) {
    const n = Object.assign({}, el);
    if (el.type === 'stroke') n.pts = el.pts.map((v, i) => r1(v + (i % 2 ? dy : dx)));
    else if (el.type === 'shape') { n.x1 = r1(el.x1 + dx); n.x2 = r1(el.x2 + dx); n.y1 = r1(el.y1 + dy); n.y2 = r1(el.y2 + dy); }
    else { n.x = r1(el.x + dx); n.y = r1(el.y + dy); }
    return n;
  }
  function resized(el, bb, nx, ny) {
    const sw = Math.max(16, nx - bb.x) / Math.max(1, bb.w);
    const sh = Math.max(16, ny - bb.y) / Math.max(1, bb.h);
    const n = Object.assign({}, el);
    switch (el.type) {
      case 'note': n.w = Math.max(140, r1(el.w * sw)); n.h = Math.max(80, r1(bb.h * sh)); break;
      case 'image': n.w = Math.max(40, r1(el.w * sw)); n.h = r1(el.h * (n.w / el.w)); break;
      case 'text': n.size = clamp(Math.round((el.size || 24) * sw), 8, 240); break;
      case 'shape':
        n.x1 = r1(bb.x + (el.x1 - bb.x) * sw); n.x2 = r1(bb.x + (el.x2 - bb.x) * sw);
        n.y1 = r1(bb.y + (el.y1 - bb.y) * sh); n.y2 = r1(bb.y + (el.y2 - bb.y) * sh);
        break;
      case 'stroke': n.pts = el.pts.map((v, i) => r1(i % 2 ? bb.y + (v - bb.y) * sh : bb.x + (v - bb.x) * sw)); break;
    }
    return n;
  }
  const resizable = el => el.type !== 'file';

  // ---------------- кэш и раскладка ----------------
  function getCache(el) {
    let c = cache.get(el.id);
    if (!c || c.v !== el.v || c.ref !== el) { c = { v: el.v, ref: el }; if (el.id) cache.set(el.id, c); }
    return c;
  }
  function buildPath(p) {
    const path = new Path2D();
    const n = (p || []).length / 2;
    if (!n) return path;
    path.moveTo(p[0], p[1]);
    if (n === 1) { path.lineTo(p[0] + 0.01, p[1]); return path; }
    if (n === 2) { path.lineTo(p[2], p[3]); return path; }
    for (let i = 1; i < n - 1; i++) {
      const x = p[2 * i], y = p[2 * i + 1];
      path.quadraticCurveTo(x, y, (x + p[2 * i + 2]) / 2, (y + p[2 * i + 3]) / 2);
    }
    path.lineTo(p[2 * n - 2], p[2 * n - 1]);
    return path;
  }
  function fontOf(size, weight) { return `${weight} ${size}px ${FONT}`; }
  function textLayout(el) {
    const c = getCache(el);
    if (!c.tl) {
      const size = el.size || 24, lh = size * 1.25;
      const lines = String(el.text || '').split('\n');
      ctx.save(); ctx.font = fontOf(size, el.bold ? 700 : 400);
      const w = Math.max(size * 0.6, ...lines.map(l => ctx.measureText(l).width));
      ctx.restore();
      c.tl = { lines, lh, size, w, h: lines.length * lh };
    }
    return c.tl;
  }
  const NOTE_PAD = 20, NOTE_BASE = 16;
  function noteLayout(el) {
    const c = getCache(el);
    if (!c.nl) {
      const maxW = el.w - NOTE_PAD * 2, out = [];
      let y = NOTE_PAD;
      ctx.save();
      for (const raw of String(el.text || '').split('\n')) {
        let size = NOTE_BASE, weight = 400, txt = raw, color = '#1F1D2B';
        if (raw.startsWith('# ')) { size = NOTE_BASE * 1.9; weight = 500; txt = raw.slice(2); }
        else if (raw.startsWith('## ')) { size = NOTE_BASE * 0.95; weight = 700; txt = raw.slice(3); }
        else if (raw.startsWith('> ')) { size = NOTE_BASE * 0.8; color = '#8A8A99'; txt = raw.slice(2); }
        const f = fontOf(size, weight), lh = size * 1.45;
        ctx.font = f;
        if (!txt.trim()) { y += lh * 0.55; continue; }
        let line = '';
        for (const word of txt.split(' ')) {
          const t = line ? line + ' ' + word : word;
          if (line && ctx.measureText(t).width > maxW) { out.push({ t: line, f, y, lh, color }); y += lh; line = word; }
          else line = t;
        }
        out.push({ t: line, f, y, lh, color }); y += lh;
      }
      ctx.restore();
      c.nl = { lines: out, h: Math.max(el.h || 0, y + NOTE_PAD) };
    }
    return c.nl;
  }

  // ---------------- отрисовка ----------------
  function requestRender() { if (!raf && alive) raf = requestAnimationFrame(render); }

  function rr(c, x, y, w, hh, r) {
    r = Math.min(r, w / 2, hh / 2);
    c.beginPath();
    c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + hh, r); c.arcTo(x + w, y + hh, x, y + hh, r);
    c.arcTo(x, y + hh, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }
  function drawStroke(c, s, nocache) {
    const p = nocache ? buildPath(s.pts) : (getCache(s).path || (getCache(s).path = buildPath(s.pts)));
    c.save();
    c.strokeStyle = s.color || '#000'; c.lineWidth = s.w || 2; c.lineCap = 'round'; c.lineJoin = 'round';
    if (s.hl) c.globalAlpha = 0.35;
    c.stroke(p);
    c.restore();
  }
  function shapePath(el) {
    const { kind, x1, y1, x2, y2 } = el, p = new Path2D();
    const x = Math.min(x1, x2), y = Math.min(y1, y2), w = Math.abs(x2 - x1), hh = Math.abs(y2 - y1);
    switch (kind) {
      case 'ellipse': p.ellipse(x + w / 2, y + hh / 2, w / 2 || 0.1, hh / 2 || 0.1, 0, 0, Math.PI * 2); break;
      case 'triangle': p.moveTo(x + w / 2, y); p.lineTo(x + w, y + hh); p.lineTo(x, y + hh); p.closePath(); break;
      case 'rtriangle': p.moveTo(x, y); p.lineTo(x, y + hh); p.lineTo(x + w, y + hh); p.closePath(); break;
      case 'line': case 'arrow': {
        p.moveTo(x1, y1); p.lineTo(x2, y2);
        if (kind === 'arrow') {
          const a = Math.atan2(y2 - y1, x2 - x1), L = Math.max(12, (el.w || 2) * 4);
          p.moveTo(x2 - L * Math.cos(a - 0.45), y2 - L * Math.sin(a - 0.45)); p.lineTo(x2, y2);
          p.lineTo(x2 - L * Math.cos(a + 0.45), y2 - L * Math.sin(a + 0.45));
        }
        break;
      }
      default: {
        const r = Math.min(6, w / 2, hh / 2);
        p.moveTo(x + r, y); p.arcTo(x + w, y, x + w, y + hh, r); p.arcTo(x + w, y + hh, x, y + hh, r);
        p.arcTo(x, y + hh, x, y, r); p.arcTo(x, y, x + w, y, r); p.closePath();
      }
    }
    return p;
  }
  function drawShape(c, el, nocache) {
    const cc = nocache ? {} : getCache(el);
    const p = cc.path || (cc.path = shapePath(el));
    c.save();
    c.lineWidth = el.w || 2; c.strokeStyle = el.color || '#000'; c.lineJoin = 'round'; c.lineCap = 'round';
    if (el.fill && el.kind !== 'line' && el.kind !== 'arrow') { c.fillStyle = el.color; c.globalAlpha = 0.14; c.fill(p); c.globalAlpha = 1; }
    c.stroke(p);
    c.restore();
  }
  function drawText(c, el) {
    const t = textLayout(el);
    c.save();
    c.font = fontOf(t.size, el.bold ? 700 : 400); c.fillStyle = el.color || '#1F1D2B'; c.textBaseline = 'middle';
    t.lines.forEach((l, i) => c.fillText(l, el.x, el.y + i * t.lh + t.lh / 2));
    c.restore();
  }
  function drawNote(c, el, hideText) {
    const L = noteLayout(el);
    c.save();
    c.shadowColor = 'rgba(31,29,43,0.08)'; c.shadowBlur = 16; c.shadowOffsetY = 4;
    rr(c, el.x, el.y, el.w, L.h, 10);
    c.fillStyle = el.color || '#FFF6D9'; c.fill();
    c.shadowColor = 'transparent';
    c.strokeStyle = 'rgba(31,29,43,0.08)'; c.lineWidth = 1; c.stroke();
    if (!hideText) {
      c.textBaseline = 'middle';
      for (const l of L.lines) { c.font = l.f; c.fillStyle = l.color; c.fillText(l.t, el.x + NOTE_PAD, el.y + l.y + l.lh / 2); }
    }
    c.restore();
  }
  const imgCache = new Map();
  function imgFor(el) {
    let im = imgCache.get(el.id);
    if (!im || im.dataset.src !== String(el.src).slice(-64)) {
      im = new Image(); im.dataset.src = String(el.src).slice(-64);
      im.onload = requestRender; im.src = el.src;
      imgCache.set(el.id, im);
    }
    return im;
  }
  function drawImage(c, el) {
    const img = imgFor(el);
    c.save();
    rr(c, el.x, el.y, el.w, el.h, 8);
    if (img.complete && img.naturalWidth) { c.clip(); c.drawImage(img, el.x, el.y, el.w, el.h); }
    else { c.fillStyle = '#EFEFF4'; c.fill(); }
    c.restore();
  }
  function ext(name) { const m = /\.([a-z0-9]{1,5})$/i.exec(name || ''); return m ? m[1].toUpperCase() : 'FILE'; }
  function fitText(c, t, maxW) {
    if (c.measureText(t).width <= maxW) return t;
    while (t.length > 1 && c.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }
  function drawFile(c, el) {
    const { x, y, w, h: hh } = el;
    c.save();
    c.shadowColor = 'rgba(31,29,43,0.06)'; c.shadowBlur = 12; c.shadowOffsetY = 2;
    rr(c, x, y, w, hh, 12); c.fillStyle = '#fff'; c.fill();
    c.shadowColor = 'transparent'; c.strokeStyle = '#E6E6EC'; c.lineWidth = 1; c.stroke();
    rr(c, x + 14, y + 14, 40, hh - 28, 8); c.fillStyle = '#EEEDFC'; c.fill();
    c.fillStyle = ACCENT; c.font = fontOf(10, 700); c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(ext(el.name).slice(0, 4), x + 34, y + hh / 2);
    c.textAlign = 'left';
    c.fillStyle = '#1F1D2B'; c.font = fontOf(14, 600);
    c.fillText(fitText(c, el.name || 'Файл', w - 68 - 40), x + 68, y + hh / 2 - 10);
    c.fillStyle = '#8A8A99'; c.font = fontOf(12, 400);
    c.fillText(`${ext(el.name)} · ${UI.fmtSize(el.size || 0)}`, x + 68, y + hh / 2 + 11);
    c.strokeStyle = '#8A8A99'; c.lineWidth = 1.6; c.lineCap = 'round';
    const ax = x + w - 28, ay = y + hh / 2;
    c.beginPath(); c.moveTo(ax - 5, ay + 5); c.lineTo(ax + 5, ay - 5); c.moveTo(ax - 2, ay - 5); c.lineTo(ax + 5, ay - 5); c.lineTo(ax + 5, ay + 2); c.stroke();
    c.restore();
  }
  function drawEl(c, el, nocache) {
    switch (el.type) {
      case 'stroke': drawStroke(c, el, nocache); break;
      case 'shape': drawShape(c, el, nocache); break;
      case 'text': drawText(c, el); break;
      case 'note': drawNote(c, el); break;
      case 'image': drawImage(c, el); break;
      case 'file': drawFile(c, el); break;
    }
  }

  function render() {
    raf = 0;
    if (!alive) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.setTransform(dpr * cam.z, 0, 0, dpr * cam.z, -cam.x * cam.z * dpr, -cam.y * cam.z * dpr);
    const vx = cam.x, vy = cam.y, vw = W / cam.z, vh = H / cam.z;

    for (const el of sorted) {
      if (drag && drag.id === el.id) {
        if (drag.type === 'move') { ctx.save(); ctx.translate(drag.dx, drag.dy); drawEl(ctx, el); ctx.restore(); continue; }
        if (drag.type === 'resize' && drag.temp) { drawEl(ctx, drag.temp, true); continue; }
      }
      if (editing && editing.id === el.id) { if (el.type === 'note') drawNote(ctx, editing.el, true); continue; }
      const b = bbox(el);
      if (b.x > vx + vw || b.y > vy + vh || b.x + b.w < vx || b.y + b.h < vy) continue;
      drawEl(ctx, el);
    }
    if (editing && editing.isNew && editing.el.type === 'note') drawNote(ctx, editing.el, true);

    const now = DB.now();
    for (const [uid, l] of Object.entries(live)) {
      if (uid !== me.uid && l && l.b === boardId && l.pts && l.pts.length && !(l.t && now - l.t > 15000)) drawStroke(ctx, l, true);
    }
    if (drag && drag.type === 'draw') drawStroke(ctx, { pts: drag.pts, color: drag.color, w: drag.w, hl: drag.hl }, true);
    if (drag && drag.type === 'shape') drawShape(ctx, shapeFromDrag(), true);

    const sel = selected && els[selected];
    if (sel && !editing) {
      let b = bbox(drag && drag.type === 'resize' && drag.temp ? drag.temp : sel);
      if (drag && drag.type === 'move') b = { x: b.x + drag.dx, y: b.y + drag.dy, w: b.w, h: b.h };
      const pad = 4 / cam.z;
      ctx.save();
      ctx.strokeStyle = ACCENT; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([5 / cam.z, 4 / cam.z]);
      ctx.strokeRect(b.x - pad, b.y - pad, b.w + 2 * pad, b.h + 2 * pad);
      ctx.setLineDash([]);
      if (canModify(sel) && resizable(sel)) {
        const s = 10 / cam.z;
        ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5 / cam.z;
        ctx.fillRect(b.x + b.w + pad - s / 2, b.y + b.h + pad - s / 2, s, s);
        ctx.strokeRect(b.x + b.w + pad - s / 2, b.y + b.h + pad - s / 2, s, s);
      }
      ctx.restore();
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (drag && drag.type === 'erase' && drag.last) {
      const s = toScreen(drag.last.x, drag.last.y);
      ctx.beginPath(); ctx.arc(s.x, s.y, 12, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(31,29,43,.4)'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    drawCursors();
    positionEditor();
    positionSelBar();
  }

  function drawCursors() {
    const now = DB.now();
    for (const [uid, c] of Object.entries(cursors)) {
      if (uid === me.uid || !c || c.b !== boardId || now - (c.t || 0) > 20000) continue;
      const p = people[uid];
      if (!p) continue;
      const s = toScreen(c.x, c.y);
      if (s.x < -20 || s.y < -20 || s.x > W + 20 || s.y > H + 20) continue;
      const color = p.color || ACCENT;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(0, 15); ctx.lineTo(4, 11); ctx.lineTo(7, 17.5); ctx.lineTo(9.6, 16.4); ctx.lineTo(6.8, 10.2); ctx.lineTo(12, 10.2); ctx.closePath();
      ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
      const name = p.name || 'Участник';
      ctx.font = fontOf(11, 600);
      const tw = ctx.measureText(name).width;
      rr(ctx, 10, 18, tw + 14, 20, 5); ctx.fillStyle = color; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(name, 17, 28.5);
      ctx.restore();
    }
  }

  // ---------------- камера ----------------
  function camChanged(silent) {
    updateBg();
    requestRender();
    if (hooks.onZoom) hooks.onZoom(cam.z);
    if (!silent && hooks.onCamera) hooks.onCamera(getView());
  }
  function updateBg() {
    if (!wrap) return;
    let step = 24 * cam.z;
    while (step < 12) step *= 2;
    const ox = ((-cam.x * cam.z) % step + step) % step, oy = ((-cam.y * cam.z) % step + step) % step;
    wrap.style.backgroundSize = bg === 'lines' ? `100% ${step * 1.5}px` : `${step}px ${step}px`;
    wrap.style.backgroundPosition = bg === 'lines' ? `0 ${((-cam.y * cam.z) % (step * 1.5) + step * 1.5) % (step * 1.5)}px` : `${ox}px ${oy}px`;
  }
  function zoomAt(sx, sy, f) {
    if (follow) return;
    const w = toWorld(sx, sy);
    cam.z = clamp(cam.z * f, 0.1, 5);
    cam.x = w.x - sx / cam.z; cam.y = w.y - sy / cam.z;
    camChanged();
  }
  function zoomBy(f) { zoomAt(W / 2, H / 2, f); }
  function zoomReset() { zoomAt(W / 2, H / 2, 1 / cam.z); }
  function resetCam() { cam.z = 1; cam.x = -Math.min(120, W * 0.12); cam.y = -Math.min(100, H * 0.12); camChanged(); }
  function contentBox() {
    if (!sorted.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const el of sorted) { const b = bbox(el); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  function fit(maxZ = 2) {
    if (follow) return;
    const b = contentBox();
    if (!b) { resetCam(); return; }
    const padX = W < 700 ? 24 : 110, padY = W < 700 ? 90 : 80;
    const z = clamp(Math.min((W - padX * 2) / Math.max(b.w, 1), (H - padY * 2) / Math.max(b.h, 1)), 0.1, maxZ);
    cam.z = z;
    cam.x = b.x + b.w / 2 - W / 2 / z;
    cam.y = b.y + b.h / 2 - H / 2 / z;
    camChanged();
  }
  function getView() {
    return { x: r1(cam.x + W / 2 / cam.z), y: r1(cam.y + H / 2 / cam.z), w: r1(W / cam.z), h: r1(H / cam.z), b: boardId };
  }
  function setFollow(view) {
    follow = view || null;
    if (follow) applyFollow();
    updateCursorStyle();
  }
  function applyFollow() {
    if (!follow || !W) return;
    const z = clamp(Math.min(W / follow.w, H / follow.h), 0.1, 5);
    cam.z = z; cam.x = follow.x - W / 2 / z; cam.y = follow.y - H / 2 / z;
    camChanged(true);
  }

  // ---------------- ввод ----------------
  function pos(e) { return { x: e.clientX - rect.left, y: e.clientY - rect.top }; }

  function onDown(e) {
    e.preventDefault();
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae !== editorEl && ae.blur) ae.blur();
    updateRect();
    UI.closePopover();
    const s = pos(e);
    pointers.set(e.pointerId, s);
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
    if (e.pointerType === 'pen') penSeen = true;

    if (pointers.size === 2) { startPinch(); return; }
    if (pointers.size > 2) return;
    if (editing) { commitEdit(); return; }

    const panMode = tool === 'hand' || spaceDown || e.button === 1 || (e.pointerType === 'touch' && penSeen && tool !== 'select');
    if (panMode) { if (!follow) drag = { type: 'pan', sx: s.x, sy: s.y, cx: cam.x, cy: cam.y }; updateCursorStyle(); return; }
    if (e.button === 2) return;

    const w = toWorld(s.x, s.y);
    switch (tool) {
      case 'select': {
        const sel = selected && els[selected];
        if (sel && canModify(sel) && resizable(sel) && onHandle(sel, w, e.pointerType)) {
          drag = { type: 'resize', id: sel.id, orig: sel, bb: bbox(sel), temp: null };
          return;
        }
        const el = hit(w.x, w.y);
        if (el) {
          setSelected(el.id);
          drag = { type: canModify(el) ? 'move' : 'tap', id: el.id, start: w, dx: 0, dy: 0, orig: el };
        } else {
          setSelected(null);
          if (!follow) drag = { type: 'pan', sx: s.x, sy: s.y, cx: cam.x, cy: cam.y };
        }
        break;
      }
      case 'pen':
        if (!canDraw()) return denied();
        if (opts.eraser) { drag = { type: 'erase', removed: [], last: w }; eraseAt(w); }
        else drag = { type: 'draw', pts: [r1(w.x), r1(w.y)], color: opts.color, w: opts.hl ? Math.max(opts.width * 3, 14) : opts.width, hl: opts.hl || undefined };
        break;
      case 'shape':
        if (!canDraw()) return denied();
        drag = { type: 'shape', x1: w.x, y1: w.y, x2: w.x, y2: w.y };
        break;
      case 'text': case 'note': case 'file':
        if (!canDraw()) return denied();
        drag = { type: 'place', w };
        break;
    }
    requestRender();
  }

  function onMove(e) {
    const s = pos(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, s);
    if (pinch) { if (pointers.size >= 2) updatePinch(); return; }
    const w = toWorld(s.x, s.y);
    if (!follow || !drag) throttle('cur', 90, () => DB.set(`sessions/${code}/cursors/${me.uid}`, { x: r1(w.x), y: r1(w.y), b: boardId, t: DB.now() }));
    if (!drag) { hoverCursor(w); return; }

    switch (drag.type) {
      case 'pan':
        cam.x = drag.cx - (s.x - drag.sx) / cam.z; cam.y = drag.cy - (s.y - drag.sy) / cam.z;
        camChanged();
        break;
      case 'draw': {
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        const min = 1.2 / cam.z;
        for (const ev of (evs.length ? evs : [e])) {
          const p = pos(ev), wp = toWorld(p.x, p.y), n = drag.pts.length;
          if (Math.hypot(wp.x - drag.pts[n - 2], wp.y - drag.pts[n - 1]) >= min) drag.pts.push(r1(wp.x), r1(wp.y));
        }
        const d = drag;
        throttle('live', 80, () => { if (drag === d) DB.set(`sessions/${code}/live/${me.uid}`, { b: boardId, pts: d.pts, color: d.color, w: d.w, hl: d.hl || null, t: DB.now() }); });
        requestRender();
        break;
      }
      case 'erase': drag.last = w; eraseAt(w); requestRender(); break;
      case 'shape': {
        let x2 = w.x, y2 = w.y;
        if (e.shiftKey && opts.shape !== 'line' && opts.shape !== 'arrow') {
          const d = Math.max(Math.abs(x2 - drag.x1), Math.abs(y2 - drag.y1));
          x2 = drag.x1 + Math.sign(x2 - drag.x1 || 1) * d; y2 = drag.y1 + Math.sign(y2 - drag.y1 || 1) * d;
        }
        drag.x2 = x2; drag.y2 = y2; requestRender();
        break;
      }
      case 'move':
        drag.dx = w.x - drag.start.x; drag.dy = w.y - drag.start.y;
        if (Math.hypot(drag.dx, drag.dy) * cam.z > 3) drag.movedFar = true;
        requestRender();
        break;
      case 'resize':
        drag.temp = resized(drag.orig, drag.bb, w.x, w.y);
        requestRender();
        break;
    }
  }

  function onUp(e) {
    pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; return; }
    if (!drag) return;
    const d = drag; drag = null;
    switch (d.type) {
      case 'draw':
        cancelThrottle('live');
        DB.remove(`sessions/${code}/live/${me.uid}`);
        if (d.pts.length >= 2) addEl({ type: 'stroke', pts: d.pts, color: d.color, w: d.w, hl: d.hl || undefined });
        break;
      case 'erase':
        if (d.removed.length) pushUndo({ t: 'group', items: d.removed.map(el => ({ t: 'del', el })) });
        break;
      case 'shape': {
        const sh = shapeFromDrag(d);
        if (Math.abs(sh.x2 - sh.x1) * cam.z < 4 && Math.abs(sh.y2 - sh.y1) * cam.z < 4) {
          const line = sh.kind === 'line' || sh.kind === 'arrow';
          sh.x1 = r1(d.x1 - 70); sh.y1 = r1(d.y1 - (line ? 0 : 50)); sh.x2 = r1(d.x1 + 70); sh.y2 = r1(d.y1 + (line ? 0 : 50));
        }
        addEl(sh);
        break;
      }
      case 'move': case 'tap': {
        const el = els[d.id];
        if (d.type === 'move' && d.movedFar && el) updateEl(d.orig, moved(d.orig, d.dx, d.dy));
        else if (el) {
          const now = performance.now();
          if (lastTap.id === el.id && now - lastTap.t < 380) { lastTap = { id: null, t: 0 }; dblAction(el); }
          else lastTap = { id: el.id, t: now };
        }
        break;
      }
      case 'resize': if (d.temp) updateEl(d.orig, d.temp); break;
      case 'place':
        if (tool === 'text') {
          const el = hit(d.w.x, d.w.y);
          if (el && el.type === 'text' && canModify(el)) startEdit(el);
          else startEdit({ type: 'text', x: r1(d.w.x), y: r1(d.w.y - opts.size * 0.62), text: '', color: opts.color, size: opts.size, bold: opts.bold || undefined }, true);
        } else if (tool === 'note') {
          setTool('select');
          startEdit({ type: 'note', x: r1(d.w.x - 130), y: r1(d.w.y - 60), w: 260, h: 130, color: opts.note, text: '' }, true);
        } else if (tool === 'file') {
          pendingFilePos = d.w; fileInput.click(); setTool('select');
        }
        break;
    }
    updateCursorStyle();
    requestRender();
  }

  function onHandle(el, w, ptype) {
    const b = bbox(el), pad = 4 / cam.z, r = (ptype === 'touch' ? 18 : 9) / cam.z;
    return Math.abs(w.x - (b.x + b.w + pad)) <= r && Math.abs(w.y - (b.y + b.h + pad)) <= r;
  }
  function hoverCursor(w) {
    if (tool !== 'select' || spaceDown) return;
    const sel = selected && els[selected];
    let c = 'default';
    if (sel && canModify(sel) && resizable(sel) && onHandle(sel, w)) c = 'nwse-resize';
    else { const el = hit(w.x, w.y); if (el) c = canModify(el) ? 'move' : 'pointer'; }
    canvas.style.cursor = c;
  }
  function updateCursorStyle() {
    if (!canvas) return;
    let c = 'default';
    if (drag && drag.type === 'pan') c = 'grabbing';
    else if (spaceDown || tool === 'hand') c = follow ? 'not-allowed' : 'grab';
    else if (tool === 'pen' || tool === 'shape') c = canDraw() ? 'crosshair' : 'not-allowed';
    else if (tool === 'text') c = canDraw() ? 'text' : 'not-allowed';
    else if (tool === 'note' || tool === 'file') c = canDraw() ? 'copy' : 'not-allowed';
    canvas.style.cursor = c;
  }
  function denied() {
    toast('Учитель временно запретил изменять доску', 'warn');
  }

  function startPinch() {
    if (drag && drag.type === 'draw') { DB.remove(`sessions/${code}/live/${me.uid}`); cancelThrottle('live'); }
    drag = null;
    if (follow) { pinch = { noop: true }; return; }
    const [a, b] = Array.from(pointers.values());
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: cam.z, world: toWorld(m.x, m.y) };
    requestRender();
  }
  function updatePinch() {
    if (pinch.noop) return;
    const [a, b] = Array.from(pointers.values());
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    cam.z = clamp(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, 0.1, 5);
    cam.x = pinch.world.x - m.x / cam.z; cam.y = pinch.world.y - m.y / cam.z;
    camChanged();
  }
  function onWheel(e) {
    e.preventDefault();
    if (follow) return;
    updateRect();
    const s = pos(e);
    const mouseWheel = e.deltaMode === 1 || (Math.abs(e.deltaY) >= 50 && e.deltaX === 0 && Number.isInteger(e.deltaY));
    if (e.ctrlKey || e.metaKey) zoomAt(s.x, s.y, Math.exp(-e.deltaY * 0.01));
    else if (mouseWheel && !e.shiftKey) zoomAt(s.x, s.y, Math.exp(-Math.sign(e.deltaY) * 0.15));
    else {
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX, dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      cam.x += dx / cam.z; cam.y += dy / cam.z; camChanged();
    }
  }
  function modalOpen() { return !!document.querySelector('.modal-back, .quiz-overlay:not(.hidden)'); }
  function onKey(e) {
    if (UI.isTyping(e) || modalOpen()) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { if (!spaceDown) { spaceDown = true; updateCursorStyle(); } e.preventDefault(); return; }
    if (mod && (e.code === 'KeyZ')) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
    if (mod && e.code === 'KeyD') { e.preventDefault(); duplicateSel(); return; }
    if (mod) return;
    if ((k === 'delete' || k === 'backspace') && selected) { e.preventDefault(); deleteSel(); return; }
    if (k === 'escape') { if (selected) setSelected(null); else if (hooks.onEscape) hooks.onEscape(); return; }
    if (k === '+' || k === '=') return zoomBy(1.2);
    if (k === '-') return zoomBy(1 / 1.2);
    if (k === '0' && e.shiftKey) return fit();
    const map = { KeyV: 'select', KeyH: 'hand', KeyT: 'text', KeyP: 'pen', KeyB: 'pen', KeyN: 'note', KeyS: 'shape', KeyF: 'file' };
    if (map[e.code]) { setTool(map[e.code]); }
    if (e.code === 'KeyE') { setTool('pen'); setOpts({ eraser: !opts.eraser }); }
  }
  async function onPaste(e) {
    if (UI.isTyping(e) || modalOpen() || !alive) return;
    const files = Array.from((e.clipboardData && e.clipboardData.files) || []).filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); addFiles(files, null); }
  }

  // ---------------- действия ----------------
  function eraseAt(w) {
    const tol = 12 / cam.z;
    for (let i = sorted.length - 1; i >= 0; i--) {
      const el = sorted[i];
      if ((el.type === 'stroke' || el.type === 'shape') && canModify(el) && !drag.removed.some(r => r.id === el.id) && hitEl(el, w.x, w.y, tol)) {
        drag.removed.push(Object.assign({}, el));
        removeEl(el, false);
      }
    }
  }
  function shapeFromDrag(d = drag) {
    return {
      type: 'shape', kind: opts.shape, x1: r1(d.x1), y1: r1(d.y1), x2: r1(d.x2), y2: r1(d.y2),
      color: opts.color, w: opts.width, fill: opts.fill || undefined,
    };
  }
  function dblAction(el) {
    if (el.type === 'file') return UI.openDataURL(el.data, el.name);
    if (el.type === 'image') return UI.openDataURL(el.src, el.name || 'image.jpg');
    if ((el.type === 'text' || el.type === 'note') && canModify(el)) startEdit(el);
  }
  function deleteSel() {
    const el = selected && els[selected];
    if (!el) return;
    if (!canModify(el)) return toast('Можно удалять только свои элементы', 'warn');
    removeEl(el); setSelected(null);
  }
  function nextZ() {
    const maxZ = sorted.reduce((m, x) => Math.max(m, x.z || x.ts || 0), 0);
    return Math.max(DB.now(), maxZ + 1);
  }
  function duplicateSel() {
    const el = selected && els[selected];
    if (!el || !canDraw()) return;
    const n = moved(el, 24, 24);
    delete n.id; n.by = me.uid; n.ts = DB.now(); n.z = nextZ();
    addEl(n); setSelected(n.id);
  }
  function toFront() {
    const el = selected && els[selected];
    if (!el || !canModify(el)) return;
    updateEl(el, Object.assign({}, el, { z: nextZ() }));
  }
  function pickFile(at) {
    if (!canDraw()) return denied();
    commitEdit();
    pendingFilePos = at || null;
    fileInput.click();
  }

  async function addFiles(files, at) {
    if (!files.length) return;
    if (!canDraw()) return denied();
    let p = at || toWorld(W / 2, H / 2);
    const maxMB = (window.KLASSNO_CONFIG && KLASSNO_CONFIG.maxFileMB) || 2;
    for (const f of files) {
      try {
        if (f.type.startsWith('image/')) {
          const im = await UI.readImage(f, 1400, 0.82);
          const s = Math.min(1, 480 / im.w, 360 / im.h);
          addEl({ type: 'image', x: r1(p.x - im.w * s / 2), y: r1(p.y - im.h * s / 2), w: r1(im.w * s), h: r1(im.h * s), src: im.src, name: f.name });
        } else {
          if (f.size > maxMB * 1048576) { toast(`Файл «${f.name}» больше ${maxMB} МБ`, 'error'); continue; }
          const data = await UI.readDataURL(f);
          addEl({ type: 'file', x: r1(p.x - 150), y: r1(p.y - 36), w: 300, h: 72, name: f.name, size: f.size, mime: f.type || '', data });
        }
        p = { x: p.x + 28, y: p.y + 28 };
      } catch (err) { console.error(err); toast('Не удалось добавить файл ' + f.name, 'error'); }
    }
  }

  // ---------------- выделение ----------------
  function setSelected(id) {
    selected = id;
    buildSelBar();
    requestRender();
  }
  function buildSelBar() {
    if (!selBar) return;
    const el = selected && els[selected];
    selBar.replaceChildren();
    if (!el) { selBar.classList.add('hidden'); return; }
    const mod = canModify(el);
    const btn = (ic, title, fn, cls = '') => h('button', { class: 'sel-btn ' + cls, title, 'aria-label': title, html: svg(ic, 18), onclick: fn });
    if (el.type === 'file' || el.type === 'image') selBar.append(btn('arrowUpRight', 'Открыть', () => dblAction(el)));
    if (mod && (el.type === 'text' || el.type === 'note')) selBar.append(btn('edit', 'Изменить текст', () => startEdit(el)));
    if (mod) selBar.append(btn('layers', 'На передний план', toFront));
    if (canDraw()) selBar.append(btn('dup', 'Дублировать (Ctrl+D)', duplicateSel));
    if (mod) selBar.append(btn('trash', 'Удалить (Delete)', deleteSel, 'danger'));
    const who = people[el.by];
    if (who && el.by !== me.uid) selBar.append(h('span', { class: 'sel-author' }, who.name + (who.surname ? ' ' + who.surname[0] + '.' : '')));
    selBar.classList.toggle('hidden', !selBar.children.length);
  }
  function positionSelBar() {
    const el = selected && els[selected];
    if (!el || editing || (drag && drag.type !== 'tap')) { selBar.classList.add('hidden'); return; }
    if (!selBar.children.length) return;
    selBar.classList.remove('hidden');
    const b = bbox(el), tl = toScreen(b.x, b.y), br = toScreen(b.x + b.w, b.y + b.h);
    const bw = selBar.offsetWidth, bh = selBar.offsetHeight;
    let x = (tl.x + br.x) / 2 - bw / 2, y = tl.y - bh - 12;
    if (y < 8) y = br.y + 12;
    x = clamp(x, 8, W - bw - 8); y = clamp(y, 8, H - bh - 8);
    selBar.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // ---------------- редактирование текста ----------------
  function startEdit(el, isNew) {
    commitEdit();
    setSelected(null);
    const ta = h('textarea', { class: 'el-editor ' + el.type, spellcheck: true, wrap: el.type === 'text' ? 'off' : 'soft', placeholder: el.type === 'note' ? 'Текст заметки…\n# крупно  ## жирно  > мелко' : 'Текст' });
    ta.value = el.text || '';
    editing = { id: isNew ? null : el.id, el: Object.assign({}, el), isNew: !!isNew, ta };
    editorEl = ta;
    wrap.append(ta);
    ta.addEventListener('input', () => {
      if (editing && editing.ta === ta && editing.el.type === 'note') { editing.el = Object.assign({}, editing.el, { text: ta.value }); requestRender(); }
      autoSize();
    });
    ta.addEventListener('keydown', e => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); commitEdit(); }
      e.stopPropagation();
    });
    ta.addEventListener('blur', () => { setTimeout(() => { if (editing && editing.ta === ta) commitEdit(); }, 0); });
    positionEditor();
    autoSize();
    requestRender();
    ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) { }
  }
  function autoSize() {
    const ta = editorEl; if (!ta || !editing) return;
    if (editing.el.type === 'text') { ta.style.width = '0px'; ta.style.width = (ta.scrollWidth + 6) + 'px'; }
    ta.style.height = '0px'; ta.style.height = ta.scrollHeight + 'px';
  }
  function positionEditor() {
    if (!editing || !editorEl) return;
    const el = editing.el, s = toScreen(el.x, el.y), z = cam.z, ta = editorEl;
    ta.style.left = s.x + 'px'; ta.style.top = s.y + 'px';
    if (el.type === 'text') {
      ta.style.font = `${el.bold ? 700 : 400} ${(el.size || 24) * z}px/1.25 ${FONT}`;
      ta.style.color = el.color || '#1F1D2B';
    } else {
      ta.style.width = el.w * z + 'px';
      ta.style.minHeight = (el.h || 130) * z + 'px';
      ta.style.padding = NOTE_PAD * z + 'px';
      ta.style.font = `400 ${NOTE_BASE * z}px/1.45 ${FONT}`;
    }
    autoSize();
  }
  function commitEdit() {
    if (!editing) return;
    const ed = editing; editing = null;
    const text = ed.ta.value.replace(/\s+$/, '');
    ed.ta.remove(); editorEl = null;
    if (ed.isNew) { if (text.trim()) { const n = addEl(Object.assign({}, ed.el, { text })); setSelected(n.id); } }
    else {
      const cur = els[ed.id];
      if (cur) {
        if (!text.trim()) removeEl(cur);
        else {
          const n = Object.assign({}, cur, { text });
          if (ed.el.type === 'text') { n.color = ed.el.color; n.size = ed.el.size; n.bold = ed.el.bold; }
          if (ed.el.type === 'note') n.color = ed.el.color;
          if (n.text !== cur.text || n.color !== cur.color || n.size !== cur.size || !!n.bold !== !!cur.bold) updateEl(cur, n);
          setSelected(cur.id);
        }
      }
    }
    requestRender();
  }

  // ---------------- настройки ----------------
  function setTool(t) {
    if (!canDraw() && !['select', 'hand'].includes(t)) { denied(); return; }
    if (t === tool) { if (hooks.onToolChange) hooks.onToolChange(tool); return; }
    commitEdit();
    tool = t;
    if (t !== 'select') setSelected(null);
    updateCursorStyle();
    if (hooks.onToolChange) hooks.onToolChange(tool);
  }
  function setOpts(o) {
    Object.assign(opts, o);
    if ('eraser' in o && o.eraser) opts.hl = false;
    if ('hl' in o && o.hl) opts.eraser = false;
    // меняем оформление текста, который сейчас редактируется
    if (editing && editing.el.type === 'text' && ('color' in o || 'size' in o || 'bold' in o)) {
      if ('color' in o) editing.el.color = o.color;
      if ('size' in o) editing.el.size = o.size;
      if ('bold' in o) editing.el.bold = o.bold || undefined;
      positionEditor();
      if (hooks.onOpts) hooks.onOpts(opts);
      setTimeout(() => editorEl && editorEl.focus(), 0);
      return;
    }
    if (editing && editing.el.type === 'note' && 'note' in o) { editing.el = Object.assign({}, editing.el, { color: o.note }); requestRender(); if (hooks.onOpts) hooks.onOpts(opts); setTimeout(() => editorEl && editorEl.focus(), 0); return; }
    const sel = selected && els[selected];
    if (sel && canModify(sel) && ('color' in o || 'bold' in o || 'size' in o || 'note' in o || 'fill' in o)) {
      const n = Object.assign({}, sel);
      let ch = false;
      if ('color' in o && 'color' in sel && sel.type !== 'note') { n.color = o.color; ch = true; }
      if ('note' in o && sel.type === 'note') { n.color = o.note; ch = true; }
      if (sel.type === 'text' && 'bold' in o) { n.bold = o.bold || undefined; ch = true; }
      if (sel.type === 'text' && 'size' in o) { n.size = o.size; ch = true; }
      if (sel.type === 'shape' && 'fill' in o) { n.fill = o.fill || undefined; ch = true; }
      if (ch) updateEl(sel, n);
    }
    if (hooks.onOpts) hooks.onOpts(opts);
  }
  function setBackground(b) {
    bg = b || 'dots';
    if (wrap) { wrap.classList.remove('bg-dots', 'bg-grid', 'bg-lines', 'bg-plain'); wrap.classList.add('bg-' + bg); updateBg(); }
  }
  function setLocked(v) {
    locked = !!v;
    if (locked) {
      if (drag && drag.type === 'draw') { cancelThrottle('live'); DB.remove(`sessions/${code}/live/${me.uid}`); }
      if (drag && drag.type !== 'pan') drag = null;
      commitEdit();
      if (!['select', 'hand'].includes(tool)) {
        tool = 'select';
        if (hooks.onToolChange) hooks.onToolChange(tool);
      }
    }
    buildSelBar(); updateCursorStyle(); requestRender();
  }
  function setPeople(p) { people = p || {}; requestRender(); }

  // ---------------- экспорт ----------------
  async function exportPNG(name) {
    const b = contentBox();
    if (!b) return toast('Доска пуста', 'warn');
    const pad = 40;
    const scale = clamp(Math.min(2, 8000 / (b.w + pad * 2), 8000 / (b.h + pad * 2)), 0.2, 2);
    const c = document.createElement('canvas');
    c.width = Math.ceil((b.w + pad * 2) * scale); c.height = Math.ceil((b.h + pad * 2) * scale);
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    for (const el of sorted) if (el.type === 'image') { const im = imgFor(el); if (!im.complete) await new Promise(r => { im.addEventListener('load', r); im.addEventListener('error', r); }); }
    x.setTransform(scale, 0, 0, scale, (pad - b.x) * scale, (pad - b.y) * scale);
    for (const el of sorted) drawEl(x, el);
    const file = String(name || 'doska').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100);
    c.toBlob(blob => blob && UI.download(blob, file + '.png'), 'image/png');
  }

  return {
    init, destroy, setBoard, setTool, setOpts, getOpts: () => Object.assign({}, opts), getTool: () => tool,
    undo, redo, zoomBy, zoomReset, fit, clear, exportPNG, setBackground, setFollow, setLocked, setPeople,
    getView, addFiles, pickFile, getZoom: () => cam.z, count: () => sorted.length,
  };
})();
