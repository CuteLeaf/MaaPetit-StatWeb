'use strict';

/**
 * 目录选择弹窗的冒烟测试：用 jsdom 打开弹窗，走一遍内置浏览器（盘符 → E:\ → E:\Games）。
 * 用法：node scripts/dir-check.mjs http://127.0.0.1:7892
 */

import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';

const base = process.argv[2] || 'http://127.0.0.1:7892';
const root = path.resolve(import.meta.dirname, '..');

const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push(e.message));

const dom = new JSDOM(html, { url: base + '/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 640 });
window.fetch = (u, o) => fetch(new URL(u, base).toString(), o);
window.EventSource = class { constructor() { this.l = {}; } addEventListener(t, c) { (this.l[t] ||= []).push(c); } close() {} };
if (window.HTMLDialogElement) {
  window.HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  window.HTMLDialogElement.prototype.close = function close() { this.open = false; };
}
window.eval(appJs);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(1200);

const doc = window.document;
const names = () => [...doc.querySelectorAll('#brList .br-item .br-name')].map((n) => n.textContent);

doc.getElementById('btnDir').click();
await sleep(700);
console.log('① 盘符列表：', JSON.stringify(names()), '| 路径栏:', doc.getElementById('brPath').textContent);

// 连续点上一级，直到回到「此电脑」
for (let i = 0; i < 8; i += 1) {
  const p = doc.getElementById('brPath').textContent;
  console.log('   up#' + i + ' 当前=' + p);
  if (p === '此电脑') break;
  doc.getElementById('brUp').click();
  await sleep(650);
  console.log('      之后=' + doc.getElementById('brPath').textContent + ' | ' + doc.getElementById('brList').innerHTML.slice(0, 180).replace(/\s+/g,' '));
}
console.log('② 回到根：', doc.getElementById('brPath').textContent, '| 盘符：', JSON.stringify(names()));

const eItem = [...doc.querySelectorAll('#brList .br-item')].find((i) => i.querySelector('.br-name')?.textContent === 'E:');
if (eItem) {
  eItem.click();
  await sleep(500);
  console.log('③ E://// 前 8 项：', JSON.stringify(names().slice(0, 8)), '| 输入框:', doc.getElementById('dirInput').value);
}

const gamesItem = [...doc.querySelectorAll('#brList .br-item')].find((i) => i.querySelector('.br-name')?.textContent === 'Games');
if (gamesItem) {
  gamesItem.click();
  await sleep(500);
  const list = [...doc.querySelectorAll('#brList .br-item')];
  console.log('④ E:////Games：', JSON.stringify(names().slice(0, 6)));
  console.log('   MaaPetit 标记：', JSON.stringify(list.filter((i) => i.classList.contains('hit')).map((i) => i.querySelector('.br-name').textContent)));
}

const mp = [...doc.querySelectorAll('#brList .br-item')].find((i) => i.querySelector('.br-name')?.textContent === 'MaaPetit');
if (mp) {
  mp.click();
  await sleep(500);
  const list = [...doc.querySelectorAll('#brList .br-item')];
  console.log('⑤ E:////Games////MaaPetit：', JSON.stringify(names()));
  console.log('   MaaPetit 标记：', JSON.stringify(list.filter((i) => i.classList.contains('hit')).map((i) => i.querySelector('.br-name').textContent)));
}

console.log('错误：', errors.length ? errors : '无');
process.exit(0);
