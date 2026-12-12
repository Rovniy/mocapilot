#!/usr/bin/env node
// Mocapilot local server: serves the built client (app/), keeps projects in data/, forwards requests to the
// Claude API with the key added, and downloads the MediaPipe models on first use.
// Node.js 20+ built-in modules only, so "npm start" works without "npm install". Listens on 127.0.0.1 only.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import process from 'node:process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error('Mocapilot нужен Node.js 20 или новее, сейчас ' + process.version + '. Скачать: https://nodejs.org');
  process.exit(1);
}

// ------------------------------------------------------------------ settings
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_DIR = path.join(ROOT, 'app');
const DATA_DIR = path.resolve(ROOT, option('--data') ?? 'data');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const MODELS_DIR = path.join(ROOT, 'models');
const BASE_PORT = Number(option('--port') ?? process.env.MOCAPILOT_PORT ?? 8790);
const PORT_TRIES = 10;
const OPEN_BROWSER = !args.includes('--no-browser');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const MAX_JSON = 50 * 1024 * 1024;
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;
const CLAUDE_TIMEOUT = 10 * 60 * 1000;

if (!Number.isInteger(BASE_PORT) || BASE_PORT < 1 || BASE_PORT > 65535 - PORT_TRIES) {
  console.error('Неверный порт: ' + BASE_PORT);
  process.exit(1);
}

const MODELS = {
  'pose_landmarker_heavy.task': 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task',
  'pose_landmarker_full.task': 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  'pose_landmarker_lite.task': 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  'hand_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
};
const PREFETCH = ['pose_landmarker_heavy.task', 'hand_landmarker.task'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.task': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.fbx': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};
const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// ------------------------------------------------------------------ helpers
const log = (s) => console.log(new Date().toTimeString().slice(0, 8) + '  ' + s);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function send(res, status, type, body, extra = {}) {
  const buf = typeof body === 'string' ? Buffer.from(body) : body;
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': type, 'Content-Length': buf.length, ...extra });
  res.end(res.req.method === 'HEAD' ? undefined : buf);
}
const json = (res, status, value) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));

const isFile = (p) => fsp.stat(p).then((s) => s.isFile(), () => false);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** rename that rides out short Windows locks (antivirus, a reader that has just closed the file) */
async function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try {
      return await fsp.rename(from, to);
    } catch (e) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await sleep(50 * (i + 1));
    }
  }
}

async function atomicWrite(file, data) {
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, data);
  await renameRetry(tmp, file);
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const text = (await readBody(req, MAX_JSON)).toString('utf8');
  try {
    return { text, value: JSON.parse(text) };
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

/** dir + rel, or null when rel climbs out of dir */
function safeJoin(dir, rel) {
  const full = path.resolve(dir, '.' + path.sep + rel);
  return full.startsWith(dir + path.sep) ? full : null;
}

const isDisconnect = (e) => ['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ERR_STREAM_PREMATURE_CLOSE'].includes(e?.code);

// ------------------------------------------------------------------ files with Range
async function sendFile(req, res, file, type) {
  const { size } = await fsp.stat(file);
  const headers = { ...BASE_HEADERS, 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  let start = 0;
  let end = size - 1;
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec((req.headers.range ?? '').split(',')[0].trim());
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(size - 1, Number(m[2]));
    } else {
      start = Math.max(0, size - Number(m[2]));
    }
    if (start >= size || start > end) {
      res.writeHead(416, { ...BASE_HEADERS, 'Content-Range': 'bytes */' + size });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  headers['Content-Length'] = size ? end - start + 1 : 0;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || !size) return res.end();
  await pipeline(fs.createReadStream(file, { start, end }), res);
}

// ------------------------------------------------------------------ config and key
async function loadConfig() {
  try {
    const v = JSON.parse(await fsp.readFile(CONFIG_FILE, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

async function apiKey() {
  const env = process.env.ANTHROPIC_API_KEY?.trim();
  if (env) return { key: env, source: 'env' };
  const k = (await loadConfig()).apiKey;
  return typeof k === 'string' && k.trim() ? { key: k.trim(), source: 'file' } : null;
}

/** the settings the client sees: never the key itself */
async function configView() {
  const { apiKey: _key, ...rest } = await loadConfig();
  const k = await apiKey();
  const hint = !k ? '' : k.key.length > 12 ? k.key.slice(0, 7) + '…' + k.key.slice(-4) : '…';
  return { ...rest, hasKey: !!k, keySource: k?.source ?? 'none', keyHint: hint };
}

async function saveConfig(incoming) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw new HttpError(400, 'bad config');
  const cfg = await loadConfig();
  for (const [k, v] of Object.entries(incoming)) {
    if (k === 'apiKey') {
      if (typeof v === 'string' && v.trim()) cfg.apiKey = v.trim();
      else delete cfg.apiKey; // an empty key removes it
    } else if (k === 'model' || k === 'poseModel' || k === 'fovDeg') {
      cfg[k] = v;
    }
  }
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await atomicWrite(CONFIG_FILE, JSON.stringify(cfg, null, 2));
}

// ------------------------------------------------------------------ Claude API proxy
async function proxyAnthropic(req, res, sub, search) {
  if (req.method !== 'POST' || sub !== '/v1/messages') {
    return json(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'only /v1/messages is proxied' } });
  }
  const k = await apiKey();
  if (!k) {
    return json(res, 401, {
      type: 'error',
      error: { type: 'authentication_error', message: 'Ключ Claude API не задан. Укажите его в настройках Mocapilot или в переменной ANTHROPIC_API_KEY.' },
    });
  }
  const body = await readBody(req, MAX_JSON);
  const headers = { 'content-type': 'application/json', 'content-length': body.length, 'x-api-key': k.key };
  for (const [name, value] of Object.entries(req.headers)) {
    if ((name.startsWith('anthropic-') && name !== 'anthropic-dangerous-direct-browser-access') || name.startsWith('x-stainless-')) {
      headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  await new Promise((resolve) => {
    const up = https.request({ host: 'api.anthropic.com', port: 443, path: sub + search, method: 'POST', headers });
    up.setTimeout(CLAUDE_TIMEOUT, () => up.destroy(new Error('нет ответа ' + CLAUDE_TIMEOUT / 60000 + ' мин')));
    up.on('response', (r) => {
      const out = { ...BASE_HEADERS, 'Content-Type': r.headers['content-type'] ?? 'application/json' };
      for (const [name, value] of Object.entries(r.headers)) {
        if (name === 'request-id' || name.startsWith('anthropic-') || name === 'retry-after' || name === 'x-should-retry') out[name] = value;
      }
      res.writeHead(r.statusCode ?? 502, out);
      log('Claude API ' + r.statusCode);
      pipeline(r, res).catch(() => res.destroy()).finally(resolve);
    });
    up.on('error', (e) => {
      if (!res.headersSent) {
        json(res, 502, { type: 'error', error: { type: 'api_error', message: 'Нет связи с api.anthropic.com: ' + e.message } });
      } else {
        res.destroy();
      }
      resolve();
    });
    res.on('close', () => {
      if (!res.writableFinished) up.destroy(); // the page went away: drop the request too
    });
    up.end(body);
  });
}

// ------------------------------------------------------------------ MediaPipe models
const downloads = new Map(); // name -> { promise, received, total, error }

function ensureModel(name) {
  const known = downloads.get(name);
  if (known && !known.error) return known.promise;
  const file = path.join(MODELS_DIR, name);
  const state = { promise: null, received: 0, total: 0, error: null };
  state.promise = (async () => {
    if (await isFile(file)) return file;
    log('Скачиваю модель ' + name + ' …');
    const tmp = file + '.part';
    try {
      const r = await fetch(MODELS[name]);
      if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
      state.total = Number(r.headers.get('content-length') ?? 0);
      let quarter = -1;
      await fsp.mkdir(MODELS_DIR, { recursive: true });
      await pipeline(
        Readable.fromWeb(r.body),
        async function* (chunks) {
          for await (const c of chunks) {
            state.received += c.length;
            const q = state.total ? Math.floor((state.received * 4) / state.total) : -1;
            if (q !== quarter && q >= 0) {
              quarter = q;
              log('  ' + name + ': ' + q * 25 + '%');
            }
            yield c;
          }
        },
        fs.createWriteStream(tmp),
      );
      await renameRetry(tmp, file);
      log('Модель готова: ' + name);
      return file;
    } catch (e) {
      state.error = e.message;
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  })();
  state.promise.catch(() => undefined); // callers get the error; the stored copy must not crash the process
  downloads.set(name, state);
  return state.promise;
}

async function modelsView() {
  const out = {};
  for (const name of Object.keys(MODELS)) {
    const d = downloads.get(name);
    const progress = d && d.total ? { received: d.received, total: d.total } : {};
    if (await isFile(path.join(MODELS_DIR, name))) out[name] = { status: 'ready', ...progress };
    else if (d?.error) out[name] = { status: 'error: ' + d.error, ...progress };
    else if (d) out[name] = { status: 'downloading', ...progress };
    else out[name] = { status: 'missing' };
  }
  return out;
}

// ------------------------------------------------------------------ projects
async function listProjects() {
  const entries = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      out.push(JSON.parse(await fsp.readFile(path.join(PROJECTS_DIR, e.name, 'project.json'), 'utf8')));
    } catch {
      // no project.json yet, or a broken one: skip
    }
  }
  return out;
}

async function projectApi(req, res, id, name) {
  if (!ID_RE.test(id)) return json(res, 400, { error: 'bad id' });
  const dir = path.join(PROJECTS_DIR, id);
  if (name === undefined) {
    const pj = path.join(dir, 'project.json');
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!(await isFile(pj))) return json(res, 404, { error: 'no project' });
      return send(res, 200, 'application/json; charset=utf-8', await fsp.readFile(pj));
    }
    if (req.method === 'PUT') {
      const { text } = await readJson(req);
      await fsp.mkdir(dir, { recursive: true });
      await atomicWrite(pj, text);
      return json(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      await fsp.rm(dir, { recursive: true, force: true });
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: 'method not allowed' });
  }

  if (!FILE_RE.test(name) || name.includes('..') || name === 'project.json') return json(res, 400, { error: 'bad file name' });
  const file = path.join(dir, name);
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!(await isFile(file))) return json(res, 404, { error: 'no file' });
    return sendFile(req, res, file, mimeOf(file));
  }
  if (req.method === 'PUT') {
    if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD) return json(res, 413, { error: 'file too large' });
    await fsp.mkdir(dir, { recursive: true });
    const tmp = file + '.part';
    let size = 0;
    try {
      await pipeline(
        req,
        async function* (chunks) {
          for await (const c of chunks) {
            size += c.length;
            if (size > MAX_UPLOAD) throw new HttpError(413, 'file too large');
            yield c;
          }
        },
        fs.createWriteStream(tmp),
      );
      await renameRetry(tmp, file);
    } catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
    return json(res, 200, { ok: true, size });
  }
  if (req.method === 'DELETE') {
    await fsp.rm(file, { force: true });
    return json(res, 200, { ok: true });
  }
  return json(res, 405, { error: 'method not allowed' });
}

// ------------------------------------------------------------------ routing
async function api(req, res, p, search) {
  if (p === '/api/health') return json(res, 200, { ok: true, app: 'mocapilot', version: VERSION, hasKey: !!(await apiKey()) });
  if (p === '/api/config') {
    if (req.method === 'GET') return json(res, 200, await configView());
    if (req.method === 'POST') {
      await saveConfig((await readJson(req)).value);
      return json(res, 200, await configView());
    }
    return json(res, 405, { error: 'method not allowed' });
  }
  if (p === '/api/models') return json(res, 200, await modelsView());
  if (p.startsWith('/api/anthropic/')) return proxyAnthropic(req, res, p.slice('/api/anthropic'.length), search);
  if (p === '/api/projects') {
    if (req.method === 'GET') return json(res, 200, await listProjects());
    return json(res, 405, { error: 'method not allowed' });
  }
  const m = /^\/api\/projects\/([^/]+)(?:\/files\/([^/]+))?$/.exec(p);
  if (m) return projectApi(req, res, m[1], m[2]);
  return json(res, 404, { error: 'unknown endpoint' });
}

async function serveApp(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
  let file = safeJoin(APP_DIR, pathname === '/' ? 'index.html' : pathname.slice(1));
  if (!file || !(await isFile(file))) {
    if (path.extname(pathname)) return json(res, 404, { error: 'not found' });
    file = path.join(APP_DIR, 'index.html'); // client-side routes
  }
  if (!(await isFile(file))) return send(res, 404, 'text/plain; charset=utf-8', 'Сборка клиента не найдена: нет файла app/index.html.');
  return sendFile(req, res, file, mimeOf(file));
}

async function handle(req, res) {
  // only local host names: a page on another site cannot reach us through DNS rebinding
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test((req.headers.host ?? '').toLowerCase())) {
    return json(res, 403, { error: 'forbidden host' });
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return json(res, 400, { error: 'bad path' });
  }
  if (pathname.includes('\0')) return json(res, 400, { error: 'bad path' });

  if (pathname.startsWith('/api/')) {
    // calls that change something carry a custom header, which a cross-site form cannot send
    if (req.method !== 'GET' && req.method !== 'HEAD' && !req.headers['x-mocapilot'] && !req.headers['anthropic-version']) {
      return json(res, 403, { error: 'missing X-Mocapilot header' });
    }
    return api(req, res, pathname, url.search);
  }
  if (pathname.startsWith('/models/')) {
    const name = pathname.slice('/models/'.length);
    if (!Object.hasOwn(MODELS, name)) return json(res, 404, { error: 'unknown model' });
    return sendFile(req, res, await ensureModel(name), 'application/octet-stream');
  }
  return serveApp(req, res, pathname);
}

// ------------------------------------------------------------------ start-up
async function findRunning() {
  for (let p = BASE_PORT; p < BASE_PORT + PORT_TRIES; p++) {
    try {
      const r = await fetch('http://127.0.0.1:' + p + '/api/health', { signal: AbortSignal.timeout(800) });
      if ((await r.json())?.app === 'mocapilot') return p;
    } catch {
      // nothing there, or something else
    }
  }
  return 0;
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.off('listening', onListening);
      reject(e);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

function openBrowser(url) {
  const [cmd, cmdArgs] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore' });
    child.on('error', () => log('Откройте в браузере: ' + url));
    child.unref();
  } catch {
    log('Откройте в браузере: ' + url);
  }
}

console.log('\n  Mocapilot — анимации из видео с телефона\n');

if (!(await isFile(path.join(APP_DIR, 'index.html')))) {
  console.error('  Не найдена сборка клиента (app/index.html). Соберите её: npm install --prefix web && npm run build');
  process.exit(1);
}

const running = await findRunning();
if (running) {
  const url = 'http://127.0.0.1:' + running + '/';
  console.log('  Mocapilot уже запущен: ' + url);
  if (OPEN_BROWSER) openBrowser(url);
  process.exit(0);
}

await fsp.mkdir(PROJECTS_DIR, { recursive: true });
await fsp.mkdir(MODELS_DIR, { recursive: true });

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (isDisconnect(e)) return; // the browser dropped the connection, e.g. a video range request
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) log('Ошибка ' + req.method + ' ' + req.url + ': ' + e.message);
    if (!res.headersSent) json(res, status, { error: e.message });
    else res.destroy();
  });
});
server.requestTimeout = 0; // big video uploads may take longer than the 5-minute default

let port = 0;
for (let p = BASE_PORT; p < BASE_PORT + PORT_TRIES && !port; p++) {
  try {
    await listen(server, p);
    port = p;
  } catch (e) {
    if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
  }
}
if (!port) {
  console.error('  Не удалось занять порт ' + BASE_PORT + '–' + (BASE_PORT + PORT_TRIES - 1) + '.');
  process.exit(1);
}

const url = 'http://127.0.0.1:' + port + '/';
const key = await apiKey();
console.log('  Сервер запущен: ' + url);
const shown = (p) => (path.relative(ROOT, p).startsWith('..') ? p : path.relative(ROOT, p));
console.log('  Данные проектов: ' + shown(PROJECTS_DIR) + '   Модели MediaPipe: ' + shown(MODELS_DIR));
console.log(key?.source === 'env' ? '  Ключ Claude API: из переменной ANTHROPIC_API_KEY' : key ? '  Ключ Claude API: из настроек' : '  Ключ Claude API можно ввести в настройках приложения.');
console.log('  Остановить: Ctrl+C\n');

process.on('SIGINT', () => {
  log('Остановлен.');
  process.exit(0);
});

// the default MediaPipe models are not stored in git: fetch them in the background on first start
(async () => {
  for (const name of PREFETCH) {
    await ensureModel(name).catch((e) => log('Не удалось скачать модель ' + name + ': ' + e.message));
  }
})();

if (OPEN_BROWSER) openBrowser(url);
