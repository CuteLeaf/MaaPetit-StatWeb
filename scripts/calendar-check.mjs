'use strict';

/** 月历与月份筛选的冒烟测试 */
import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const base = process.argv[2] || 'http://127.0.0.1:7903';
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

const d = () => w.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await sleep(1400);
  console.log('① 月份标签:', d().getElementById('monthLabel').textContent);

  d().getElementById('btnCalendar').click();
  const cells = [...d().querySelectorAll('.cal-day.has')];
  console.log('② 日历有数据的格子:', cells.length, '|', cells.map((c) => `${c.dataset.date}=${c.querySelector('.cd-val').textContent}`).join(', '));
  const todayCell = d().querySelector('.cal-day.today');
  console.log('   今天:', todayCell && todayCell.dataset.date, '| 月份按钮文案:', d().getElementById('btnCalendar').textContent);

  if (cells.length) {
    cells[0].click();
    await sleep(350);
    console.log('③ 点某天 →', d().getElementById('rangeNote').textContent);
    console.log('   选中格:', d().querySelector('.cal-day.active') && d().querySelector('.cal-day.active').dataset.date);
    console.log('   趋势标题:', d().getElementById('ovTrendLabel').textContent);
  }

  d().getElementById('monthLabel').click();
  await sleep(350);
  console.log('④ 点月份 →', d().getElementById('rangeNote').textContent);
  console.log('   趋势标题:', d().getElementById('ovTrendLabel').textContent);
  console.log('   概览大数:', d().getElementById('bigCatches').textContent.trim());

  d().querySelector('#rangeSeg button[data-range="today"]').click();
  await sleep(350);
  console.log('⑤ 回到今日 →', d().getElementById('rangeNote').textContent);

  process.exit(0);
})();
