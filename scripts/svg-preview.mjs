'use strict';

/**
 * 把页面里的 SVG 图表单独光栅化成 PNG，用于在没有浏览器的环境下核对视觉效果。
 * 用法：node scripts/svg-preview.mjs http://127.0.0.1:7892
 */

import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Resvg } from '@resvg/resvg-js';

const base = process.argv[2] || 'http://127.0.0.1:7892';
const theme = process.argv[3] === 'light' ? 'light' : 'dark';
const surface = theme === 'light' ? '#ffffff' : '#0d0f13';
const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'build', 'preview');
fs.mkdirSync(outDir, { recursive: true });

let html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
if (theme === 'light') html = html.replace('data-theme="dark"', 'data-theme="light"');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

const vc = new VirtualConsole();
const dom = new JSDOM(html, { url: base + '/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;

Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 660 });
window.fetch = (url, opts) => fetch(new URL(url, base).toString(), opts);
window.EventSource = class {
  constructor() { this.listeners = {}; }
  addEventListener(t, cb) { (this.listeners[t] ||= []).push(cb); }
  close() {}
};
window.eval(appJs);
await new Promise((r) => setTimeout(r, 1400));

const targets = ['heroTrend', 'chartDaily', 'chartRarity', 'chartFish', 'chartMini'];

for (const id of targets) {
  const el = window.document.getElementById(id);
  const svgEl = el && el.querySelector('svg');
  if (!svgEl) {
    console.log(`skip ${id}: no svg`);
    continue;
  }
  const w = Number(svgEl.getAttribute('width')) || 660;
  const h = Number(svgEl.getAttribute('height')) || 220;
  let svg = svgEl.outerHTML
    .replace(/^<svg/, `<svg xmlns="http://www.w3.org/2000/svg" font-family="Microsoft YaHei, Segoe UI"`);

  // 画一层卡片底色，模拟真实背景
  svg = svg.replace(/(<svg[^>]*>)/, `$1<rect width="${w}" height="${h}" fill="${surface}"/>`);

  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: w * 2 },
    background: surface,
    font: { loadSystemFonts: true, defaultFontFamily: 'Microsoft YaHei' },
  })
    .render()
    .asPng();

  const file = path.join(outDir, `${theme === 'light' ? 'light-' : ''}${id}.png`);
  fs.writeFileSync(file, png);
  console.log(`wrote ${file} (${w}x${h})`);
}

process.exit(0);
