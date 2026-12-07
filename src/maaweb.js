'use strict';

/**
 * MaaPetit（MXU）自带的 WebUI：读它的设置，找到真正的访问地址。
 *
 * 注意：配置里的 webServerPort 只是「期望端口」，如果该端口被占用，
 * MXU 启动时会顺延（实测配置写 12701、实际监听 12703），
 * 所以这里以配置端口为起点向后探测，找出真正在提供 HTTP 的那个端口。
 */

const path = require('node:path');
const http = require('node:http');
const { readJson } = require('./utils');

const PORT_SPAN = 12;
const CACHE_MS = 20 * 1000;

let cache = { at: 0, key: '', value: null };

function readWebSettings(root) {
  const json = readJson(path.join(root, 'config', 'mxu-MaaPetit.json'), null);
  if (!json || !json.settings) return { enabled: false, port: null };
  const port = Number(json.settings.webServerPort);
  return {
    enabled: json.settings.webServerEnabled === true,
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : null,
  };
}

function probeHttp(port, timeout = 450) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout }, (res) => {
      res.resume();
      done(true);
    });
    req.on('timeout', () => {
      req.destroy();
      done(false);
    });
    req.on('error', () => done(false));
  });
}

/** 从 base 起向后探测，返回最小的可用端口 */
async function resolveWebPort(base) {
  const ports = [];
  for (let i = 0; i <= PORT_SPAN; i += 1) ports.push(base + i);
  const results = await Promise.all(ports.map(async (port) => ({ port, ok: await probeHttp(port) })));
  const hits = results
    .filter((r) => r.ok)
    .map((r) => r.port)
    .sort((a, b) => a - b);
  return hits.length ? hits[0] : null;
}

/**
 * @returns {Promise<{enabled:boolean, port:number|null, actualPort:number|null, reachable:boolean}>}
 */
async function getMaaWeb(root) {
  const key = root || '';
  if (cache.value && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.value;

  const s = readWebSettings(root);
  let result = { enabled: false, port: s.port, actualPort: null, reachable: false };

  if (s.enabled && s.port) {
    const actual = await resolveWebPort(s.port);
    result = { enabled: true, port: s.port, actualPort: actual, reachable: !!actual };
  }

  cache = { at: Date.now(), key, value: result };
  return result;
}

module.exports = { getMaaWeb };
