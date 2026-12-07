'use strict';

/** 会话行展开详情的冒烟测试 */
import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const base = process.argv[2] || 'http://127.0.0.1:7788';
const dom = new JSDOM(fs.readFileSync('public/index.html', 'utf8'), {
  url: base + '/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
  virtualConsole: new VirtualConsole(),
});
const w = dom.window;
Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get: () => 640 });
w.fetch = (u, o) => fetch(new URL(u, base).toString(), o);
w.EventSource = class {
  constructor() { this.l = {}; }
  addEventListener(t, c) { (this.l[t] ||= []).push(c); }
  close() {}
};
w.eval(fs.readFileSync('public/app.js', 'utf8'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await sleep(1500);
const d = w.document;
const mainRows = [...d.querySelectorAll('#sessionTable tr.sess-row')];
const details = [...d.querySelectorAll('#sessionTable tr.sess-detail')];
console.log('主行:', mainRows.length, '| 详情行:', details.length, '| 初始全部隐藏:', details.every((t) => t.classList.contains('hidden')));

const first = mainRows[0];
console.log('第一行:', first.textContent.replace(/\s+/g, ' ').trim());

first.click();
await sleep(120);
const det = first.nextElementSibling;
console.log('展开后 hidden:', det.classList.contains('hidden'), '| 行 open:', first.classList.contains('open'));

const text = (sel) => det.querySelector(sel)?.textContent.replace(/\s+/g, ' ').trim();
console.log('时间范围:', text('.sd-range'));
console.log('模式:', text('.sd-mode'));
console.log('主信息:', text('.sd-main'));
console.log('停止原因:', text('.sd-stop') || '(无)');
console.log('副信息:', det.querySelector('.sd-line.sub')?.textContent.replace(/\s+/g, ' ').trim());
const tags = [...det.querySelectorAll('.sf-tag')];
console.log('鱼种标签:', tags.length, '| 前 4:', tags.slice(0, 4).map((t) => t.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
console.log('稀有度带色:', tags.filter((t) => /gold|purple/.test(t.className)).map((t) => t.textContent.trim()).slice(0, 3).join(' | ') || '(本场无)');

first.click();
await sleep(120);
console.log('再点收起:', det.classList.contains('hidden'));

process.exit(0);
