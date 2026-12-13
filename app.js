/*
 * app.js — приложение «Классно»: маршрутизация, вход учителя/ученика, «Мои занятия»,
 * экран доски, панель учителя (тесты, статистика, участники, управление доской).
 *
 * Маршруты:  #/            — вход
 *            #/join/123456 — вход ученика с готовым номером сессии (ссылка из QR-кода)
 *            #/lessons     — мои занятия
 *            #/s/123456    — занятие (доска)
 */
(function () {
  'use strict';
  const { $, h, svg, icon, toast, modal, confirmDialog, menu, popover, avatar, plural } = UI;

  const COLORS = ['#5B4FD6', '#E8590C', '#0CA678', '#1C7ED6', '#D6336C', '#F08C00', '#7048E8', '#2B8A3E', '#C2255C', '#1098AD', '#E03131', '#5C7CFA'];
  const PALETTE = ['#1F1D2B', '#5B4FD6', '#2563EB', '#0EA5E9', '#16A34A', '#DC2626', '#EA580C', '#EAB308', '#DB2777', '#FFFFFF'];
  const WIDTHS = [2, 4, 8, 14];
  const NOTE_COLORS = ['#FFF6D9', '#FDE2E4', '#DCFCE7', '#DBEAFE', '#EDE9FE', '#FFFFFF'];
  const SIZES = [[16, 'S'], [24, 'M'], [36, 'L'], [56, 'XL']];
  const SHAPES = [['rect', 'Прямоугольник'], ['ellipse', 'Эллипс'], ['triangle', 'Треугольник'], ['rtriangle', 'Прямоугольный треугольник'], ['line', 'Линия'], ['arrow', 'Стрелка']];
  const TOOLS = [['select', 'Выбрать', 'select', 'V'], ['hand', 'Двигать', 'hand', 'H'], ['text', 'Текст', 'text', 'T'], ['pen', 'Рисовать', 'pen', 'P'], ['note', 'Заметка', 'note', 'N'], ['shape', 'Фигуры', 'shapes', 'S'], ['file', 'Файл', 'file', 'F']];
  const BGS = [['dots', 'Точки'], ['grid', 'Сетка'], ['lines', 'Линейка'], ['plain', 'Чистый']];
  const ONLINE_MS = 45000;

  let root;
  let S = null;        // текущее занятие
  let R = {};          // ссылки на элементы экрана доски
  let subs = [], timers = [];
  let pending = 0, connected = true, saveError = false;

  const fmtCode = c => String(c).replace(/^(\d{3})(\d{3})$/, '$1 $2');
  const colorFor = uid => COLORS[parseInt(UI.hash(uid || 'x'), 36) % COLORS.length];
  const fullName = p => [p.name, p.surname].filter(Boolean).join(' ');
  const isLocalHost = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  // Адрес сайта, который можно дать ученикам: публичная ссылка сервера → адрес в сети класса → адрес подключённого сервера → текущий адрес
  function siteBase() {
    const here = location.href.split('#')[0].split('?')[0];
    const info = DB.info || {};
    if (DB.mode === 'server') {
      if (info.publicUrl) return info.publicUrl;
      if (isLocalHost() && info.lan && info.lan.length) return info.lan[0] + location.pathname.replace(/^\//, '');
      if (DB.serverUrl) return DB.serverUrl;
    }
    return here;
  }
  const joinLink = code => siteBase() + '#/join/' + code;
  async function refreshServerInfo() {
    if (DB.mode !== 'server') return null;
    return await DB.refreshInfo();
  }
  const isOnline = p => p && p.online !== false && !p.kicked && DB.now() - (p.lastSeen || 0) < ONLINE_MS;

  // ---------------- профиль (на вкладку) ----------------
  const Profile = (function () {
    const SK = 'klassno-me', LK = 'klassno-last';
    let p = null;
    function load() {
      try { p = JSON.parse(sessionStorage.getItem(SK)); } catch (e) { p = null; }
      if (!p || !p.uid) {
        let last = {};
        try { last = JSON.parse(localStorage.getItem(LK)) || {}; } catch (e) { }
        p = Object.assign({}, last, { uid: 'u' + DB.key() });
        save();
      }
      return p;
    }
    function save() {
      try { sessionStorage.setItem(SK, JSON.stringify(p)); } catch (e) { }
      const rest = Object.assign({}, p); delete rest.uid;
      try { localStorage.setItem(LK, JSON.stringify(rest)); } catch (e) { }
    }
    return { get: () => p || load(), set(o) { Object.assign(p || load(), o); save(); return p; } };
  })();

  function joinedList() { try { return JSON.parse(localStorage.getItem('klassno-joined')) || []; } catch (e) { return []; } }
  function rememberJoined(meta) {
    const list = joinedList().filter(x => x.code !== meta.code);
    list.unshift({ code: meta.code, title: meta.title, subject: meta.subject, teacherName: meta.teacherName, at: Date.now() });
    try { localStorage.setItem('klassno-joined', JSON.stringify(list.slice(0, 30))); } catch (e) { }
  }

  // ---------------- общие части ----------------
  function go(hash) {
    if (location.hash === hash || (hash === '#/' && !location.hash)) route();
    else location.hash = hash;
  }
  function brand() {
    return h('a', { class: 'brand', href: '#/', onclick: e => { if (location.hash === '#/' || !location.hash) { e.preventDefault(); route(); } } }, h('span', { class: 'brand-logo', html: svg('board', 20, 2) }), h('span', null, 'классно'));
  }
  function topbar(crumbs) {
    const P = Profile.get();
    const hasUser = !!(P.name || P.teacherId);
    const srvOnline = DB.mode === 'server' || DB.mode === 'firebase';
    const srvLabel = DB.mode === 'server' ? 'Сервер ПК' : DB.mode === 'firebase' ? 'Firebase' : 'Сервер';
    return h('header', { class: 'topbar' },
      brand(),
      crumbs ? h('nav', { class: 'crumbs', 'aria-label': 'Навигация' }, crumbs) : null,
      h('div', { class: 'spacer' }),
      h('button', {
        class: 'btn sm server-btn' + (srvOnline ? ' on' : ''), type: 'button',
        title: 'Сервер на ПК и ссылка на сайт', 'aria-label': 'Сервер на ПК и ссылка на сайт',
        onclick: () => showServerModal(),
      }, h('i', { class: 'dot ' + (srvOnline ? 'on' : 'warn') }), icon('server', 16), h('span', { class: 'server-btn-label' }, srvLabel)),
      h('button', { class: 'icon-btn', title: 'Помощь', 'aria-label': 'Помощь', html: svg('help', 22), onclick: showHelp }),
      hasUser ? accountButton() : null);
  }
  function accountButton() {
    const P = Profile.get();
    const btn = h('button', { class: 'avatar-btn', 'aria-label': 'Аккаунт', title: 'Аккаунт' }, avatar(meProfile(P), 34));
    btn.addEventListener('click', () => accountMenu(btn));
    R.accountBtn = btn;
    return btn;
  }
  function meProfile(P) { return { name: P.name || (P.teacherId ? 'Учитель' : ''), surname: P.surname, avatar: P.avatar, color: P.color || colorFor(P.uid) }; }

  function accountMenu(anchor) {
    const P = Profile.get();
    const file = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    let pop;
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      try { await setAvatar(await UI.readAvatar(f)); pop && pop.close(); toast('Аватар обновлён', 'success'); } catch (e) { toast('Не удалось загрузить фото', 'error'); }
    });
    const content = h('div', { class: 'account' },
      h('div', { class: 'account-head' }, avatar(meProfile(P), 52),
        h('div', null, h('b', null, fullName(P) || 'Гость'), h('div', { class: 'muted small' }, S ? (S.role === 'teacher' ? 'Учитель' : 'Ученик' + (P.cls ? ' · ' + P.cls : '')) : (P.teacherId ? 'Учитель' : 'Ученик')))),
      h('div', { class: 'account-section' },
        h('div', { class: 'muted small' }, 'Аватар — по желанию'),
        h('div', { class: 'swatches' }, COLORS.slice(0, 8).map(c => h('button', {
          class: 'swatch round' + ((P.color || colorFor(P.uid)) === c && !P.avatar ? ' on' : ''), type: 'button', style: { background: c }, 'aria-label': 'Цвет',
          onclick: () => { setAvatar(null, c); pop && pop.close(); }
        }))),
        h('div', { class: 'row gap' },
          h('button', { class: 'btn sm', type: 'button', onclick: () => file.click() }, icon('camera', 16), 'Загрузить фото'),
          P.avatar ? h('button', { class: 'btn sm', type: 'button', onclick: () => { setAvatar(null); pop && pop.close(); } }, 'Убрать фото') : null)),
      h('div', { class: 'menu' },
        h('a', { class: 'menu-item', href: '#/lessons', onclick: () => pop && pop.close() }, icon('home', 18), h('span', null, 'Мои занятия')),
        h('button', { class: 'menu-item danger', type: 'button', onclick: () => { pop && pop.close(); logout(); } }, icon('logout', 18), h('span', null, 'Выйти'))),
      file);
    pop = popover(anchor, content, { className: 'account-pop' });
  }
  async function setAvatar(img, color) {
    const o = { avatar: img || null };
    if (color) o.color = color;
    const P = Profile.set(o);
    if (S) {
      S.me.avatar = P.avatar; if (color) S.me.color = color;
      await DB.update(`sessions/${S.code}/participants/${P.uid}`, { avatar: P.avatar, color: P.color || colorFor(P.uid) });
    }
    if (R.accountBtn) R.accountBtn.replaceChildren(avatar(meProfile(P), 34));
  }
  function logout() {
    Profile.set({ teacherId: null, name: '', surname: '', cls: '', avatar: null, role: null });
    go('#/');
    toast('Вы вышли');
  }

  function field(label, input, hint) {
    return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
  }
  function modeNote() {
    if (DB.mode === 'server') {
      const base = siteBase().replace(/\/$/, '');
      const showLink = (isLocalHost() && base !== location.href.split('#')[0].replace(/\/$/, '')) || !!(DB.info && DB.info.publicUrl);
      return h('div', { class: 'mode-note ok' }, h('i', { class: 'dot' }),
        h('div', { class: 'mode-note-body' },
          h('span', null, 'Сервер класса подключён — можно работать на разных устройствах.',
            showLink ? [' Ссылка для учеников: ', h('b', { class: 'mode-link' }, base)] : null),
          h('div', { class: 'mode-note-actions' },
            h('button', { class: 'btn sm', type: 'button', onclick: () => showServerModal('links') }, icon('qr', 15), 'Ссылки и QR'),
            showLink ? h('button', { class: 'btn sm', type: 'button', onclick: () => UI.copyText(base + '/') }, icon('copy', 15), 'Копировать') : null)));
    }
    if (DB.mode === 'firebase') {
      return h('div', { class: 'mode-note ok' }, h('i', { class: 'dot' }),
        h('div', { class: 'mode-note-body' },
          h('span', null, 'Подключено к Firebase — можно работать на разных устройствах.'),
          h('div', { class: 'mode-note-actions' },
            h('button', { class: 'btn sm', type: 'button', onclick: () => showServerModal('links') }, icon('server', 15), 'Сервер и ссылки'))));
    }
    return h('div', { class: 'mode-note' }, h('i', { class: 'dot' }),
      h('div', { class: 'mode-note-body' },
        h('span', null, 'Демо-режим: данные хранятся только в этом браузере. Чтобы подключить учеников по Wi-Fi или через интернет, запустите сервер на своём ПК.'),
        h('div', { class: 'mode-note-actions' },
          h('button', { class: 'btn sm primary', type: 'button', onclick: () => showServerModal('links') }, icon('server', 15), 'Сделать ПК сервером'),
          h('button', { class: 'btn sm', type: 'button', onclick: () => showServerModal('guide') }, 'Инструкция'))));
  }

  function showServerModal(initialTab = 'links') {
    let tab = initialTab === 'guide' ? 'guide' : 'links';
    let qrUrl = null;
    let pollTimer = 0;
    let closed = false;
    const body = h('div', { class: 'server-modal-body' });

    function apiBase() {
      return DB.serverUrl || new URL('.', location.href).href;
    }
    async function tunnelPost(action, payload) {
      const r = await fetch(new URL('api/tunnel/' + action, apiBase()), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload ? JSON.stringify(payload) : '{}',
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + r.status));
      return data;
    }
    function stopPolling() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
    }
    function ensurePolling() {
      const info = DB.info;
      const starting = DB.mode === 'server' && info && info.tunnel && info.tunnel.state === 'starting';
      if (starting && !pollTimer && !closed) {
        pollTimer = setInterval(async () => {
          if (closed) { stopPolling(); return; }
          const next = await refreshServerInfo();
          if (closed) return;
          if (!next || !next.tunnel || next.tunnel.state !== 'starting') stopPolling();
          if (tab === 'links') render();
        }, 1200);
      } else if (!starting) {
        stopPolling();
      }
    }
    function linkRow(label, url, badge) {
      return h('div', { class: 'server-link-item' },
        h('div', { class: 'server-link-meta' },
          h('span', { class: 'server-link-label' }, label),
          badge ? h('span', { class: 'chip sm' }, badge) : null),
        h('div', { class: 'link-row' },
          h('input', { value: url, readOnly: true, onfocus: e => e.target.select(), 'aria-label': label }),
          h('button', { class: 'btn sm', type: 'button', onclick: () => UI.copyText(url) }, icon('copy', 15), 'Копировать'),
          h('button', { class: 'btn sm', type: 'button', title: 'Показать QR-код', onclick: () => { qrUrl = qrUrl === url ? null : url; render(); } }, icon('qr', 15), 'QR')));
    }

    function renderLinksTab() {
      const info = DB.info || {};
      const statusBadge = DB.mode === 'server'
        ? h('span', { class: 'chip live' }, h('i', { class: 'dot' }), 'Сервер ПК активен')
        : DB.mode === 'firebase'
          ? h('span', { class: 'chip live' }, h('i', { class: 'dot' }), 'Firebase подключён')
          : h('span', { class: 'chip muted' }, 'Демо-режим (без сервера)');

      const statsRow = DB.mode === 'server' ? h('div', { class: 'server-kpis' },
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, 'Устройств'), h('div', { class: 'kpi-value' }, info.clients != null ? info.clients : '—')),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, 'Занятий'), h('div', { class: 'kpi-value' }, info.sessions != null ? info.sessions : '—')),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, 'Порт'), h('div', { class: 'kpi-value' }, info.port || 3000))) : null;

      const warnBox = DB.customServerError ? h('p', { class: 'warn-note' }, DB.customServerError) : null;

      if (DB.mode === 'server') {
        const tun = info.tunnel || {};
        const pub = info.publicUrl || tun.url;
        const canCtrl = !!info.canControl;
        let pubContent;
        if (pub) {
          pubContent = [
            h('div', { class: 'link-row' },
              h('input', { value: pub, readOnly: true, onfocus: e => e.target.select(), 'aria-label': 'Публичная ссылка для интернета' }),
              h('button', { class: 'btn sm primary', type: 'button', onclick: () => UI.copyText(pub) }, icon('copy', 15), 'Копировать'),
              h('button', { class: 'btn sm', type: 'button', onclick: () => { qrUrl = qrUrl === pub ? null : pub; render(); } }, icon('qr', 15), 'QR')),
            h('div', { class: 'row gap wrap-row' },
              h('a', { class: 'btn sm', href: pub, target: '_blank', rel: 'noopener' }, icon('arrowUpRight', 15), 'Открыть'),
              canCtrl ? h('button', {
                class: 'btn sm danger-soft', type: 'button', onclick: async () => {
                  try { await tunnelPost('stop'); await refreshServerInfo(); if (qrUrl === pub) qrUrl = null; render(); toast('Публичная ссылка отключена'); }
                  catch (e) { toast(e.message || 'Не удалось остановить туннель', 'error'); }
                }
              }, icon('stop', 15), 'Остановить ссылку') : null),
            h('p', { class: 'muted small m0' }, 'Работает с любых телефонов и компьютеров из интернета, пока открыто окно сервера.'),
          ];
        } else if (tun.state === 'starting') {
          pubContent = [
            h('div', { class: 'server-starting' }, h('div', { class: 'spinner sm' }), h('span', null, tun.message || 'Создаём публичную ссылку…')),
            canCtrl ? h('button', {
              class: 'btn sm', type: 'button', onclick: async () => {
                try { await tunnelPost('stop'); await refreshServerInfo(); render(); } catch (e) { toast(e.message, 'error'); }
              }
            }, 'Отмена') : null,
          ];
        } else {
          pubContent = [
            tun.state === 'error' && tun.message ? h('p', { class: 'warn-note' }, tun.message) : null,
            h('p', { class: 'muted small m0' }, 'Создаст временный HTTPS-адрес для учеников из любой сети (в том числе с мобильного интернета).'),
            canCtrl ? h('div', { class: 'row gap wrap-row' },
              h('button', {
                class: 'btn sm primary', type: 'button', onclick: async () => {
                  try { await tunnelPost('start', { provider: 'cloudflare' }); await refreshServerInfo(); render(); }
                  catch (e) { toast(e.message || 'Не удалось запустить туннель', 'error'); }
                }
              }, icon('globe', 15), 'Создать ссылку для интернета (Cloudflare)'),
              h('button', {
                class: 'btn sm', type: 'button', onclick: async () => {
                  try { await tunnelPost('start', { provider: 'ssh' }); await refreshServerInfo(); render(); }
                  catch (e) { toast(e.message || 'Не удалось запустить SSH-туннель', 'error'); }
                }
              }, 'Запасная ссылка (SSH)'))
              : h('p', { class: 'muted small m0' }, 'Включить публичную ссылку можно с компьютера учителя (откройте на нём ', h('b', null, info.localUrl || 'http://localhost:3000/'), ').'),
          ];
        }

        const lanItems = (info.lanDetailed && info.lanDetailed.length)
          ? info.lanDetailed
          : (info.lan || []).map((u, idx) => ({ name: idx === 0 ? 'Wi-Fi / сеть' : 'Интерфейс ' + (idx + 1), url: u }));

        const lanCard = h('div', { class: 'server-card' },
          h('div', { class: 'server-card-head' }, icon('wifi', 18), h('b', null, 'Ссылки в локальной сети (Wi-Fi)')),
          lanItems.length
            ? h('div', { class: 'server-link-list' }, lanItems.map((it, idx) => linkRow(idx === 0 ? `Основная ссылка (${it.name})` : it.name, it.url, idx === 0 ? 'для класса' : null)))
            : h('p', { class: 'muted small m0' }, 'Сетевые интерфейсы не найдены. Подключите ПК к Wi-Fi или роутеру.'),
          info.localUrl ? linkRow('На этом компьютере', info.localUrl) : null);

        const qrPreview = qrUrl ? h('div', { class: 'server-card server-qr-preview' },
          h('div', { class: 'server-card-head' }, icon('qr', 18), h('b', null, 'QR-код для входа на сайт'), h('div', { class: 'spacer' }),
            h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Скрыть QR', html: svg('x', 16), onclick: () => { qrUrl = null; render(); } })),
          qrBox(qrUrl),
          h('div', { class: 'muted small center server-qr-url' }, qrUrl)) : null;

        const savedCustom = DB.getCustomServerUrl();
        const customReset = savedCustom ? h('div', { class: 'server-card' },
          h('div', { class: 'row gap wrap-row' },
            h('span', { class: 'muted small grow' }, 'Подключено к адресу: ', h('b', null, savedCustom)),
            h('button', {
              class: 'btn sm', type: 'button', onclick: () => { DB.setCustomServerUrl(null); location.href = location.href.split('?')[0].split('#')[0]; }
            }, 'Отключиться'))) : null;

        return h('div', { class: 'server-pane' },
          h('div', { class: 'server-status' }, statusBadge, info.version ? h('span', { class: 'muted small' }, 'v' + info.version) : null),
          warnBox, statsRow,
          h('div', { class: 'server-card' },
            h('div', { class: 'server-card-head' }, icon('globe', 18), h('b', null, 'Ссылка для интернета (любые устройства)')),
            pubContent),
          lanCard, qrPreview, customReset);
      }

      const savedUrl = DB.getCustomServerUrl() || '';
      const urlInput = h('input', { value: savedUrl, placeholder: 'https://xxxx.trycloudflare.com или http://192.168.1.5:3000', 'aria-label': 'Адрес сервера' });
      const connectBtn = h('button', { class: 'btn primary sm', type: 'submit' }, 'Подключиться');
      const connectForm = h('form', {
        class: 'server-connect-form', onsubmit: async e => {
          e.preventDefault();
          const norm = DB.normalizeServerUrl(urlInput.value);
          if (!norm) { toast('Введите корректный адрес сервера (http://... или https://...)', 'error'); urlInput.focus(); return; }
          if (location.protocol === 'https:' && norm.startsWith('http://')) {
            toast('Со страницы HTTPS браузер блокирует http:// — используйте публичную HTTPS-ссылку сервера или откройте адрес напрямую', 'error', 6000);
            return;
          }
          connectBtn.disabled = true; connectBtn.textContent = 'Проверяем…';
          const ok = await DB.probeServer(norm, 4500);
          if (!ok) {
            connectBtn.disabled = false; connectBtn.textContent = 'Подключиться';
            toast('Сервер по этому адресу не отвечает. Убедитесь, что он запущен.', 'error', 4500);
            return;
          }
          DB.setCustomServerUrl(norm);
          location.reload();
        }
      },
      h('div', { class: 'link-row' }, urlInput, connectBtn),
      savedUrl ? h('button', {
        class: 'link-btn small', type: 'button', onclick: () => { DB.setCustomServerUrl(null); location.reload(); }
      }, 'Сбросить сохранённый адрес') : null);

      return h('div', { class: 'server-pane' },
        h('div', { class: 'server-status' }, statusBadge),
        warnBox,
        h('div', { class: 'server-card' },
          h('div', { class: 'server-card-head' }, icon('server', 18), h('b', null, 'Как сделать свой ПК сервером')),
          h('p', { class: 'muted small m0' }, 'Откройте папку проекта на своём компьютере и запустите двойным щелчком:'),
          h('ul', { class: 'server-launch-list' },
            h('li', null, h('code', null, 'start.cmd'), ' — для класса в одной Wi-Fi сети (браузер откроется сам).'),
            h('li', null, h('code', null, 'start-public.cmd'), ' — сразу создаст публичную HTTPS-ссылку для интернета.')),
          h('button', { class: 'btn sm', type: 'button', onclick: () => { tab = 'guide'; render(); } }, 'Открыть подробную инструкцию')),
        h('div', { class: 'server-card' },
          h('div', { class: 'server-card-head' }, icon('globe', 18), h('b', null, 'Подключиться к уже запущенному ПК-серверу')),
          h('p', { class: 'muted small m0' }, 'Если вы уже запустили сервер на ПК (или получили ссылку на сервер), вставьте его адрес ниже — сайт переключится на него.'),
          connectForm));
    }

    function renderGuideTab() {
      const port = (DB.info && DB.info.port) || 3000;
      const fwCmd = `netsh advfirewall firewall add rule name="Klassno Server" dir=in action=allow protocol=TCP localport=${port}`;
      const portCmd = `set PORT=3001 && node server.js --open`;
      return h('div', { class: 'server-pane' },
        h('ol', { class: 'guide-steps' },
          h('li', null, h('b', null, 'Установите Node.js 18+ (один раз).'), ' Скачайте с ', h('a', { href: 'https://nodejs.org', target: '_blank', rel: 'noopener' }, 'nodejs.org'), ' и установите. Никаких дополнительных пакетов ставить не нужно.'),
          h('li', null, h('b', null, 'Запустите сервер на ПК.'), ' Для работы в одном Wi-Fi дважды щёлкните ', h('code', null, 'start.cmd'), ' в папке проекта. Для доступа из интернета — ', h('code', null, 'start-public.cmd'), ' (или нажмите «Создать ссылку для интернета» во вкладке «Ссылки и сервер», если сайт уже открыт через ', h('code', null, 'localhost'), ').'),
          h('li', null, h('b', null, 'Раздайте ссылку ученикам.'), ' Скопируйте ссылку на сайт или покажите QR-код из этого окна. Чтобы ученики попали сразу на конкретный урок (номер подставится сам), используйте кнопку ', h('b', null, '«Добавить участников»'), ' на доске.'),
          h('li', null, h('b', null, 'Если планшеты в Wi-Fi не открывают сайт'), ' — разрешите входящие подключения в Брандмауэре Windows. При первом запуске выберите «Частные сети → Разрешить» или выполните от имени администратора команду:',
            h('div', { class: 'cmd-box' }, h('code', null, fwCmd), h('button', { class: 'btn sm', type: 'button', onclick: () => UI.copyText(fwCmd) }, icon('copy', 15), 'Копировать'))),
          h('li', null, h('b', null, 'Подключение со стороннего сайта (например, GitHub Pages).'), ' Передайте адрес сервера в ссылке ', h('code', null, '?server=https://ваш-адрес/'), ' либо вставьте его на вкладке «Ссылки и сервер» в блок «Подключиться к уже запущенному ПК-серверу».'),
          h('li', null, h('b', null, 'Где хранятся уроки и как поменять порт.'), ' Все доски и результаты тестов сохраняются в папке ', h('code', null, 'data/db.json'), ' — при следующем запуске они останутся на месте. Если нужен другой порт, запустите:',
            h('div', { class: 'cmd-box' }, h('code', null, portCmd), h('button', { class: 'btn sm', type: 'button', onclick: () => UI.copyText(portCmd) }, icon('copy', 15), 'Копировать')))),
      );
    }

    function render() {
      ensurePolling();
      const seg = h('div', { class: 'segmented server-tabs', role: 'tablist' },
        [['links', 'Ссылки и сервер'], ['guide', 'Инструкция']].map(([k, l]) => h('button', {
          type: 'button', class: tab === k ? 'on' : '', role: 'tab', 'aria-selected': tab === k ? 'true' : 'false',
          onclick: () => { tab = k; render(); }
        }, l)));
      body.replaceChildren(seg, tab === 'links' ? renderLinksTab() : renderGuideTab());
    }

    modal({
      title: 'Сервер на ПК и ссылка на сайт',
      body,
      wide: true,
      className: 'server-modal',
      onClose: () => { closed = true; stopPolling(); },
    });
    render();
    if (DB.mode === 'server') refreshServerInfo().then(() => { if (!closed) render(); });
  }

  // ---------------- маршрутизация ----------------
  function route() {
    UI.closePopover();
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    const r = parts[0], arg = (parts[1] || '').replace(/\D/g, '');
    if (S && !(r === 's' && arg === S.code)) leaveSession();
    if (r === 's' && arg) { if (!S) openSession(arg); return; }
    if (r === 'join') return renderLogin('student', arg);
    if (r === 'lessons') return renderLessons();
    renderLogin();
  }

  // ---------------- вход ----------------
  function renderLogin(tab, code) {
    const P = Profile.get();
    tab = tab || (P.role === 'teacher' || P.teacherId ? 'teacher' : 'student');
    R = {};
    const card = h('div', { class: 'login-card' });
    const seg = h('div', { class: 'segmented', role: 'tablist' },
      [['teacher', 'Учитель'], ['student', 'Ученик']].map(([k, l]) => h('button', {
        class: k === tab ? 'on' : '', role: 'tab', 'aria-selected': k === tab ? 'true' : 'false',
        onclick: () => { tab = k; draw(); }
      }, l)));
    function draw() {
      seg.querySelectorAll('button').forEach((b, i) => { const on = (i === 0) === (tab === 'teacher'); b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
      card.replaceChildren(seg, tab === 'teacher' ? teacherForm(code) : studentForm(code));
    }
    root.replaceChildren(h('div', { class: 'screen login-screen' },
      topbar(),
      h('main', { class: 'login-main' },
        h('section', { class: 'login-hero' },
          h('div', { class: 'eyebrow' }, 'Онлайн-класс'),
          h('h1', null, 'Интерактивная доска, тесты и статистика — в одном уроке'),
          h('p', null, 'Учитель создаёт сессию, ученики подключаются с планшетов и компьютеров по номеру или QR-коду. Всё синхронизируется в реальном времени.'),
          h('ul', { class: 'hero-points' },
            h('li', null, icon('pen', 18), 'Совместная доска: кисть, текст, заметки, фигуры, файлы'),
            h('li', null, icon('quiz', 18), 'Тесты с таймером и автоотправкой ответов'),
            h('li', null, icon('chart', 18), 'Статистика по ученикам и вопросам — сразу'))),
        card),
      h('footer', { class: 'login-foot' }, modeNote())));
    draw();
  }

  function teacherForm(code) {
    const P = Profile.get();
    const f = {
      name: h('input', { value: P.name || '', autocomplete: 'given-name', placeholder: 'Анна', maxlength: 40 }),
      surname: h('input', { value: P.surname || '', autocomplete: 'family-name', placeholder: 'Кузнецова', maxlength: 40 }),
      key: h('input', { type: 'password', autocomplete: 'current-password', placeholder: P.teacherId ? 'Ключ сохранён (или введите другой)' : 'не короче 4 символов', maxlength: 64 }),
      subject: h('input', { placeholder: 'Геометрия', maxlength: 40 }),
      title: h('input', { placeholder: 'Прямоугольный треугольник', maxlength: 80 }),
      seed: h('input', { type: 'checkbox' }),
    };
    const wrapEl = h('form', { class: 'form', onsubmit: e => { e.preventDefault(); code ? enterExisting() : create(); } },
      h('h2', null, 'Вход для учителя'),
      h('div', { class: 'row2' }, field('Имя', f.name), field('Фамилия', f.surname)),
      field('Ключ доступа', f.key, 'Личный ключ: по нему открываются ваши занятия. Не сообщайте его ученикам.'),
      h('div', { class: 'row2' }, field('Предмет', f.subject), field('Тема занятия', f.title)),
      h('label', { class: 'check' }, f.seed, h('span', null, 'Добавить пример урока «Теорема Пифагора» с тестом')),
      code ? h('button', { class: 'btn primary block', type: 'submit' }, icon('board', 18), `Войти в сессию ${fmtCode(code)} как учитель`) : null,
      h('button', { class: 'btn block create-btn ' + (code ? '' : 'primary'), type: code ? 'button' : 'submit', onclick: code ? create : null }, code ? 'Создать новую сессию' : 'Создать сессию'),
      h('button', { class: 'btn block', type: 'button', onclick: lessons }, icon('home', 18), 'Мои занятия'));

    async function enterExisting() {
      const c = check(false); if (!c) return;
      let meta;
      try { meta = await DB.get(`sessions/${code}/meta`); } catch (e) { return toast('Нет связи с сервером', 'error'); }
      if (!meta) return toast(`Сессия ${fmtCode(code)} не найдена`, 'error');
      if (meta.teacherId !== c.teacherId) { toast('Этот ключ не подходит к сессии — её создал другой учитель', 'error'); f.key.focus(); return; }
      const [tn, ...ts] = String(meta.teacherName || '').split(' ');
      Profile.set({ teacherId: c.teacherId, role: 'teacher', name: c.name || tn || 'Учитель', surname: c.surname || ts.join(' ') });
      location.hash = '#/s/' + code;
    }

    function check(needAll) {
      const name = f.name.value.trim(), surname = f.surname.value.trim(), key = f.key.value.trim();
      if (needAll && (!name || !surname)) { toast('Введите имя и фамилию', 'error'); (name ? f.surname : f.name).focus(); return null; }
      if (!key && P.teacherId) return { name, surname, key, teacherId: P.teacherId };
      if (key.length < 4) { toast('Ключ доступа — не короче 4 символов', 'error'); f.key.focus(); return null; }
      return { name, surname, key, teacherId: 't' + UI.hash('klassno:' + key) };
    }
    function lessons() {
      const c = check(false); if (!c) return;
      Profile.set({ teacherId: c.teacherId, role: 'teacher', name: c.name || Profile.get().name, surname: c.surname || Profile.get().surname });
      location.hash = '#/lessons';
    }
    async function create() {
      const c = check(true); if (!c) return;
      const btn = wrapEl.querySelector('.create-btn');
      const label = btn.textContent;
      btn.disabled = true; btn.textContent = 'Создаём…';
      try {
        const P = Profile.set({ name: c.name, surname: c.surname, teacherId: c.teacherId, role: 'teacher', cls: '' });
        const newCode = await createSession({ teacherId: c.teacherId, teacherName: fullName(P), subject: f.subject.value.trim(), title: f.title.value.trim(), seed: f.seed.checked, uid: P.uid });
        wrapEl.replaceWith(createdView(newCode));
        const tb = root.querySelector('.topbar');
        if (tb) tb.replaceWith(topbar());
      } catch (e) {
        console.error(e); toast('Не удалось создать сессию: ' + (e.message || e), 'error');
        btn.disabled = false; btn.textContent = label;
      }
    }
    return wrapEl;
  }

  async function createSession({ teacherId, teacherName, subject, title, seed, uid }) {
    let code = null;
    for (let i = 0; i < 12; i++) {
      const c = String(Math.floor(100000 + Math.random() * 900000));
      if (!(await DB.get(`sessions/${c}/meta`))) { code = c; break; }
    }
    if (!code) throw new Error('не найден свободный номер');
    const now = DB.now();
    const meta = {
      code, teacherId, teacherName, createdAt: now,
      title: title || (seed ? 'Прямоугольный треугольник' : 'Новое занятие'),
      subject: subject || (seed ? 'Геометрия' : 'Без предмета'),
      bg: 'dots', follow: false, locked: false,
    };
    await DB.set(`sessions/${code}`, { meta, boards: { b1: { name: 'Доска 1', order: 1 } } });
    await DB.set(`teachers/${teacherId}/lessons/${code}`, { code, title: meta.title, subject: meta.subject, createdAt: now });
    if (seed) await Seed.apply(code, 'b1', uid);
    return code;
  }

  function qrBox(link) {
    const box = h('div', { class: 'qr' });
    const draw = () => {
      if (!window.QRCode) return false;
      box.replaceChildren();
      try { new QRCode(box, { text: link, width: 168, height: 168, colorDark: '#1F1D2B', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M }); }
      catch (e) { box.remove(); }
      return true;
    };
    if (!draw()) { box.append(h('small', { class: 'muted' }, 'QR-код загружается…')); setTimeout(() => { if (!draw()) box.replaceChildren(h('small', { class: 'muted' }, 'QR-код недоступен')); }, 1500); }
    return box;
  }
  function inviteBlock(code) {
    const wrapEl = h('div', { class: 'invite' });
    let shown = null;
    function draw() {
      const link = joinLink(code);
      if (link === shown) return;
      shown = link;
      const local = /^https?:\/\/(localhost|127\.0\.0\.1)/.test(link);
      UI.fill(wrapEl,
        h('div', { class: 'invite-code' }, h('small', { class: 'muted' }, 'Номер сессии'), h('div', { class: 'code-big' }, fmtCode(code))),
        qrBox(link),
        h('div', { class: 'link-row' }, h('input', { value: link, readOnly: true, onfocus: e => e.target.select(), 'aria-label': 'Ссылка для учеников' }),
          h('button', { class: 'btn sm', type: 'button', onclick: () => UI.copyText(link) }, icon('copy', 16), 'Копировать')),
        local ? h('p', { class: 'warn-note small' }, 'Сайт открыт по адресу localhost — с других устройств эта ссылка не откроется. Запустите сервер (start.cmd) и откройте сайт по адресу, который он покажет.') : null,
        h('p', { class: 'muted small center' }, 'Ученики сканируют QR-код или открывают ссылку — номер подставится сам. Можно также открыть сайт, выбрать «Ученик» и ввести номер.'));
    }
    draw();
    refreshServerInfo().then(draw);
    return wrapEl;
  }
  function createdView(code) {
    return h('div', { class: 'form created' },
      h('div', { class: 'success-badge' }, icon('check', 22, 2.4)),
      h('h2', null, 'Сессия создана'),
      inviteBlock(code),
      h('a', { class: 'btn primary block', href: '#/s/' + code }, 'Открыть доску'));
  }

  function studentForm(code) {
    const P = Profile.get();
    let avatarData = P.teacherId ? null : (P.avatar || null);
    const av = h('button', { class: 'avatar-pick', type: 'button', title: 'Загрузить фото (по желанию)' });
    const file = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    function drawAv() {
      av.replaceChildren(avatarData ? h('img', { src: avatarData, alt: '' }) : h('span', { html: svg('camera', 26) }));
    }
    av.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => { const f2 = file.files[0]; if (f2) { try { avatarData = await UI.readAvatar(f2); drawAv(); } catch (e) { toast('Не удалось загрузить фото', 'error'); } } });
    drawAv();
    const f = {
      name: h('input', { value: P.teacherId ? '' : (P.name || ''), autocomplete: 'given-name', placeholder: 'Мария', maxlength: 40 }),
      surname: h('input', { value: P.teacherId ? '' : (P.surname || ''), autocomplete: 'family-name', placeholder: 'Петрова', maxlength: 40 }),
      cls: h('input', { value: P.teacherId ? '' : (P.cls || ''), placeholder: '8 «Б»', maxlength: 12 }),
      code: h('input', { value: code || '', inputmode: 'numeric', autocomplete: 'off', placeholder: '000 000', maxlength: 7, class: 'code-input' }),
    };
    f.code.addEventListener('input', () => { const d = f.code.value.replace(/\D/g, '').slice(0, 6); f.code.value = d.length > 3 ? d.slice(0, 3) + ' ' + d.slice(3) : d; });
    if (code) f.code.dispatchEvent(new Event('input'));
    const form = h('form', { class: 'form', onsubmit: e => { e.preventDefault(); join(); } },
      h('h2', null, 'Вход для ученика'),
      h('div', { class: 'avatar-row' }, av, h('div', null, h('b', null, 'Аватар'), h('div', { class: 'muted small' }, 'По желанию можно добавить фото'))),
      file,
      h('div', { class: 'row2' }, field('Имя', f.name), field('Фамилия', f.surname)),
      h('div', { class: 'row2' }, field('Класс', f.cls), field('Номер сессии', f.code)),
      h('button', { class: 'btn primary block', type: 'submit' }, 'Войти на урок'),
      joinedList().length ? h('button', { class: 'btn block', type: 'button', onclick: () => { saveStudent(false); location.hash = '#/lessons'; } }, icon('home', 18), 'Мои занятия') : null);

    function saveStudent(strict) {
      const name = f.name.value.trim(), surname = f.surname.value.trim(), cls = f.cls.value.trim();
      if (strict && (!name || !surname)) { toast('Введите имя и фамилию', 'error'); (name ? f.surname : f.name).focus(); return false; }
      Profile.set({ name, surname, cls, avatar: avatarData, teacherId: null, role: 'student' });
      return true;
    }
    async function join() {
      const c = f.code.value.replace(/\D/g, '');
      if (!saveStudent(true)) return;
      if (c.length !== 6) { toast('Номер сессии — 6 цифр', 'error'); f.code.focus(); return; }
      let meta;
      try { meta = await DB.get(`sessions/${c}/meta`); } catch (e) { toast('Нет связи с сервером — проверьте Wi-Fi', 'error'); return; }
      if (!meta) {
        toast(DB.mode === 'local' ? 'Сессия не найдена. В демо-режиме вход возможен только в том же браузере, где создан урок' : 'Сессия с таким номером не найдена', 'error', 5000);
        f.code.focus(); return;
      }
      location.hash = '#/s/' + c;
    }
    return form;
  }

  // ---------------- мои занятия ----------------
  async function renderLessons() {
    const P = Profile.get();
    R = {};
    const list = h('div', { class: 'lessons-grid' }, h('p', { class: 'muted' }, 'Загрузка…'));
    root.replaceChildren(h('div', { class: 'screen lessons-screen' },
      topbar([h('span', { class: 'crumb-cur' }, 'Мои занятия')]),
      h('main', { class: 'lessons-main' },
        h('div', { class: 'lessons-head' },
          h('div', null, h('h1', null, 'Мои занятия'), h('p', { class: 'muted' }, P.teacherId ? 'Занятия, которые вы создали. Нажмите, чтобы открыть доску.' : 'Занятия, к которым вы подключались с этого устройства.')),
          P.teacherId ? h('a', { class: 'btn primary', href: '#/' }, icon('plus', 18), 'Новое занятие') : h('a', { class: 'btn primary', href: '#/join/' }, icon('plus', 18), 'Подключиться')),
        list)));
    function showEmpty() {
      list.replaceChildren(h('div', { class: 'empty wide' }, icon('board', 36), h('p', null, 'Пока нет занятий'),
        h('small', null, P.teacherId ? 'Создайте первую сессию на главной странице.' : 'Введите номер сессии, который сообщит учитель.')));
    }
    let items = [];
    try {
      if (P.teacherId) items = Object.values((await DB.get(`teachers/${P.teacherId}/lessons`)) || {}).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      else items = joinedList();
    } catch (e) {
      list.replaceChildren(h('div', { class: 'empty wide' }, icon('cloudOff', 36), h('p', null, 'Не удалось загрузить занятия'),
        h('button', { class: 'btn primary', onclick: renderLessons }, 'Повторить')));
      return;
    }
    if (!items.length) { showEmpty(); return; }
    list.replaceChildren(...items.map(it => {
      const card = h('a', { class: 'lesson-card', href: '#/s/' + it.code },
        h('div', { class: 'lesson-thumb', html: svg('board', 28, 1.5) }),
        h('div', { class: 'lesson-info' },
          h('span', { class: 'chip' }, it.subject || 'Без предмета'),
          h('div', { class: 'lesson-title' }, it.title || 'Занятие'),
          h('div', { class: 'muted small' }, `Сессия ${fmtCode(it.code)} · ${new Date(it.createdAt || it.at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}`, it.teacherName ? ' · ' + it.teacherName : '')));
      if (P.teacherId) card.append(h('button', {
        class: 'icon-btn sm lesson-del', title: 'Удалить занятие', html: svg('trash', 18), onclick: async e => {
          e.preventDefault(); e.stopPropagation();
          if (!(await confirmDialog(`Удалить занятие «${it.title}» (сессия ${fmtCode(it.code)}) со всеми досками и результатами?`, { ok: 'Удалить', danger: true }))) return;
          await DB.remove(`sessions/${it.code}`); await DB.remove(`teachers/${P.teacherId}/lessons/${it.code}`);
          card.remove();
          if (!list.children.length) showEmpty();
          toast('Занятие удалено');
        }
      }));
      return card;
    }));
  }

  // ---------------- занятие ----------------
  async function openSession(code) {
    const P = Profile.get();
    R = {};
    root.replaceChildren(h('div', { class: 'boot' }, h('div', { class: 'spinner' }), 'Подключаемся к занятию…'));
    let meta;
    let failed = false;
    try { meta = await DB.get(`sessions/${code}/meta`); } catch (e) { console.error(e); failed = true; }
    if (location.hash.replace(/\D/g, '') !== code || S) return;
    if (failed) {
      root.replaceChildren(h('div', { class: 'boot' }, icon('cloudOff', 32), h('b', null, 'Нет связи с сервером'),
        h('span', { class: 'muted' }, 'Проверьте Wi-Fi и что сервер урока запущен.'),
        h('button', { class: 'btn primary', onclick: () => openSession(code) }, 'Повторить')));
      return;
    }
    if (!meta) { toast(`Сессия ${fmtCode(code)} не найдена`, 'error'); location.replace('#/join/'); return; }
    const role = P.teacherId && meta.teacherId === P.teacherId ? 'teacher' : 'student';
    if (role === 'student' && !(P.name && P.surname)) { location.replace('#/join/' + code); return; }
    const pPath = `sessions/${code}/participants/${P.uid}`;
    const existing = await DB.get(pPath);
    if (location.hash.replace(/\D/g, '') !== code || S) return;
    if (existing && existing.kicked) { toast('Учитель удалил вас из этого занятия', 'error'); location.replace('#/'); return; }
    if (role === 'student') rememberJoined(meta);

    S = {
      code, meta, role,
      me: { uid: P.uid, name: P.name || 'Учитель', surname: P.surname || '', cls: P.cls || '', role, color: P.color || colorFor(P.uid), avatar: P.avatar || null },
      boards: {}, boardId: null, participants: {}, quizzes: {},
      drawer: { open: false, tab: 'tests' }, viewOff: null,
    };
    pending = 0; saveError = false;
    buildBoardScreen();

    await DB.update(pPath, {
      name: S.me.name, surname: S.me.surname, cls: S.me.cls, role, color: S.me.color, avatar: S.me.avatar,
      joinedAt: (existing && existing.joinedAt) || DB.now(), lastSeen: DB.now(), online: true, kicked: null,
    });
    DB.onDisconnect(pPath, { online: false });
    DB.onDisconnect(`sessions/${code}/cursors/${P.uid}`, null);
    DB.onDisconnect(`sessions/${code}/live/${P.uid}`, null);
    timers.push(setInterval(() => { if (S) { DB.update(pPath, { lastSeen: DB.now(), online: true }); renderPresence(); } }, 15000));
    timers.push(setInterval(() => { if (S) Quiz.tick(S); }, 1000));

    subs.push(DB.on(`sessions/${code}/meta`, m => { if (!S) return; if (!m) { toast('Занятие удалено учителем', 'error'); location.hash = '#/'; return; } S.meta = m; onMeta(); }));
    subs.push(DB.on(`sessions/${code}/boards`, b => { if (!S) return; S.boards = b || {}; onBoards(); }));
    subs.push(DB.on(`sessions/${code}/participants`, p => {
      if (!S) return;
      S.participants = p || {};
      const mine = S.participants[S.me.uid];
      if (mine && mine.kicked) { toast('Учитель удалил вас из занятия', 'error'); location.hash = '#/'; return; }
      Board.setPeople(S.participants);
      renderPresence();
      rerenderTab('people'); rerenderTab('stats');
    }));
    subs.push(DB.on(`sessions/${code}/quizzes`, q => {
      if (!S) return;
      S.quizzes = q || {};
      Quiz.onQuizzes(S);
      rerenderTab('tests'); rerenderTab('stats');
      const live = Object.values(S.quizzes).some(x => x.status === 'live');
      [R.quizBadge, R.panelBadge].forEach(b => b && b.classList.toggle('hidden', !live));
    }));
  }

  function leaveSession() {
    if (!S) return;
    const s = S; S = null;
    subs.forEach(f => f()); subs = [];
    timers.forEach(clearInterval); timers = [];
    if (s.viewOff) s.viewOff();
    Board.destroy();
    Quiz.reset();
    DB.update(`sessions/${s.code}/participants/${s.me.uid}`, { online: false, lastSeen: DB.now() });
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => { });
    document.body.classList.remove('focus-mode');
  }

  // ---------------- экран доски ----------------
  function buildBoardScreen() {
    const teacher = S.role === 'teacher';
    R = {};
    R.title = h('h1', { class: 'lesson-name', spellcheck: false }, S.meta.title);
    if (teacher) {
      R.title.contentEditable = 'true';
      R.title.title = 'Нажмите, чтобы переименовать';
      R.title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); R.title.blur(); } if (e.key === 'Escape') { R.title.textContent = S.meta.title; R.title.blur(); } });
      R.title.addEventListener('blur', () => {
        const t = R.title.textContent.trim().slice(0, 80);
        if (!t) { R.title.textContent = S.meta.title; return; }
        if (t !== S.meta.title) {
          trackSave(DB.update(`sessions/${S.code}/meta`, { title: t }));
          DB.update(`teachers/${S.meta.teacherId}/lessons/${S.code}`, { title: t });
        }
      });
    }
    R.saved = h('div', { class: 'saved' });
    R.subject = h('span', { class: 'crumb-cur' }, S.meta.subject);
    R.avatars = h('button', { class: 'avatars', title: 'Участники', onclick: e => peoplePopover(e.currentTarget) });
    R.online = h('span', { class: 'online-count' });
    R.undo = h('button', { class: 'icon-btn', title: 'Отменить (Ctrl+Z)', 'aria-label': 'Отменить', html: svg('undo', 20), disabled: true, onclick: () => Board.undo() });
    R.redo = h('button', { class: 'icon-btn', title: 'Повторить (Ctrl+Shift+Z)', 'aria-label': 'Повторить', html: svg('redo', 20), disabled: true, onclick: () => Board.redo() });
    R.toolbar = h('div', { class: 'toolbar float', role: 'toolbar', 'aria-label': 'Инструменты' },
      TOOLS.map(([id, label, ic, key]) => h('button', { class: 'tool', 'data-tool': id, title: `${label} (${key})`, onclick: () => (id === 'file' ? Board.pickFile() : Board.setTool(id)) }, h('span', { html: svg(ic, 22, 1.6) }), h('span', { class: 'tool-label' }, label))));
    R.toolOpts = h('div', { class: 'tool-opts float hidden' });
    // кнопки опций не забирают фокус — можно менять цвет и размер, не прерывая набор текста
    R.toolOpts.addEventListener('pointerdown', e => { if (e.target.closest('button')) e.preventDefault(); });
    R.boardSwitch = h('div', { class: 'board-switch float' });
    R.zoomLabel = h('button', { class: 'zoom-label', title: 'Масштаб 100%', onclick: () => Board.zoomReset() }, '100%');
    R.zoom = h('div', { class: 'zoom float' },
      h('button', { class: 'icon-btn sm', title: 'Уменьшить', 'aria-label': 'Уменьшить', html: svg('minus', 18), onclick: () => Board.zoomBy(1 / 1.2) }),
      R.zoomLabel,
      h('button', { class: 'icon-btn sm', title: 'Увеличить', 'aria-label': 'Увеличить', html: svg('plus', 18), onclick: () => Board.zoomBy(1.2) }),
      h('button', { class: 'icon-btn sm', title: 'Показать всё (Shift+0)', 'aria-label': 'Показать всё', html: svg('fit', 18), onclick: () => Board.fit() }));
    R.fsBtn = h('button', { class: 'float icon-btn fs-btn', title: 'Полноэкранный режим', 'aria-label': 'Полноэкранный режим', html: svg('expand', 20), onclick: toggleFocus });
    R.banner = h('div', { class: 'ws-banner hidden' });
    R.quizBadge = h('span', { class: 'badge-dot hidden' });
    R.ws = h('main', { class: 'ws', 'aria-label': 'Рабочее пространство' },
      h('div', { class: 'float undo-group' }, R.undo, R.redo),
      R.fsBtn,
      R.toolbar, R.toolOpts, R.boardSwitch,
      h('div', { class: 'hint' }, matchMedia('(pointer: coarse)').matches ? 'Двумя пальцами — перемещение и масштаб' : h('span', null, 'Зажмите ', h('kbd', null, 'Пробел'), ', чтобы перемещаться по доске')),
      R.zoom,
      R.banner);

    R.drawerBody = h('div', { class: 'drawer-body' });
    R.tabs = h('div', { class: 'drawer-tabs', role: 'tablist' },
      [['tests', 'Тесты', 'quiz'], ['stats', 'Статистика', 'chart'], ['people', 'Участники', 'users'], ['board', 'Доска', 'sliders']].map(([id, l, ic]) =>
        h('button', { 'data-tab': id, role: 'tab', onclick: () => openDrawer(id) }, h('span', { html: svg(ic, 18) }), l, id === 'tests' ? R.quizBadge : null)));
    R.drawer = h('aside', { class: 'drawer', 'aria-label': 'Панель учителя' },
      h('div', { class: 'drawer-head' }, h('b', null, 'Панель учителя'), h('div', { class: 'spacer' }),
        h('button', { class: 'icon-btn', 'aria-label': 'Закрыть панель', html: svg('x', 20), onclick: closeDrawer })),
      R.tabs, R.drawerBody);

    const moreBtn = h('button', { class: 'icon-btn', title: 'Ещё', 'aria-label': 'Ещё', html: svg('more', 22) });
    moreBtn.addEventListener('click', () => moreMenu(moreBtn));

    root.replaceChildren(h('div', { class: 'screen board-screen' + (teacher ? ' is-teacher' : '') },
      topbar([h('a', { href: '#/lessons' }, 'Мои занятия'), h('span', { class: 'crumb-sep', html: svg('chevronR', 14) }), R.subject]),
      h('div', { class: 'subbar' },
        h('a', { class: 'icon-btn back-btn', href: '#/lessons', title: 'К моим занятиям', 'aria-label': 'Назад', html: svg('back', 20) }),
        h('div', { class: 'title-block' }, R.title, R.saved),
        h('div', { class: 'spacer' }),
        R.avatars, R.online,
        h('button', { class: 'code-chip', title: 'Номер сессии — пригласить', onclick: showInvite }, h('span', { class: 'muted' }, 'Сессия'), h('b', null, fmtCode(S.code))),
        teacher ? h('button', { class: 'btn panel-btn', title: 'Панель учителя', 'aria-label': 'Панель учителя', onclick: () => S.drawer.open ? closeDrawer() : openDrawer(S.drawer.tab) }, icon('chart', 18), h('span', null, 'Панель учителя'), R.quizBadge.cloneNode()) : null,
        teacher ? h('button', { class: 'btn primary invite-btn', title: 'Добавить участников', 'aria-label': 'Добавить участников', onclick: showInvite }, icon('userPlus', 18), h('span', null, 'Добавить участников')) : null,
        moreBtn),
      h('div', { class: 'board-body' }, R.ws, teacher ? R.drawer : null)));
    R.panelBadge = root.querySelector('.panel-btn .badge-dot');

    Board.init(R.ws, {
      code: S.code, me: S.me,
      hooks: {
        onZoom: z => { R.zoomLabel.textContent = Math.round(z * 100) + '%'; },
        onSaving: trackSave,
        onHistory: (u, r) => { R.undo.disabled = !u; R.redo.disabled = !r; },
        onToolChange: () => { renderToolbar(); renderToolOpts(); },
        onOpts: renderToolOpts,
        onCamera: view => { if (S && S.role === 'teacher' && S.meta.follow) sendView(view); },
        onEscape: () => { if (document.body.classList.contains('focus-mode')) toggleFocus(); },
      },
    });
    Board.setPeople(S.participants);
    renderSaved(); renderToolbar(); renderToolOpts(); renderPresence(); onMeta(); updateFsBtn();
  }

  // Экран учителя для режима показа: не чаще ~8 раз в секунду, последнее положение всегда доходит
  let viewT = 0, viewLast = 0;
  function sendView() {
    if (viewT) return;
    const wait = Math.max(0, 120 - (Date.now() - viewLast));
    viewT = setTimeout(() => {
      viewT = 0; viewLast = Date.now();
      if (S && S.role === 'teacher' && S.meta.follow) DB.set(`sessions/${S.code}/view`, Object.assign(Board.getView(), { t: DB.now() }));
    }, wait);
  }

  function trackSave(p) {
    pending++; renderSaved();
    Promise.resolve(p).then(() => { pending--; saveError = false; renderSaved(); }, e => {
      pending--; saveError = true; renderSaved(); console.error(e);
      toast('Не удалось сохранить изменение: ' + (e && e.message || 'нет доступа'), 'error');
    });
  }
  function renderSaved() {
    if (!R.saved) return;
    let ic = 'cloud', text = 'Все изменения сохранены', cls = '';
    if (!connected) { ic = 'cloudOff'; text = 'Нет соединения — изменения сохранятся при подключении'; cls = 'warn'; }
    else if (saveError) { ic = 'cloudOff'; text = 'Ошибка сохранения'; cls = 'err'; }
    else if (pending > 0) { text = 'Сохранение…'; }
    R.saved.className = 'saved ' + cls;
    R.saved.replaceChildren(h('span', { html: svg(ic, 14) }), text);
  }

  function renderToolbar() {
    if (!R.toolbar) return;
    const t = Board.getTool();
    const lockedOut = S.role === 'student' && S.meta.locked;
    R.toolbar.querySelectorAll('.tool').forEach(b => {
      b.classList.toggle('active', b.dataset.tool === t);
      b.classList.toggle('disabled', lockedOut && !['select', 'hand'].includes(b.dataset.tool));
    });
  }
  function swatches(list, cur, onPick, round) {
    return h('div', { class: 'swatches' }, list.map(c => h('button', {
      class: 'swatch' + (round ? ' round' : '') + (c.toLowerCase() === String(cur).toLowerCase() ? ' on' : '') + (c === '#FFFFFF' ? ' white' : ''),
      style: { background: c }, 'aria-label': 'Цвет ' + c, title: c, onclick: () => onPick(c),
    })));
  }
  function renderToolOpts() {
    const box = R.toolOpts; if (!box) return;
    const t = Board.getTool(), o = Board.getOpts();
    box.replaceChildren();
    if (!['pen', 'shape', 'text', 'note', 'file'].includes(t)) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const optBtn = (on, title, content, fn) => h('button', { class: 'opt-btn' + (on ? ' on' : ''), title, 'aria-label': title, onclick: fn }, content);
    const widths = () => h('div', { class: 'opt-row' }, WIDTHS.map(w => optBtn(o.width === w, 'Толщина ' + w, h('i', { class: 'wdot', style: { width: Math.min(18, w + 2) + 'px', height: Math.min(18, w + 2) + 'px' } }), () => Board.setOpts({ width: w }))));
    if (t === 'pen') {
      box.append(
        h('div', { class: 'opt-row' },
          optBtn(!o.eraser && !o.hl, 'Кисть', h('span', { html: svg('pen', 18) }), () => Board.setOpts({ eraser: false, hl: false })),
          optBtn(o.hl, 'Маркер', h('span', { html: svg('highlighter', 18) }), () => Board.setOpts({ hl: true })),
          optBtn(o.eraser, 'Ластик (E)', h('span', { html: svg('eraser', 18) }), () => Board.setOpts({ eraser: true }))),
        o.eraser ? h('div', { class: 'muted small' }, 'Проведите по линиям и фигурам, чтобы стереть') : swatches(PALETTE, o.color, c => Board.setOpts({ color: c })));
      if (!o.eraser) box.append(widths());
    } else if (t === 'shape') {
      box.append(
        h('div', { class: 'opt-row wrap' }, SHAPES.map(([k, l]) => optBtn(o.shape === k, l, h('span', { html: svg('s_' + k, 18) }), () => Board.setOpts({ shape: k })))),
        swatches(PALETTE, o.color, c => Board.setOpts({ color: c })), widths(),
        h('label', { class: 'check sm' }, h('input', { type: 'checkbox', checked: o.fill, onchange: e => Board.setOpts({ fill: e.target.checked }) }), h('span', null, 'Заливка')));
    } else if (t === 'text') {
      box.append(
        swatches(PALETTE, o.color, c => Board.setOpts({ color: c })),
        h('div', { class: 'opt-row' }, SIZES.map(([s, l]) => optBtn(o.size === s, 'Размер ' + l, h('b', null, l), () => Board.setOpts({ size: s }))),
          optBtn(o.bold, 'Жирный', h('span', { html: svg('bold', 18, 2.2) }), () => Board.setOpts({ bold: !o.bold }))),
        h('div', { class: 'muted small' }, 'Нажмите на доску, чтобы добавить текст'));
    } else if (t === 'note') {
      box.append(swatches(NOTE_COLORS, o.note, c => Board.setOpts({ note: c }), true),
        h('div', { class: 'muted small' }, 'Нажмите на доску, чтобы добавить заметку. «# » — крупно, «## » — заголовок, «> » — мелко'));
    } else if (t === 'file') {
      box.append(h('button', { class: 'btn sm primary block', type: 'button', onclick: () => Board.pickFile() }, icon('file', 16), 'Выбрать файл…'),
        h('div', { class: 'muted small' }, 'Нажмите на доску или перетащите файл'));
    }
  }

  function renderPresence() {
    if (!S || !R.avatars) return;
    const ps = Object.entries(S.participants).filter(([, p]) => isOnline(p)).map(([uid, p]) => Object.assign({ uid }, p))
      .sort((a, b) => (a.role === 'teacher' ? -1 : 0) - (b.role === 'teacher' ? -1 : 0) || (a.joinedAt || 0) - (b.joinedAt || 0));
    const show = ps.slice(0, 4);
    R.avatars.replaceChildren(...show.map(p => avatar(p, 30)), ps.length > 4 ? h('span', { class: 'avatar more' }, '+' + (ps.length - 4)) : '');
    R.online.replaceChildren(h('i', { class: 'dot' }), `${ps.length} на доске`);
  }
  function peoplePopover(anchor) {
    const all = Object.entries(S.participants).filter(([, p]) => !p.kicked).map(([uid, p]) => Object.assign({ uid }, p))
      .sort((a, b) => (isOnline(b) - isOnline(a)) || String(a.surname).localeCompare(String(b.surname), 'ru'));
    popover(anchor, h('div', { class: 'people-pop' },
      h('div', { class: 'muted small' }, `Участники: ${all.filter(isOnline).length} онлайн из ${all.length}`),
      all.map(p => h('div', { class: 'person' }, avatar(p, 28), h('span', null, fullName(p), p.role === 'teacher' ? h('small', { class: 'chip sm' }, 'учитель') : p.cls ? h('small', { class: 'muted' }, ' ' + p.cls) : null),
        h('i', { class: 'dot ' + (isOnline(p) ? 'on' : 'off') })))), { className: 'people' });
  }

  function onMeta() {
    if (!S || !R.title) return;
    const m = S.meta;
    if (document.activeElement !== R.title) R.title.textContent = m.title;
    R.subject.textContent = m.subject;
    document.title = `${m.title} — Классно`;
    Board.setBackground(m.bg);
    const lockedOut = S.role === 'student' && !!m.locked;
    Board.setLocked(lockedOut);
    if (S.role === 'student') {
      if (m.follow && !S.viewOff) {
        S.viewOff = DB.on(`sessions/${S.code}/view`, v => {
          if (!S || !v) return;
          if (v.b && v.b !== S.boardId && S.boards[v.b]) switchBoard(v.b);
          Board.setFollow(v);
        });
      } else if (!m.follow && S.viewOff) { S.viewOff(); S.viewOff = null; Board.setFollow(null); }
    } else if (m.follow) sendView();
    const msgs = [];
    if (S.role === 'student' && m.follow) msgs.push([icon('eye', 16), 'Учитель ведёт показ — доска следует за ним']);
    if (lockedOut) msgs.push([icon('lock', 16), 'Учитель временно запретил рисование']);
    if (S.role === 'teacher' && m.follow) msgs.push([icon('eye', 16), 'Режим показа: ученики видят то же, что и вы', h('button', { class: 'link-btn', onclick: () => DB.update(`sessions/${S.code}/meta`, { follow: false }) }, 'Выключить')]);
    if (S.role === 'teacher' && m.locked) msgs.push([icon('lock', 16), 'Ученикам запрещено рисовать', h('button', { class: 'link-btn', onclick: () => DB.update(`sessions/${S.code}/meta`, { locked: false }) }, 'Разрешить')]);
    R.banner.replaceChildren(...msgs.map(x => h('div', { class: 'ws-banner-item' }, x)));
    R.banner.classList.toggle('hidden', !msgs.length);
    const followLock = S.role === 'student' && !!m.follow;
    if (R.zoom) R.zoom.querySelectorAll('button').forEach(b => { b.disabled = followLock; });
    renderToolbar(); renderBoardSwitch();
    rerenderTab('board');
  }

  function boardList() { return Object.entries(S.boards).map(([id, b]) => Object.assign({ id }, b)).sort((a, b) => (a.order || 0) - (b.order || 0)); }
  function onBoards() {
    const list = boardList();
    if (!list.length) return;
    if (!S.boardId || !S.boards[S.boardId]) switchBoard(list[0].id);
    renderBoardSwitch();
    rerenderTab('board');
  }
  function switchBoard(id) {
    if (!S || !S.boards[id]) return;
    S.boardId = id;
    Board.setBoard(id);
    renderBoardSwitch();
    rerenderTab('board');
    if (S.role === 'teacher' && S.meta.follow) setTimeout(() => sendView(), 60);
  }
  function renderBoardSwitch() {
    if (!R.boardSwitch || !S) return;
    const list = boardList();
    const i = list.findIndex(b => b.id === S.boardId);
    const cur = list[i];
    const lock = S.role === 'student' && S.meta.follow;
    UI.fill(R.boardSwitch,
      h('button', { class: 'icon-btn sm', disabled: lock || i <= 0, 'aria-label': 'Предыдущая доска', html: svg('chevronL', 16), onclick: () => switchBoard(list[i - 1].id) }),
      h('button', { class: 'board-name', disabled: lock, onclick: e => boardsMenu(e.currentTarget) }, h('span', { html: svg('board', 16) }), h('span', null, cur ? cur.name : 'Доска'), h('small', { class: 'muted' }, `${i + 1} / ${list.length}`)),
      h('button', { class: 'icon-btn sm', disabled: lock || i >= list.length - 1, 'aria-label': 'Следующая доска', html: svg('chevronR', 16), onclick: () => switchBoard(list[i + 1].id) }),
      S.role === 'teacher' ? h('button', { class: 'icon-btn sm', title: 'Новая доска', 'aria-label': 'Новая доска', html: svg('plus', 16), onclick: addBoard }) : null);
  }
  function boardsMenu(anchor) {
    const list = boardList();
    menu(anchor, [
      ...list.map(b => ({ label: (b.id === S.boardId ? '• ' : '') + b.name, icon: 'board', onClick: () => switchBoard(b.id) })),
      S.role === 'teacher' ? '-' : null,
      S.role === 'teacher' ? { label: 'Новая доска', icon: 'plus', onClick: addBoard } : null,
      S.role === 'teacher' ? { label: 'Управление досками', icon: 'sliders', onClick: () => openDrawer('board') } : null,
    ], { align: 'left' });
  }
  async function addBoard() {
    const list = boardList();
    const id = 'b' + DB.key();
    const order = (list.length ? Math.max(...list.map(b => b.order || 0)) : 0) + 1;
    const board = { name: 'Доска ' + (list.length + 1), order };
    try {
      await DB.set(`sessions/${S.code}/boards/${id}`, board);
      if (S) {
        if (!S.boards[id]) S.boards[id] = board;
        switchBoard(id);
      }
      toast('Создана новая доска');
    } catch (e) {
      toast('Не удалось создать доску', 'error');
    }
  }

  // ---------------- меню, приглашение, помощь ----------------
  function moreMenu(anchor) {
    const teacher = S.role === 'teacher';
    menu(anchor, [
      teacher ? { label: 'Панель учителя', icon: 'chart', onClick: () => openDrawer('stats') } : null,
      teacher ? { label: 'Тесты', icon: 'quiz', onClick: () => openDrawer('tests') } : null,
      teacher ? { label: S.meta.follow ? 'Выключить режим показа' : 'Режим показа (ученики следуют за вами)', icon: 'eye', onClick: () => DB.update(`sessions/${S.code}/meta`, { follow: !S.meta.follow }) } : null,
      teacher ? { label: S.meta.locked ? 'Разрешить ученикам рисовать' : 'Запретить ученикам рисовать', icon: 'lock', onClick: () => DB.update(`sessions/${S.code}/meta`, { locked: !S.meta.locked }) } : null,
      teacher ? '-' : null,
      { label: 'Пригласить / номер сессии', icon: 'qr', onClick: showInvite },
      { label: 'Скачать доску (PNG)', icon: 'download', onClick: () => Board.exportPNG(`${S.meta.title} — ${S.code}`) },
      { label: document.body.classList.contains('focus-mode') ? 'Выйти из полноэкранного режима' : 'Полноэкранный режим', icon: document.body.classList.contains('focus-mode') ? 'minimize' : 'expand', onClick: toggleFocus },
      teacher ? { label: 'Очистить доску', icon: 'trash', danger: true, onClick: clearBoard } : null,
      '-',
      { label: 'Мои занятия', icon: 'home', onClick: () => { location.hash = '#/lessons'; } },
      { label: 'Выйти из занятия', icon: 'logout', onClick: () => { location.hash = '#/'; } },
    ]);
  }
  async function clearBoard() {
    if (!Board.count()) return toast('Доска уже пуста');
    if (await confirmDialog('Очистить текущую доску у всех участников? Действие можно отменить кнопкой «Отменить».', { ok: 'Очистить', danger: true })) Board.clear();
  }
  function showInvite() {
    modal({ title: 'Добавить участников', body: inviteBlock(S.code), className: 'invite-modal' });
  }
  function updateFsBtn() {
    if (!R.fsBtn) return;
    const on = document.body.classList.contains('focus-mode');
    R.fsBtn.innerHTML = svg(on ? 'minimize' : 'expand', 20);
    const label = on ? 'Выйти из полноэкранного режима' : 'Полноэкранный режим';
    R.fsBtn.title = label;
    R.fsBtn.setAttribute('aria-label', label);
  }
  function toggleFocus() {
    const d = document, on = !d.body.classList.contains('focus-mode');
    d.body.classList.toggle('focus-mode', on);
    updateFsBtn();
    const el = d.documentElement;
    try {
      if (on) { const f = el.requestFullscreen || el.webkitRequestFullscreen; if (f) { const r = f.call(el); if (r && r.catch) r.catch(() => { }); } }
      else if (d.fullscreenElement || d.webkitFullscreenElement) { (d.exitFullscreen || d.webkitExitFullscreen).call(d); }
    } catch (e) { }
    if (on) toast('Полноэкранный режим. Повторное нажатие или Esc — выход', 'info', 2200);
  }
  const onFsChange = () => { if (!document.fullscreenElement && !document.webkitFullscreenElement) { document.body.classList.remove('focus-mode'); updateFsBtn(); } };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);

  function showHelp() {
    const sec = (title, items) => h('section', { class: 'help-sec' }, h('h4', null, title), h('ol', null, items.map(i => h('li', null, i))));
    const keys = [['V', 'Выбрать'], ['H или Пробел', 'Двигать доску'], ['P', 'Рисовать'], ['E', 'Ластик'], ['T', 'Текст'], ['N', 'Заметка'], ['S', 'Фигуры'], ['Ctrl+Z / Ctrl+Shift+Z', 'Отменить / повторить'], ['Delete', 'Удалить выделенное'], ['Ctrl+D', 'Дублировать'], ['Колесо / Ctrl+колесо', 'Масштаб'], ['Shift+0', 'Показать всё']];
    modal({
      title: 'Помощь', wide: true, className: 'help-modal',
      body: h('div', { class: 'help' },
        h('div', { class: 'help-cols' },
          sec('Учителю', [
            'На главной выберите «Учитель», введите имя, фамилию и личный ключ доступа, нажмите «Создать сессию».',
            'Сообщите ученикам 6-значный номер сессии или покажите QR-код (кнопка «Добавить участников»).',
            'Рисуйте и пишите на доске — ученики видят всё сразу. Кнопка «+» внизу слева добавляет новую доску.',
            '«Панель учителя» → «Тесты» → «Создать тест» → «Запустить». Тест сразу откроется у учеников.',
            'Во вкладке «Статистика» видно, кто отвечает, кто сдал, сколько правильных и какие вопросы оказались сложными. Результаты можно скачать в CSV.',
            'Вкладка «Доска»: фон, режим показа (ученики следуют за вашим экраном), запрет рисования, очистка.',
          ]),
          sec('Ученику', [
            'Выберите «Ученик», введите имя, фамилию, класс и номер сессии от учителя.',
            'Пользуйтесь инструментами слева: рисовать, текст, заметки, фигуры, файлы. Удалять можно только свои элементы.',
            'Когда учитель запустит тест, он откроется автоматически. Ответы сохраняются сразу; по окончании времени тест отправится сам.',
            'Тест можно свернуть, чтобы посмотреть на доску, и снова открыть кнопкой внизу экрана.',
          ])),
        h('h4', null, 'Горячие клавиши'),
        h('div', { class: 'keys' }, keys.map(([k, v]) => h('div', { class: 'key-row' }, h('kbd', null, k), h('span', null, v)))),
        h('div', { class: 'help-mode' }, modeNote()),
      ),
    });
  }

  // ---------------- панель учителя ----------------
  function openDrawer(tab) {
    if (!S || S.role !== 'teacher') return;
    S.drawer.open = true; S.drawer.tab = tab;
    R.drawer.classList.add('open');
    root.querySelector('.board-screen').classList.add('drawer-open');
    renderDrawer();
  }
  function closeDrawer() {
    if (!S) return;
    S.drawer.open = false;
    R.drawer.classList.remove('open');
    root.querySelector('.board-screen').classList.remove('drawer-open');
    Quiz.stopStats();
  }
  function rerenderTab(tab) { if (S && S.drawer.open && S.drawer.tab === tab) renderDrawer(); }
  function renderDrawer() {
    if (!S || !S.drawer.open) return;
    const tab = S.drawer.tab, body = R.drawerBody, scroll = body.scrollTop;
    R.tabs.querySelectorAll('button').forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    if (tab !== 'stats') Quiz.stopStats();
    if (tab === 'tests') Quiz.renderTeacherTests(body, S, id => { Quiz.setStatsQuiz(id); openDrawer('stats'); });
    else if (tab === 'stats') Quiz.renderStats(body, S, () => rerenderTab('stats'));
    else if (tab === 'people') renderPeople(body);
    else if (tab === 'board') renderBoardTab(body);
    body.scrollTop = scroll;
  }

  function renderPeople(el) {
    const all = Object.entries(S.participants).filter(([, p]) => !p.kicked).map(([uid, p]) => Object.assign({ uid }, p));
    const students = all.filter(p => p.role !== 'teacher').sort((a, b) => (isOnline(b) - isOnline(a)) || String(a.surname).localeCompare(String(b.surname), 'ru'));
    const on = students.filter(isOnline).length;
    el.replaceChildren(
      h('div', { class: 'kpis two' },
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, 'Онлайн'), h('div', { class: 'kpi-value' }, on), h('div', { class: 'kpi-sub' }, plural(on, 'ученик', 'ученика', 'учеников'))),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, 'Всего подключались'), h('div', { class: 'kpi-value' }, students.length), h('div', { class: 'kpi-sub' }, 'за занятие'))),
      h('div', { class: 'panel-actions' }, h('button', { class: 'btn primary', onclick: showInvite }, icon('userPlus', 18), 'Пригласить')),
      students.length ? h('div', { class: 'people-list' }, students.map(p => {
        const ago = Math.round((DB.now() - (p.lastSeen || 0)) / 60000);
        return h('div', { class: 'person-row' }, avatar(p, 34),
          h('div', { class: 'grow' }, h('div', null, fullName(p)), h('div', { class: 'muted small' }, [p.cls, isOnline(p) ? 'онлайн' : (ago < 1 ? 'только что вышел(а)' : `не в сети ${ago} мин`)].filter(Boolean).join(' · '))),
          h('i', { class: 'dot ' + (isOnline(p) ? 'on' : 'off') }),
          h('button', {
            class: 'icon-btn sm', title: 'Удалить из занятия', 'aria-label': 'Удалить из занятия', html: svg('x', 16), onclick: async () => {
              if (await confirmDialog(`Удалить ${fullName(p)} из занятия?`, { ok: 'Удалить', danger: true })) {
                await DB.update(`sessions/${S.code}/participants/${p.uid}`, { kicked: true, online: false });
                toast(`${fullName(p)} удалён(а) из занятия`);
              }
            }
          }));
      })) : h('div', { class: 'empty' }, icon('users', 32), h('p', null, 'Учеников пока нет'), h('small', null, `Номер сессии: ${fmtCode(S.code)}`)));
  }

  function renderBoardTab(el) {
    const m = S.meta;
    const toggle = (label, sub, val, key) => h('label', { class: 'toggle-row' },
      h('div', null, h('div', null, label), h('div', { class: 'muted small' }, sub)),
      h('input', { type: 'checkbox', class: 'switch', checked: !!val, onchange: e => DB.update(`sessions/${S.code}/meta`, { [key]: e.target.checked }) }));
    el.replaceChildren(
      h('div', { class: 'section-title' }, 'Фон доски'),
      h('div', { class: 'bg-picks' }, BGS.map(([k, l]) => h('button', { class: 'bg-pick bg-' + k + (m.bg === k ? ' on' : ''), onclick: () => DB.update(`sessions/${S.code}/meta`, { bg: k }) }, h('i'), l))),
      h('div', { class: 'section-title' }, 'Управление классом'),
      toggle('Режим показа', 'Ученики видят ту же доску и область, что и вы', m.follow, 'follow'),
      toggle('Запретить ученикам рисовать', 'Ученики могут только смотреть', m.locked, 'locked'),
      h('div', { class: 'section-title' }, 'Доски'),
      h('div', { class: 'boards-list' }, boardList().map((b, i, list) => h('div', { class: 'board-row' + (b.id === S.boardId ? ' cur' : '') },
        h('span', { class: 'muted' }, i + 1),
        h('input', { value: b.name, maxlength: 40, 'aria-label': 'Название доски', onchange: e => { const v = e.target.value.trim(); if (v) DB.update(`sessions/${S.code}/boards/${b.id}`, { name: v }); } }),
        b.id === S.boardId ? h('span', { class: 'chip sm' }, 'открыта') : h('button', { class: 'btn sm', onclick: () => switchBoard(b.id) }, 'Открыть'),
        list.length > 1 ? h('button', {
          class: 'icon-btn sm', title: 'Удалить доску', html: svg('trash', 16), onclick: async () => {
            if (!(await confirmDialog(`Удалить «${b.name}» со всем содержимым?`, { ok: 'Удалить', danger: true }))) return;
            if (b.id === S.boardId) switchBoard(list.find(x => x.id !== b.id).id);
            await DB.remove(`sessions/${S.code}/elements/${b.id}`); await DB.remove(`sessions/${S.code}/boards/${b.id}`);
          }
        }) : null))),
      h('div', { class: 'panel-actions' },
        h('button', { class: 'btn', onclick: addBoard }, icon('plus', 18), 'Новая доска'),
        h('button', { class: 'btn', onclick: () => Board.exportPNG(`${m.title} — ${S.code}`) }, icon('download', 18), 'PNG')),
      h('div', { class: 'panel-actions' }, h('button', { class: 'btn danger-soft block', onclick: clearBoard }, icon('trash', 18), 'Очистить текущую доску')));
  }

  // ---------------- запуск ----------------
  async function boot() {
    root = $('#app');
    root.replaceChildren(h('div', { class: 'boot' }, h('div', { class: 'spinner' }), 'Загрузка…'));
    await DB.init();
    DB.onConnection(c => { connected = c; renderSaved(); });
    Profile.get();
    window.addEventListener('hashchange', route);
    window.addEventListener('pagehide', () => { if (S) DB.update(`sessions/${S.code}/participants/${S.me.uid}`, { online: false, lastSeen: DB.now() }); });
    route();
  }
  boot();
})();
