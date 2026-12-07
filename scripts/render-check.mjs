'use strict';

/**
 * 渲染冒烟测试：用 jsdom 加载真实 index.html + app.js，指向正在运行的服务，
 * 校验结构、数据填充与运行时错误。
 * 用法：node scripts/render-check.mjs http://127.0.0.1:7892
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
vc.on('jsdomError', (e) => errors.push(`jsdomError: ${e.message}`));
vc.on('error', (...args) => errors.push(`console.error: ${args.join(' ')}`));

const dom = new JSDOM(html, {
  url: base + '/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
  virtualConsole: vc,
});

const { window } = dom;

Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 640 });
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { get: () => 220 });

window.fetch = (url, opts) => fetch(new URL(url, base).toString(), opts);
window.EventSource = class {
  constructor() {
    this.listeners = {};
    setTimeout(() => this.emit('open', {}), 10);
  }
  addEventListener(type, cb) {
    (this.listeners[type] ||= []).push(cb);
  }
  emit(type, ev) {
    for (const cb of this.listeners[type] || []) cb(ev);
  }
  close() {}
};

if (window.HTMLDialogElement) {
  window.HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  window.HTMLDialogElement.prototype.close = function close() { this.open = false; };
}

window.eval(appJs);
await new Promise((r) => setTimeout(r, 1300));

const doc = window.document;
const q = (sel) => doc.querySelector(sel);
const chartInfo = (id) => ({
  id,
  svg: !!q(`#${id} svg`),
  empty: !!q(`#${id} .chart-empty`),
  bytes: (q(`#${id}`)?.innerHTML || '').length,
});

const report = {
  dashboardVisible: !q('#dashboard').classList.contains('hidden'),
  emptyHidden: q('#emptyState').classList.contains('hidden'),
  bigNumber: q('#bigCatches')?.textContent.trim(),
  ovMeta: q('#ovMeta')?.textContent.replace(/\s+/g, ' ').trim(),
  stats: [...doc.querySelectorAll('.stat')].map((s) => ({
    v: s.querySelector('.v')?.textContent.trim(),
    k: s.querySelector('.k')?.textContent.trim(),
    s: s.querySelector('.s')?.textContent.trim(),
  })),
  charts: ['heroTrend', 'chartDaily', 'chartRarity', 'chartFish', 'chartMini'].map(chartInfo),
  miniTitle: q('#miniTitle')?.textContent,
  miniFoot: q('#miniFoot')?.textContent.replace(/\s+/g, ' ').trim(),
  sessionRows: doc.querySelectorAll('#sessionTable tbody tr').length,
  firstSession: q('#sessionTable tbody tr')?.textContent.replace(/\s+/g, ' ').trim(),
  eventItems: doc.querySelectorAll('#eventList .tl-item').length,
  firstEvent: q('#eventList .tl-item')?.textContent.replace(/\s+/g, ' ').trim(),
  alerts: doc.querySelectorAll('.alert').length,
  dirChip: q('#dirValue')?.textContent,
  footer: q('#footMeta')?.textContent,
  brandSub: q('#brandSub')?.textContent,
  lanUrl: q('#urlLan')?.textContent,
  errors,
};

console.log(JSON.stringify(report, null, 2));

// 检查 SVG 中是否有 NaN / undefined，这类问题会直接导致图形错乱
const allSvg = ['heroTrend', 'chartDaily', 'chartRarity', 'chartFish', 'chartMini']
  .map((id) => q(`#${id}`)?.innerHTML || '')
  .join('');
console.log('\nNaN/undefined in SVG:', /NaN|undefined/.test(allSvg) ? 'FOUND ⚠' : 'none');

// 切到「耗时」视图再验证一次
const perfBtn = doc.querySelector('#miniSeg button[data-view="perf"]');
if (perfBtn) {
  perfBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));
  console.log('perf view:', JSON.stringify({ title: q('#miniTitle')?.textContent, foot: q('#miniFoot')?.textContent.replace(/\s+/g, ' ').trim(), svg: !!q('#chartMini svg') }));
}


// 区间切换验证：今日 -> 全部
const allBtn = doc.querySelector('#rangeSeg button[data-range="all"]');
if (allBtn) {
  allBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 400));
  console.log('切换全部后：', JSON.stringify({
    big: q('#bigCatches')?.textContent.trim(),
    rangeNote: q('#rangeNote')?.textContent,
    dailyTitle: q('#dailyTitle')?.textContent,
    fishNote: q('#fishNote')?.textContent,
    fishSvgBytes: (q('#chartFish')?.innerHTML || '').length,
    sessionRows: doc.querySelectorAll('#sessionTable tbody tr').length,
    activeBtn: doc.querySelector('#rangeSeg button.active')?.dataset.range,
  }));
}

process.exit(0);
