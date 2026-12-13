/*
 * db.js — слой данных реального времени.
 *
 * Единый API поверх трёх «драйверов»:
 *   • server   — сервер «Классно» (server.js): WebSocket, работает в сети класса и по публичной ссылке;
 *   • firebase — Firebase Realtime Database (для сайта на GitHub Pages);
 *   • local    — демо-режим: localStorage + BroadcastChannel (вкладки одного браузера).
 *
 * Выбор: KLASSNO_CONFIG.serverUrl → firebase из config.js → сайт открыт с server.js → демо.
 *
 * API: init(), get(path), set(path, v), update(path, obj), remove(path),
 *      on(path, cb) → unsubscribe, now(), key(), onDisconnect(path, v|null),
 *      onConnection(cb), mode, info
 */
window.DB = (function () {
  'use strict';
  const CONF = window.KLASSNO_CONFIG || {};
  const CFG = CONF.firebase || {};
  const FB_VER = '10.12.2';
  const SERVER_LS = 'klassno-server-url';
  let impl = null;
  const api = { mode: 'local', info: null, serverUrl: null, customServerError: null };

  const segs = p => String(p).split('/').filter(Boolean);
  function clean(v) {
    if (v === undefined) return null;
    const c = JSON.parse(JSON.stringify(v));
    return (c && typeof c === 'object' && !Array.isArray(c) && !Object.keys(c).length) ? null : c;
  }
  const cloneVal = v => v == null ? null : (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
  let lastKeyTime = 0, keyCounter = 0;
  function key() {
    const t = Date.now();
    keyCounter = t === lastKeyTime ? keyCounter + 1 : 0; lastKeyTime = t;
    return t.toString(36) + keyCounter.toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('Не загружен ' + src));
      document.head.appendChild(s);
    });
  }
  function wsUrlFrom(base) {
    const u = new URL('ws', base);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    return u.href;
  }

  function normalizeServerUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    try {
      const u = new URL(/^https?:\/\//i.test(s) ? s : 'http://' + s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      const p = u.pathname.replace(/\/index\.html$/i, '/');
      return u.origin + (p.endsWith('/') ? p : p + '/');
    } catch (e) { return null; }
  }
  function getCustomServerUrl() {
    try { return normalizeServerUrl(localStorage.getItem(SERVER_LS)); } catch (e) { return null; }
  }
  function setCustomServerUrl(url) {
    const norm = url ? normalizeServerUrl(url) : null;
    try {
      if (norm) localStorage.setItem(SERVER_LS, norm);
      else localStorage.removeItem(SERVER_LS);
    } catch (e) { }
    return norm;
  }
  async function probeServer(base, timeoutMs = 3500) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl && ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(new URL('klassno-server.json', base), { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
      if (!r.ok) return null;
      const info = await r.json();
      return (info && info.klassno) ? info : null;
    } catch (e) { return null; }
    finally { clearTimeout(timer); }
  }
  async function refreshInfo() {
    if (api.mode !== 'server') return null;
    const base = api.serverUrl || new URL('.', location.href).href;
    const info = await probeServer(base, 4000);
    if (info) api.info = info;
    return info;
  }

  async function init() {
    api.customServerError = null;
    let queryBase = null;
    try {
      const q = new URLSearchParams(location.search).get('server');
      if (q) queryBase = setCustomServerUrl(q);
    } catch (e) { }

    if (queryBase) {
      const info = await probeServer(queryBase, 4000);
      if (info) {
        api.info = info;
        api.serverUrl = queryBase;
        impl = serverImpl(wsUrlFrom(queryBase));
        api.mode = 'server';
        return api.mode;
      }
      api.customServerError = `Сервер по ссылке ${queryBase} недоступен`;
    }

    if (CONF.serverUrl) {
      const base = CONF.serverUrl.replace(/\/?$/, '/');
      const httpBase = base.replace(/^ws/, 'http');
      api.serverUrl = httpBase;
      impl = serverImpl(wsUrlFrom(httpBase));
      api.mode = 'server';
      api.info = await probeServer(httpBase, 3000);
      return api.mode;
    }

    if (/^https?:$/.test(location.protocol)) {
      const info = await probeServer(location.href, 3000);
      if (info) {
        api.info = info;
        api.serverUrl = new URL('.', location.href).href;
        impl = serverImpl(wsUrlFrom(location.href));
        api.mode = 'server';
        return api.mode;
      }
    }

    const saved = getCustomServerUrl();
    if (saved && saved !== queryBase) {
      const info = await probeServer(saved, 3500);
      if (info) {
        api.info = info;
        api.serverUrl = saved;
        impl = serverImpl(wsUrlFrom(saved));
        api.mode = 'server';
        return api.mode;
      }
      api.customServerError = `Сохранённый сервер ${saved} сейчас недоступен`;
    }

    if (CFG.apiKey && CFG.databaseURL) {
      try {
        await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app-compat.js`);
        await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-database-compat.js`);
        impl = firebaseImpl();
        api.mode = 'firebase';
        return api.mode;
      } catch (e) {
        console.error('Firebase недоступен, пробую другие режимы', e);
      }
    }

    impl = localImpl();
    api.mode = 'local';
    return api.mode;
  }

  // ---------------- Локальное зеркало дерева данных (общее для demo и server) ----------------
  function createMirror() {
    let tree = {};
    const listeners = new Set();
    function getIn(root, s) {
      let n = root;
      for (const k of s) { if (n == null || typeof n !== 'object') return null; n = n[k]; }
      return n === undefined ? null : n;
    }
    function setIn(root, s, v) {
      if (!s.length) return (v && typeof v === 'object') ? v : {};
      let n = root;
      for (let i = 0; i < s.length - 1; i++) {
        const k = s[i];
        if (n[k] == null || typeof n[k] !== 'object') { if (v == null) return root; n[k] = {}; }
        n = n[k];
      }
      const last = s[s.length - 1];
      if (v == null) {
        delete n[last];
        for (let i = s.length - 1; i > 0; i--) {
          const node = getIn(root, s.slice(0, i));
          if (node && typeof node === 'object' && !Object.keys(node).length) { const parent = getIn(root, s.slice(0, i - 1)); if (parent) delete parent[s[i - 1]]; }
          else break;
        }
      } else n[last] = v;
      return root;
    }
    function applyTo(root, msg) {
      const s = segs(msg.path), changed = [];
      if (msg.op === 'set') { root = setIn(root, s, msg.value); changed.push(s); }
      else if (msg.op === 'update') {
        for (const [k, v] of Object.entries(msg.value || {})) { const p = s.concat(segs(k)); root = setIn(root, p, v); changed.push(p); }
      } else if (msg.op === 'remove') { root = setIn(root, s, null); changed.push(s); }
      return { root, changed };
    }
    function overlaps(a, b) {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
      return true;
    }
    function fire(L) {
      if (!listeners.has(L) || L.ready === false) return;
      try { L.cb(cloneVal(getIn(tree, L.s))); } catch (e) { console.error(e); }
    }
    function notify(changed) {
      for (const L of Array.from(listeners)) if (changed.some(c => overlaps(c, L.s))) fire(L);
    }
    return {
      get tree() { return tree; }, set tree(t) { tree = t; },
      listeners, getIn, applyTo, fire,
      getAt: s => getIn(tree, s),
      apply(msg) { const r = applyTo(tree, msg); tree = r.root; notify(r.changed); },
    };
  }

  // ---------------- Сервер «Классно» (WebSocket) ----------------
  function serverImpl(url) {
    const M = createMirror();
    let ws = null, connected = false, offset = 0, backoff = 500, pingTimer = 0, nextId = 1;
    const pending = new Map();   // rid → { m, res, rej }
    const ondc = [];
    const connCbs = [];

    function raw(m) { if (connected && ws && ws.readyState === 1) { try { ws.send(JSON.stringify(m)); } catch (e) { } } }
    function setConn(v) { if (connected === v) return; connected = v; connCbs.forEach(f => { try { f(v); } catch (e) { } }); }
    function connect() {
      try { ws = new WebSocket(url); } catch (e) { return retry(); }
      ws.onopen = () => {
        backoff = 500;
        setConn(true);
        raw({ t: 'ping', c: Date.now() });
        ondc.forEach(op => raw({ t: 'ondc', op }));
        M.listeners.forEach(L => { L.ready = false; raw({ t: 'sub', id: L.id, path: L.path }); });
        pending.forEach(p => raw(p.m));
        clearInterval(pingTimer);
        pingTimer = setInterval(() => raw({ t: 'ping', c: Date.now() }), 25000);
      };
      ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } handle(m); };
      ws.onclose = () => { clearInterval(pingTimer); setConn(false); retry(); };
      ws.onerror = () => { };
    }
    function retry() { setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 5000); }
    function handle(m) {
      switch (m.t) {
        case 'snap': {
          const L = Array.from(M.listeners).find(x => x.id === m.id);
          if (!L) return;
          L.ready = true;
          M.apply({ op: 'set', path: m.path, value: m.value }); // уведомит и этого подписчика
          break;
        }
        case 'op': M.apply(m); break;
        case 'ack': case 'res': {
          const p = pending.get(m.rid);
          if (!p) return;
          pending.delete(m.rid); clearTimeout(p.timer);
          if (m.t === 'ack' && m.ok === false) p.rej(new Error('сервер отклонил запись')); else p.res(m.value);
          break;
        }
        case 'pong': offset = m.s + (Date.now() - m.c) / 2 - Date.now(); break;
        case 'hello': if (!offset) offset = m.now - Date.now(); break;
      }
    }
    function request(m, timeoutMs) {
      return new Promise((res, rej) => {
        const rid = nextId++;
        m.rid = rid;
        const p = { m, res, rej, timer: 0 };
        if (timeoutMs) p.timer = setTimeout(() => { pending.delete(rid); rej(new Error('нет связи с сервером')); }, timeoutMs);
        pending.set(rid, p);
        raw(m);
      });
    }
    function write(op, path, value) {
      M.apply({ op, path, value });               // сразу показываем у себя
      return request({ t: op, path, value });       // сервер подтвердит и разошлёт остальным
    }
    connect();
    return {
      get: p => request({ t: 'get', path: p }, 12000),
      set: (p, v) => write('set', p, clean(v)),
      update: (p, v) => write('update', p, JSON.parse(JSON.stringify(v))),
      remove: p => write('remove', p, null),
      on(p, cb) {
        const L = { id: nextId++, path: p, s: segs(p), cb, ready: false };
        M.listeners.add(L);
        raw({ t: 'sub', id: L.id, path: p });
        return () => { M.listeners.delete(L); raw({ t: 'unsub', id: L.id }); };
      },
      now: () => Date.now() + offset,
      onDisconnect(p, v) {
        const op = v == null ? { op: 'remove', path: p } : { op: 'update', path: p, value: clean(v) };
        ondc.push(op); if (ondc.length > 50) ondc.shift();
        raw({ t: 'ondc', op });
        return Promise.resolve();
      },
      onConnection(cb) { connCbs.push(cb); cb(connected); },
    };
  }

  // ---------------- Firebase ----------------
  function firebaseImpl() {
    firebase.initializeApp(CFG);
    const db = firebase.database();
    let offset = 0, connected = true;
    const connCbs = [];
    db.ref('.info/serverTimeOffset').on('value', s => { offset = s.val() || 0; });
    db.ref('.info/connected').on('value', s => { connected = !!s.val(); connCbs.forEach(f => f(connected)); });
    return {
      get: p => db.ref(p).get().then(s => s.val()),
      set: (p, v) => db.ref(p).set(clean(v)),
      update: (p, v) => db.ref(p).update(JSON.parse(JSON.stringify(v))),
      remove: p => db.ref(p).remove(),
      on(p, cb) {
        const r = db.ref(p);
        const fn = s => { try { cb(s.val()); } catch (e) { console.error(e); } };
        r.on('value', fn, err => console.error('DB.on', p, err));
        return () => r.off('value', fn);
      },
      now: () => Date.now() + offset,
      onDisconnect(p, v) {
        const od = db.ref(p).onDisconnect();
        return v == null ? od.remove() : od.update(clean(v));
      },
      onConnection(cb) { connCbs.push(cb); cb(connected); },
    };
  }

  // ---------------- Демо-режим (вкладки одного браузера) ----------------
  function localImpl() {
    const LS = 'klassno-db-v1';
    const M = createMirror();
    try { M.tree = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { M.tree = {}; }
    const disconnects = [];
    let bc = null, quotaWarned = false;
    // курсоры и «живые» штрихи не сохраняем — они нужны только в моменте
    const EPHEMERAL = /^sessions\/[^/]+\/(cursors|live)(\/|$)/;

    try { bc = new BroadcastChannel('klassno-db'); bc.onmessage = e => M.apply(e.data); } catch (e) { bc = null; }
    window.addEventListener('storage', e => {
      if (!bc && e.key === 'klassno-msg' && e.newValue) { try { M.apply(JSON.parse(e.newValue)); } catch (_) { } }
    });
    window.addEventListener('pagehide', () => { disconnects.forEach(d => send(d)); });

    // сохраняет одну операцию в localStorage (чтение → изменение → запись), чтобы вкладки не затирали друг друга
    function persist(msg) {
      if (EPHEMERAL.test(segs(msg.path).join('/'))) return;
      try {
        let stored = {};
        try { stored = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (_) { }
        stored = M.applyTo(stored, JSON.parse(JSON.stringify(msg))).root;
        localStorage.setItem(LS, JSON.stringify(stored));
      } catch (e) {
        if (!quotaWarned && window.UI) { quotaWarned = true; UI.toast('Хранилище браузера переполнено — удалите старые занятия или запустите сервер', 'error', 6000); }
      }
    }
    function send(msg) {
      persist(msg);
      M.apply(msg);
      if (bc) bc.postMessage(msg);
      else { try { localStorage.setItem('klassno-msg', JSON.stringify(Object.assign({ n: Math.random() }, msg))); } catch (_) { } }
      return Promise.resolve();
    }
    return {
      get: p => Promise.resolve(cloneVal(M.getAt(segs(p)))),
      set: (p, v) => send({ op: 'set', path: p, value: clean(v) }),
      update: (p, v) => send({ op: 'update', path: p, value: JSON.parse(JSON.stringify(v)) }),
      remove: p => send({ op: 'remove', path: p }),
      on(p, cb) {
        const L = { s: segs(p), cb, ready: true };
        M.listeners.add(L);
        Promise.resolve().then(() => M.fire(L));
        return () => M.listeners.delete(L);
      },
      now: () => Date.now(),
      onDisconnect(p, v) { disconnects.push(v == null ? { op: 'remove', path: p } : { op: 'update', path: p, value: clean(v) }); return Promise.resolve(); },
      onConnection(cb) { cb(true); },
    };
  }

  Object.assign(api, {
    init, key, normalizeServerUrl, getCustomServerUrl, setCustomServerUrl, probeServer, refreshInfo,
    get: p => impl.get(p),
    set: (p, v) => impl.set(p, v),
    update: (p, v) => impl.update(p, v),
    remove: p => impl.remove(p),
    on: (p, cb) => impl.on(p, cb),
    now: () => (impl ? impl.now() : Date.now()),
    onDisconnect: (p, v) => impl.onDisconnect(p, v),
    onConnection: cb => impl.onConnection(cb),
  });
  return api;
})();
