'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { APP_DIR } = require('./config');
const { isLoopback, statSafe } = require('./utils');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const ASSET_NAMES = ['index.html', 'app.js', 'style.css'];

let seaApi = null;
try {
  seaApi = require('node:sea');
} catch {
  seaApi = null;
}

function seaAsset(name) {
  if (!seaApi || typeof seaApi.isSea !== 'function' || !seaApi.isSea()) return null;
  try {
    return seaApi.getAsset(name, 'utf8');
  } catch {
    return null;
  }
}

/** 静态资源：开发时读 public 目录，打包后读内嵌资源 */
function loadAsset(name) {
  const disk = path.join(APP_DIR, 'public', name);
  const st = statSafe(disk);
  if (st && st.isFile()) {
    try {
      return fs.readFileSync(disk);
    } catch {
      /* fall through */
    }
  }
  const embedded = seaAsset(name);
  if (embedded !== null) return Buffer.from(embedded, 'utf8');
  return null;
}

function sendJson(res, code, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error(`JSON 解析失败：${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {object} app 控制器，需要提供 store / switchDirectory / pickDirectory / rescan / browse / localInfo
 */
function createHttpServer(app) {
  const clients = new Set();
  const MAX_CLIENTS = 40;

  app.store.on('change', (kinds) => {
    if (clients.size === 0) return;
    const payload = `event: update\ndata: ${JSON.stringify({ kinds, at: Date.now() })}\n\n`;
    for (const res of clients) {
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  });

  setInterval(() => {
    for (const res of clients) {
      try {
        res.write(': ping\n\n');
      } catch {
        clients.delete(res);
      }
    }
  }, 25000).unref();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);
    const local = isLoopback(req.socket.remoteAddress);

    try {
      // ---------- 静态资源 ----------
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const buf = loadAsset('index.html');
        if (!buf) return sendJson(res, 500, { ok: false, error: '缺少 index.html 资源' });
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        return res.end(buf);
      }

      if (req.method === 'GET' && (pathname === '/app.js' || pathname === '/style.css')) {
        const name = pathname.slice(1);
        const buf = loadAsset(name);
        if (!buf) return sendJson(res, 404, { ok: false, error: '资源不存在' });
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(name)] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        return res.end(buf);
      }

      // ---------- 只读 API ----------
      if (req.method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, { ok: true, ...app.store.snapshot(), server: app.localInfo() });
      }

      if (req.method === 'GET' && pathname === '/api/stream') {
        if (clients.size >= MAX_CLIENTS) {
          return sendJson(res, 503, { ok: false, error: '连接数已满' });
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 3000\n\n');
        res.write(`event: snapshot\ndata: ${JSON.stringify({ ...app.store.snapshot(), server: app.localInfo() })}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return undefined;
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          uptimeSec: Math.round(process.uptime()),
          root: app.store.meta.root,
          clients: clients.size,
        });
      }

      // ---------- 只允许本机调用的操作 ----------
      if (req.method === 'POST' && pathname === '/api/dir') {
        if (!local) return sendJson(res, 403, { ok: false, error: '仅允许在运行本程序的电脑上切换目录' });
        const body = await readBody(req);
        const result = await app.switchDirectory(body.dir);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/pick-dir') {
        if (!local) return sendJson(res, 403, { ok: false, error: '仅允许本机操作' });
        const result = await app.pickDirectory();
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/account') {
        if (!local) return sendJson(res, 403, { ok: false, error: '仅允许在运行本程序的电脑上切换账号' });
        const body = await readBody(req);
        const result = await app.switchAccount(body.name || body.account || body.key);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/rescan') {
        if (!local) return sendJson(res, 403, { ok: false, error: '仅允许本机操作' });
        const result = await app.rescan();
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/browse') {
        if (!local) return sendJson(res, 403, { ok: false, error: '仅允许本机浏览目录' });
        return sendJson(res, 200, app.browse(url.searchParams.get('path') || ''));
      }


      if (req.method === 'POST' && pathname === '/api/errors/clear') {
        if (!local) return sendJson(res, 403, { ok: false, error: '仅允许本机操作' });
        app.store.clearErrors();
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { ok: false, error: `未知接口 ${pathname}` });
    } catch (err) {
      app.store.addError(err.message, 'http');
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  });

  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  return server;
}

module.exports = { createHttpServer, loadAsset, ASSET_NAMES, MIME };
