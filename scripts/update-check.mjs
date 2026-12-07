'use strict';

/**
 * 更新检查自检：
 *   1. 版本比较的边界用例
 *   2. 用真实 GitHub API 跑一次（仓库还没发版时应返回 none / offline，而不是抛错）
 *   3. 用 jsdom 注入「有新版本」的状态，确认面板上的提示位能正常出现
 *
 * 用法：node scripts/update-check.mjs [http://127.0.0.1:7788]
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM, VirtualConsole } from 'jsdom';

const require = createRequire(import.meta.url);
const { Updater, compareVersions, parseVersion } = require('../src/updater.js');
const { version: CURRENT } = require('../package.json');

const base = process.argv[2] || 'http://127.0.0.1:7788';
const root = path.resolve(import.meta.dirname, '..');

console.log('— 版本比较 —');
const cases = [
  ['1.0.0', '1.0.0', 0],
  ['1.2.0', '1.0.0', 1],
  ['1.0.0', '1.2.0', -1],
  ['v1.10.0', '1.9.9', 1],
  ['2.0.0', '10.0.0', -1],
  ['1.0', '1.0.0', 0],
];
let pass = true;
for (const [a, b, expect] of cases) {
  const got = compareVersions(a, b);
  if (got !== expect) {
    pass = false;
    console.log(`  ✗ ${a} vs ${b} = ${got}，期望 ${expect}`);
  }
}
console.log(`  ${pass ? '✓ 全部通过' : '✗ 有失败'}，示例 v1.2.3 -> ${JSON.stringify(parseVersion('v1.2.3'))}`);

console.log('\n— buildResult 判定 —');
const probe = new Updater({ store: { setMeta() {} }, currentVersion: CURRENT });
for (const tag of ['v1.0.0', 'v1.0.1', 'v1.2.0']) {
  const r = probe.buildResult(tag, 'https://example.com', null, tag);
  console.log(`  ${tag.padEnd(8)} latest=${r.latest.padEnd(6)} hasUpdate=${r.hasUpdate}`);
}

console.log('\n— 真实 GitHub 查询 —');
const store = { setMeta() {}, addError() {} };
const updater = new Updater({ store, currentVersion: CURRENT, logger: { log() {} } });
updater.running = true;
const result = await updater.check();
console.log(
  JSON.stringify(
    { status: result.status, latest: result.latest, hasUpdate: result.hasUpdate, url: result.url, error: result.error || null },
    null,
    2,
  ),
);

console.log('\n— 面板提示位 —');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const vc = new VirtualConsole();
const dom = new JSDOM(html, { url: base + '/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 640 });
window.EventSource = class {
  constructor() { this.l = {}; }
  addEventListener(t, c) { (this.l[t] ||= []).push(c); }
  close() {}
};
window.fetch = async (url, opts) => {
  const res = await fetch(new URL(url, base).toString(), opts);
  if (String(url).includes('/api/state')) {
    const data = await res.clone().json();
    data.meta.update = {
      current: CURRENT,
      latest: '1.2.0',
      hasUpdate: true,
      url: 'https://github.com/CuteLeaf/MaaPetit-StatWeb/releases/tag/v1.2.0',
      status: 'ok',
    };
    return { ok: true, json: async () => data };
  }
  return res;
};
if (window.HTMLDialogElement) {
  window.HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  window.HTMLDialogElement.prototype.close = function close() { this.open = false; };
}
window.eval(appJs);
await new Promise((r) => setTimeout(r, 1500));

const chip = window.document.getElementById('updateChip');
console.log(
  JSON.stringify(
    {
      visible: chip && !chip.classList.contains('hidden'),
      text: chip && chip.textContent.replace(/\s+/g, ' ').trim(),
      href: chip && chip.getAttribute('href'),
      title: chip && chip.title,
    },
    null,
    2,
  ),
);

process.exit(0);
