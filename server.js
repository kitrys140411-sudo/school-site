#!/usr/bin/env node
/*
 * server.js — сервер «Классно» без зависимостей (нужен только Node.js 18+).
 *
 *   node server.js            — сайт + синхронизация для устройств в одной сети (Wi-Fi класса)
 *   node server.js --public   — то же + публичная ссылка через Cloudflare Tunnel (доступ из интернета)
 *
 * Что делает:
 *   • раздаёт файлы сайта;
 *   • хранит данные уроков и рассылает изменения всем участникам по WebSocket (/ws);
 *   • сохраняет данные в data/db.json (курсоры и незавершённые штрихи не сохраняются);
 *   • выполняет «действия при отключении» (участник офлайн, курсор убран).
 *
 * Переменные окружения: PORT (по умолчанию 3000), DATA_DIR (по умолчанию ./data).
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const VERSION = '1.2.0';
const ROOT = __dirname;
const PORT_EXPLICIT = !!process.env.PORT;
const PORT = Number(process.env.PORT) || 3000;
const MAX_PORT_TRIES = 10;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_ARG = process.argv.find(a => a === '--public' || a.startsWith('--public='));
const PUBLIC = !!PUBLIC_ARG;
const PUBLIC_PROVIDER = PUBLIC_ARG && PUBLIC_ARG.includes('=') ? PUBLIC_ARG.split('=')[1] : 'cloudflare';
const AUTO_OPEN = process.argv.includes('--open');
let activePort = PORT;
const MAX_MSG = 8 * 1024 * 1024;          // максимальный размер одного сообщения
const MAX_BUFFERED = 32 * 1024 * 1024;     // медленный клиент отключается, если не успевает принимать
const EPHEMERAL = /^sessions\/[^/]+\/(cursors|live)(\/|$)/;
const SEG = /^[A-Za-z0-9_-]{1,80}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json',
};
const DENY = /^\/(data|bin|node_modules|\.git|\.github)(\/|$)|\/\.[^/]/;

// ======================= хранилище =======================
const segs = p => String(p || '').split('/').filter(Boolean);
let tree = {};
try { tree = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) || {}; } catch (e) { tree = {}; }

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
    for (let i = s.length - 1; i > 0; i--) {   // убираем пустые родительские узлы, как Firebase
      const node = getIn(root, s.slice(0, i));
      if (node && typeof node === 'object' && !Object.keys(node).length) { const parent = getIn(root, s.slice(0, i - 1)); if (parent) delete parent[s[i - 1]]; }
      else break;
    }
  } else n[last] = v;
  return root;
}
function normValue(v) {
  if (v === undefined) return null;
  if (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length) return null;
  return v;
}
function validPath(s) { return s.length >= 1 && s.length <= 10 && (s[0] === 'sessions' || s[0] === 'teachers') && s.every(x => SEG.test(x)); }

let saveTimer = null, dirty = false;
function scheduleSave() { dirty = true; if (!saveTimer) saveTimer = setTimeout(save, 1000); }
function save() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!dirty) return;
  dirty = false;
  const copy = Object.assign({}, tree);
  if (tree.sessions) {
    copy.sessions = {};
    for (const [code, s] of Object.entries(tree.sessions)) copy.sessions[code] = Object.assign({}, s, { cursors: undefined, live: undefined });
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(copy));
    fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
  } catch (e) { console.error('Не удалось сохранить данные:', e.message); }
}

// ======================= рассылка изменений =======================
const clients = new Set();
function overlaps(a, b) { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return true; }

function applyOp(op) {
  const base = segs(op.path);
  let changed = [];
  if (op.op === 'update') {
    if (!op.value || typeof op.value !== 'object') return false;
    const entries = Object.entries(op.value).map(([k, v]) => [base.concat(segs(k)), normValue(v)]);
    if (!validPath(base) || entries.some(([p]) => !validPath(p))) return false;
    for (const [p, v] of entries) { tree = setIn(tree, p, v); changed.push(p); }
  } else if (op.op === 'set' || op.op === 'remove') {
    if (!validPath(base)) return false;
    tree = setIn(tree, base, op.op === 'set' ? normValue(op.value) : null);
    changed = [base];
  } else return false;

  const msg = JSON.stringify({ t: 'op', op: op.op, path: op.path, value: op.op === 'remove' ? null : op.value });
  for (const c of clients) {
    for (const sub of c.subs.values()) {
      if (changed.some(p => overlaps(p, sub))) { c.sendText(msg); break; }
    }
  }
  if (changed.some(p => !EPHEMERAL.test(p.join('/')))) scheduleSave();
  return true;
}

// ======================= WebSocket (RFC 6455) =======================
class Client {
  constructor(socket, ip) {
    this.socket = socket; this.ip = ip;
    this.buf = Buffer.alloc(0); this.frag = []; this.fragLen = 0;
    this.subs = new Map(); this.ondc = []; this.closed = false;
    socket.setNoDelay(true);
    socket.on('data', d => this.onData(d));
    socket.on('close', () => this.onClose());
    socket.on('error', () => this.onClose());
    clients.add(this);
    this.send({ t: 'hello', now: Date.now(), version: VERSION });
  }
  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (!this.closed) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = b[0] & 0x80, opcode = b[0] & 0x0f, masked = b[1] & 0x80;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = b.readUInt32BE(2) * 4294967296 + b.readUInt32BE(6); off = 10; }
      if (len > MAX_MSG) return this.close(1009);
      if (!masked) return this.close(1002);
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) payload[i] = b[off + 4 + i] ^ mask[i & 3];
      this.buf = b.subarray(off + 4 + len);
      if (opcode === 0x8) return this.close(1000);
      if (opcode === 0x9) { this.frame(0xA, payload); continue; }
      if (opcode === 0xA) continue;
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) this.onMessage(payload.toString('utf8'));
        else { this.frag = [payload]; this.fragLen = len; }
      } else if (opcode === 0x0) {
        this.frag.push(payload); this.fragLen += len;
        if (this.fragLen > MAX_MSG) return this.close(1009);
        if (fin) { const m = Buffer.concat(this.frag); this.frag = []; this.fragLen = 0; this.onMessage(m.toString('utf8')); }
      }
    }
  }
  frame(opcode, data) {
    if (this.closed) return;
    const len = data.length;
    let head;
    if (len < 126) head = Buffer.from([0x80 | opcode, len]);
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeUInt32BE(Math.floor(len / 4294967296), 2); head.writeUInt32BE(len >>> 0, 6); }
    this.socket.write(Buffer.concat([head, data]));
    if (this.socket.writableLength > MAX_BUFFERED) { this.socket.destroy(); this.onClose(); }
  }
  sendText(s) { this.frame(0x1, Buffer.from(s, 'utf8')); }
  send(o) { this.sendText(JSON.stringify(o)); }
  close(code) {
    if (this.closed) return;
    try { const p = Buffer.alloc(2); p.writeUInt16BE(code || 1000, 0); this.frame(0x8, p); } catch (e) { }
    this.socket.end();
    this.onClose();
  }
  onClose() {
    if (this.closed) return;
    this.closed = true;
    clients.delete(this);
    for (const op of this.ondc) applyOp(op);
    this.ondc = [];
  }
  onMessage(txt) {
    let m;
    try { m = JSON.parse(txt); } catch (e) { return; }
    switch (m.t) {
      case 'sub': {
        const s = segs(m.path);
        if (!validPath(s)) return this.send({ t: 'snap', id: m.id, path: m.path, value: null });
        this.subs.set(m.id, s);
        this.send({ t: 'snap', id: m.id, path: m.path, value: getIn(tree, s) });
        break;
      }
      case 'unsub': this.subs.delete(m.id); break;
      case 'get': this.send({ t: 'res', rid: m.rid, value: validPath(segs(m.path)) ? getIn(tree, segs(m.path)) : null }); break;
      case 'set': case 'update': case 'remove': {
        const ok = applyOp({ op: m.t, path: m.path, value: m.value });
        this.send({ t: 'ack', rid: m.rid, ok });
        break;
      }
      case 'ondc':
        if (m.op && ['update', 'remove'].includes(m.op.op) && validPath(segs(m.op.path))) {
          if (!this.ondc.some(o => JSON.stringify(o) === JSON.stringify(m.op))) this.ondc.push(m.op);
          if (this.ondc.length > 50) this.ondc.shift();
        }
        break;
      case 'ping': this.send({ t: 'pong', c: m.c, s: Date.now() }); break;
    }
  }
}

// ======================= HTTP =======================
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal) continue;
      const virtual = /vEthernet|WSL|VirtualBox|VMware|Hyper-V|Docker|vbox|Loopback|ZeroTier|Tailscale|Radmin|Hamachi|tap|tun/i.test(name);
      const ip = a.address;
      const rank = /^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 3 : 2;
      out.push({ name, ip, score: (virtual ? 10 : 0) + rank });
    }
  }
  return out.sort((a, b) => a.score - b.score);
}
let publicUrl = null;
let tunnel = null;
let tunnelRunId = 0;
let tunnelTimeout = null;
let tunnelInfo = { state: 'idle', provider: null, message: '', url: null };

function isLocalAdminReq(req) {
  const addr = req.socket && req.socket.remoteAddress || '';
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(addr)) return false;
  if (req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']) return false;
  const host = String(req.headers.host || '');
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
}

function readJsonBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > limit) { reject(new Error('too_large')); req.destroy(); }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extraHeaders));
  res.end(JSON.stringify(data));
}

function serverPayload(req) {
  const lan = lanAddresses();
  return {
    klassno: true,
    version: VERSION,
    port: activePort,
    localUrl: `http://localhost:${activePort}/`,
    publicUrl,
    lan: lan.map(a => `http://${a.ip}:${activePort}/`),
    lanDetailed: lan.map(a => ({ name: a.name, ip: a.ip, url: `http://${a.ip}:${activePort}/` })),
    tunnel: Object.assign({}, tunnelInfo, { url: publicUrl }),
    canControl: isLocalAdminReq(req),
    clients: clients.size,
    sessions: Object.keys(tree.sessions || {}).length,
  };
}

const server = http.createServer(async (req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (p.endsWith('/klassno-server.json')) {
    return sendJson(res, 200, serverPayload(req), { 'Access-Control-Allow-Origin': '*' });
  }
  if (p.endsWith('/api/tunnel/start') && req.method === 'POST') {
    if (!isLocalAdminReq(req)) return sendJson(res, 403, { ok: false, error: 'Управлять туннелем можно только с компьютера, на котором запущен сервер (через localhost).' });
    let body = {};
    try { body = await readJsonBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: 'Некорректный запрос' }); }
    const provider = body.provider === 'ssh' ? 'ssh' : 'cloudflare';
    startTunnel(provider).catch(() => { });
    return sendJson(res, 200, { ok: true, tunnel: Object.assign({}, tunnelInfo, { url: publicUrl }) });
  }
  if (p.endsWith('/api/tunnel/stop') && req.method === 'POST') {
    if (!isLocalAdminReq(req)) return sendJson(res, 403, { ok: false, error: 'Управлять туннелем можно только с компьютера, на котором запущен сервер (через localhost).' });
    stopTunnel(false);
    return sendJson(res, 200, { ok: true, tunnel: Object.assign({}, tunnelInfo, { url: publicUrl }) });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (DENY.test(p)) { res.writeHead(404); return res.end('Not found'); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Не найдено'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!/\/ws$/.test((req.url || '').split('?')[0]) || !key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  new Client(socket, req.socket.remoteAddress);
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    if (!PORT_EXPLICIT && activePort < PORT + MAX_PORT_TRIES) {
      activePort++;
      console.log(`   Порт ${activePort - 1} занят, пробую порт ${activePort}…`);
      server.listen(activePort);
      return;
    }
    console.error(`\n  Порт ${activePort} уже занят. Закройте другой сервер или запустите на другом порту:\n    set PORT=3001 && node server.js\n`);
  } else console.error(e);
  process.exit(1);
});

function openBrowser(url) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    else spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
  } catch (e) { }
}

server.listen(activePort, () => {
  const lan = lanAddresses();
  const line = '─'.repeat(60);
  const localUrl = `http://localhost:${activePort}`;
  console.log(`\n  ${line}\n   Классно — сервер урока запущен (v${VERSION})\n  ${line}`);
  console.log(`   На этом компьютере:   ${localUrl}`);
  if (lan.length) {
    console.log(`   Для учеников (Wi-Fi): http://${lan[0].ip}:${activePort}   ← эту ссылку открывают планшеты`);
    lan.slice(1).forEach(a => console.log(`                         http://${a.ip}:${activePort}   (${a.name})`));
  }
  console.log(`   Данные сохраняются в: ${path.relative(ROOT, DATA_FILE) || DATA_FILE}`);
  console.log(PUBLIC ? `\n   Создаю публичную ссылку (${PUBLIC_PROVIDER})…` : '\n   Нужна ссылка из интернета? Включите её в окне «Сервер» на сайте или запустите start-public.cmd');
  console.log(`   Остановить сервер: Ctrl+C\n  ${line}\n`);
  if (AUTO_OPEN) openBrowser(localUrl);
  if (PUBLIC) startTunnel(PUBLIC_PROVIDER).catch(e => console.error('  Не удалось создать публичную ссылку:', e.message));
});

// ======================= публичная ссылка (Cloudflare Tunnel / SSH) =======================
async function findCloudflared() {
  const local = path.join(ROOT, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (fs.existsSync(local)) return local;
  try { if (spawnSync('cloudflared', ['--version'], { stdio: 'ignore' }).status === 0) return 'cloudflared'; } catch (e) { }
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? '386' : 'amd64';
  let asset;
  if (process.platform === 'win32') asset = `cloudflared-windows-${arch}.exe`;
  else if (process.platform === 'linux') asset = `cloudflared-linux-${arch}`;
  else throw new Error('установите cloudflared вручную: brew install cloudflared');
  tunnelInfo.message = 'Скачиваю cloudflared (один раз, ~50 МБ)…';
  console.log('   ' + tunnelInfo.message);
  const r = await fetch(`https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`);
  if (!r.ok) throw new Error('загрузка cloudflared: HTTP ' + r.status);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, Buffer.from(await r.arrayBuffer()));
  if (process.platform !== 'win32') fs.chmodSync(local, 0o755);
  return local;
}

function stopTunnel(silent) {
  tunnelRunId++;
  clearTimeout(tunnelTimeout); tunnelTimeout = null;
  const proc = tunnel;
  tunnel = null;
  publicUrl = null;
  tunnelInfo = { state: 'idle', provider: null, message: '', url: null };
  if (proc) {
    try { proc.kill(); } catch (e) { }
    if (!silent) console.log('  Публичная ссылка остановлена.');
  }
}

async function startTunnel(provider = 'cloudflare') {
  stopTunnel(true);
  const runId = tunnelRunId;
  tunnelInfo = {
    state: 'starting',
    provider,
    message: provider === 'ssh' ? 'Подключаюсь к SSH-туннелю (localhost.run)…' : 'Запускаю Cloudflare Tunnel…',
    url: null,
  };

  let proc;
  try {
    if (provider === 'ssh') {
      const hasSsh = spawnSync('ssh', ['-V'], { stdio: 'ignore' });
      if (hasSsh.error) throw new Error('утилита ssh не найдена в системе');
      const nullHosts = process.platform === 'win32' ? 'NUL' : '/dev/null';
      proc = spawn('ssh', [
        '-o', 'StrictHostKeyChecking=no',
        '-o', `UserKnownHostsFile=${nullHosts}`,
        '-o', 'BatchMode=yes',
        '-o', 'ServerAliveInterval=30',
        '-o', 'ExitOnForwardFailure=yes',
        '-R', `80:localhost:${activePort}`,
        'nokey@localhost.run',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
    } else {
      const exe = await findCloudflared();
      if (runId !== tunnelRunId) return;
      tunnelInfo.message = 'Подключаюсь к Cloudflare Tunnel…';
      proc = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${activePort}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    }
  } catch (e) {
    if (runId === tunnelRunId) {
      tunnelInfo = { state: 'error', provider, message: e.message || 'Не удалось запустить туннель', url: null };
    }
    throw e;
  }

  if (runId !== tunnelRunId) { try { proc.kill(); } catch (e) { } return; }
  tunnel = proc;

  const timeoutMs = provider === 'ssh' ? 25000 : 35000;
  tunnelTimeout = setTimeout(() => {
    if (runId !== tunnelRunId || publicUrl) return;
    const msg = provider === 'cloudflare'
      ? 'Cloudflare Tunnel не ответил за 35 с. Попробуйте запасной SSH-туннель.'
      : 'SSH-туннель не ответил за 25 с. Проверьте доступ в интернет.';
    try { proc.kill(); } catch (e) { }
    tunnel = null;
    tunnelInfo = { state: 'error', provider, message: msg, url: null };
  }, timeoutMs);

  let tail = '';
  const onData = d => {
    if (runId !== tunnelRunId) return;
    const txt = d.toString();
    tail = (tail + txt).slice(-1200);
    const re = provider === 'ssh'
      ? /https:\/\/(?!admin\.)([a-z0-9-]+\.(?:lhr\.life|localhost\.run))\b/i
      : /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
    const m = re.exec(txt);
    if (m && !publicUrl) {
      clearTimeout(tunnelTimeout); tunnelTimeout = null;
      const found = provider === 'ssh' ? `https://${m[1]}` : m[0];
      publicUrl = found + '/';
      tunnelInfo = { state: 'ready', provider, message: 'Публичная ссылка готова', url: publicUrl };
      const line = '═'.repeat(60);
      console.log(`\n  ${line}\n   ПУБЛИЧНАЯ ССЫЛКА (работает из любой сети, пока открыт сервер):\n\n     ${found}\n\n   Ссылка меняется при каждом запуске. QR-код и приглашение в приложении\n   используют её автоматически.\n  ${line}\n`);
    }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.on('error', e => {
    if (runId !== tunnelRunId) return;
    clearTimeout(tunnelTimeout); tunnelTimeout = null;
    tunnel = null; publicUrl = null;
    tunnelInfo = { state: 'error', provider, message: e.message || 'Ошибка запуска туннеля', url: null };
  });
  proc.on('exit', code => {
    if (runId !== tunnelRunId) return;
    clearTimeout(tunnelTimeout); tunnelTimeout = null;
    const wasReady = !!publicUrl;
    tunnel = null; publicUrl = null;
    if (wasReady) {
      console.log('  Публичная ссылка отключена (код ' + code + ')');
      tunnelInfo = { state: 'idle', provider: null, message: 'Туннель остановлен', url: null };
    } else if (tunnelInfo.state === 'starting') {
      const hint = provider === 'cloudflare'
        ? 'Не удалось запустить Cloudflare Tunnel (код ' + code + '). Попробуйте запасной SSH-туннель.'
        : 'Не удалось запустить SSH-туннель (код ' + code + ').';
      tunnelInfo = { state: 'error', provider, message: hint, url: null };
    }
  });
}

// ======================= завершение =======================
function shutdown() {
  save();
  stopTunnel(true);
  console.log('\n  Сервер остановлен, данные сохранены.');
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
