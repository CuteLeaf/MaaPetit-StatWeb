'use strict';

/* ------------------------------------------------------------------
 * MaaPetit 数据看板 · 前端
 * 图表全部用原生 SVG 绘制，不依赖任何外部资源，断网可用。
 * ------------------------------------------------------------------ */

const state = {
  data: null,
  server: null,
  connected: false,
  everConnected: false,
  refreshing: false,
  pending: false,
  lastFetchAt: null,
  miniView: 'eff',
  brPath: '',
  brParent: null,
  range: (() => {
    try {
      const saved = localStorage.getItem('maapetit-range-v2') || '';
      if (saved === 'today' || saved === 'week' || saved === 'all') return saved;
      if (/^(day|month):\d{4}-\d{2}(-\d{2})?$/.test(saved)) return saved;
      return 'all';
    } catch {
      return 'all';
    }
  })(),
  calOpen: false,
  calMonth: null,
  openSessions: new Set(),
};

/** 当前区间视图（today / week / all） */
function currentScope() {
  const f = state.data && state.data.fishing;
  if (!f || !f.scopes) return null;
  return f.scopes[state.range] || f.scopes.today || null;
}

const $ = (id) => document.getElementById(id);

/* 图表配色：随主题切换，切换后重绘所有 SVG */
const PALETTE = {
  dark: {
    mint: '#6ee7cf',
    mintDim: '#3fa9b8',
    gold: '#f2c14e',
    purple: '#a78bfa',
    blue: '#60a5fa',
    coral: '#f87171',
    text: '#ecedf0',
    text2: '#aab2bd',
    text3: '#6b7280',
    grid: 'rgba(255,255,255,0.055)',
    track: 'rgba(255,255,255,0.035)',
  },
  light: {
    mint: '#0d9488',
    mintDim: '#0d9488',
    gold: '#b45309',
    purple: '#7c3aed',
    blue: '#2563eb',
    coral: '#dc2626',
    text: '#101828',
    text2: '#5b6472',
    text3: '#8a93a6',
    grid: 'rgba(15,23,42,0.075)',
    track: 'rgba(15,23,42,0.045)',
  },
};

let C = PALETTE.dark;
let RARITY = {};

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function syncPalette() {
  C = PALETTE[currentTheme()];
  RARITY = {
    radiant: { color: 'url(#radiantGrad)', label: '焕彩', rainbow: true },
    gold: { color: C.gold, label: '金色' },
    purple: { color: C.purple, label: '紫色' },
    normal: { color: C.mintDim, label: '普通' },
  };
}

/* ---------------- 基础工具 ---------------- */

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fmt = (n) => (Number(n) || 0).toLocaleString('zh-CN');

function pct(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return `${Number(n).toFixed(digits)}%`;
}

/** 收起状态只露首尾、中间打码：100108781 -> 100***781 */
function maskUid(uid) {
  const s = String(uid || '').trim();
  if (!s) return '—';
  if (s.length <= 6) return s;
  const mid = s.length - 6;
  return `${s.slice(0, 3)}${'*'.repeat(Math.max(1, Math.min(3, mid)))}${s.slice(-3)}`;
}

function closeAccountMenu() {
  const menu = $('accountMenu');
  const btn = $('accountBtn');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

/** 占比很小时（如焕彩 1/5218）四舍五入会变成 0.0%，这里改显示「<0.1%」，避免误读成没有 */
function pctSmall(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  const unit = 10 ** -digits;
  if (v > 0 && v < unit / 2) return `<${Number(unit).toFixed(digits)}%`;
  return `${v.toFixed(digits)}%`;
}

function num1(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return Number(n).toFixed(1);
}

function duration(secs, short = false) {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  if (s < 60) return `${s} 秒`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  if (h === 0) return `${m} 分`;
  return m > 0 ? (short ? `${h}h${m}m` : `${h} 小时 ${m} 分`) : `${h} 小时`;
}

function hhmm(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function hhmmShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function timeAgo(ts) {
  if (!ts) return '—';
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 6000) return '刚刚';
  if (diff < 60000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / 86400000)} 天前`;
}

function niceMax(v) {
  if (!Number.isFinite(v) || v <= 0) return 10;
  if (v <= 5) return 5;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / exp;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return step * exp;
}

const svgOpen = (w, h) => `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" role="img">`;

const emptyChart = (text) =>
  `<div class="chart-empty">${esc(text)}</div>`;

const measure = (el, fallback) => (el && el.clientWidth > 140 ? el.clientWidth : fallback);

function setHtml(el, html) {
  if (!el || el.__html === html) return;
  el.__html = html;
  el.innerHTML = html;
}

/* ---------------- 图表 ---------------- */

/** 概览区趋势：无轴面积线 */
function heroTrend(el, days) {
  const val = (days || []).map((d) => d.catches || 0);
  if (val.length < 1) return emptyChart('等待数据');
  const W = measure(el, 620);
  const H = 112;
  const pad = { l: 2, r: 6, t: 26, b: 18 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(1, ...val);
  const stepX = val.length > 1 ? iw / (val.length - 1) : 0;
  const x = (i) => pad.l + stepX * i;
  const y = (v) => pad.t + ih - (v / max) * ih;

  const line = val.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(val.length - 1).toFixed(1)},${pad.t + ih} L${pad.l},${pad.t + ih} Z`;
  const peakIdx = val.indexOf(max);
  const lastIdx = val.length - 1;
  const isRightEdge = x(peakIdx) > W - 34;
  const labelX = isRightEdge ? W - 2 : Math.max(16, x(peakIdx));
  const anchor = isRightEdge ? 'end' : 'middle';

  return `${svgOpen(W, H)}
    <defs><linearGradient id="heroGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${C.mint}" stop-opacity="0.2"/>
      <stop offset="70%" stop-color="${C.mint}" stop-opacity="0.03"/>
      <stop offset="100%" stop-color="${C.mint}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${area}" fill="url(#heroGrad)"/>
    <path d="${line}" fill="none" stroke="${C.mint}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(peakIdx).toFixed(1)}" cy="${y(max).toFixed(1)}" r="2.6" fill="${C.mint}"/>
    <text x="${labelX}" y="${(y(max) - 8).toFixed(1)}" text-anchor="${anchor}"
      fill="${C.mint}" font-size="10.5" font-weight="600">${fmt(max)}</text>
    <circle cx="${x(lastIdx).toFixed(1)}" cy="${y(val[lastIdx]).toFixed(1)}" r="3" fill="${C.mint}" opacity="0.95"/>
    <text x="0" y="${H - 4}" fill="${C.text3}" font-size="9.5">${esc(days[0].label)}</text>
    <text x="${W}" y="${H - 4}" text-anchor="end" fill="${C.text3}" font-size="9.5">${esc(days[lastIdx].label)}</text>
  </svg>`;
}

/** 区间渔获：堆叠柱（今日按场次，其余按天） */
function dailyChart(el, series, opts = {}) {
  const list = series || [];
  if (list.length === 0) return emptyChart(opts.emptyText || '该区间还没有渔获');

  // 柱子太多时只保留最近 16 根，避免挤成一片
  const data = list.length > 16 ? list.slice(-16) : list;
  const W = measure(el, 660);
  // 容器在 flex 布局里会被左侧同高的「稀有度」面板撑开，按实际可用高度铺满，避免底部留白
  const boxH = el && el.clientHeight ? el.clientHeight : 0;
  const H = Math.max(200, Math.min(560, boxH));
  const pad = { l: 34, r: 8, t: 14, b: 20 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = niceMax(Math.max(...data.map((d) => d.catches || 0)));
  const slot = iw / data.length;
  const barW = Math.max(8, Math.min(44, slot * 0.46));
  const y = (v) => pad.t + ih - (v / max) * ih;

  let grid = '';
  for (let i = 0; i <= 4; i += 1) {
    const v = (max / 4) * i;
    const yy = y(v);
    grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="${C.grid}"/>`;
    grid += `<text x="${pad.l - 7}" y="${(yy + 3.4).toFixed(1)}" text-anchor="end" fill="${C.text3}" font-size="9.5">${Math.round(v)}</text>`;
  }

  let bars = '';
  const labelStep = data.length > 9 ? Math.ceil(data.length / 9) : 1;
  data.forEach((d, i) => {
    const cx = pad.l + slot * i + slot / 2;
    const x = cx - barW / 2;
    const normal = Math.max(0, (d.catches || 0) - (d.gold || 0) - (d.purple || 0) - (d.radiant || 0));
    const segs = [
      { v: normal, c: RARITY.normal.color },
      { v: d.radiant || 0, c: RARITY.radiant.color },
      { v: d.purple || 0, c: RARITY.purple.color },
      { v: d.gold || 0, c: RARITY.gold.color },
    ];
    let acc = 0;
    let rects = '';
    segs.forEach((s, si) => {
      if (s.v <= 0) return;
      const h = (s.v / max) * ih;
      const yy = pad.t + ih - acc - h;
      const isTop = si === segs.length - 1 || segs.slice(si + 1).every((t) => t.v <= 0);
      rects += `<rect x="${x.toFixed(1)}" y="${(yy + (acc > 0 ? 1 : 0)).toFixed(1)}" width="${barW.toFixed(1)}"
        height="${Math.max(2, h - (acc > 0 ? 1 : 0)).toFixed(1)}" fill="${s.c}"
        opacity="${s.c === RARITY.normal.color ? 0.78 : 0.95}" rx="${isTop ? 2 : 0}"/>`;
      acc += h;
    });
    const tip = `${d.full || d.label} · 钓获 ${d.catches}（普通 ${normal} / 焕彩 ${d.radiant || 0} / 紫 ${d.purple || 0} / 金 ${d.gold || 0}）\n抛竿 ${d.casts} · ${duration(d.durationSecs)}${d.perHour ? ` · ${num1(d.perHour)} 条/时` : ''}`;
    bars += `<g><title>${esc(tip)}</title>${rects}
      <rect x="${(cx - slot / 2).toFixed(1)}" y="${pad.t}" width="${slot.toFixed(1)}" height="${ih}" fill="transparent"/></g>`;
    if (i % labelStep === 0 || i === data.length - 1) {
      bars += `<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="${C.text3}" font-size="9.5">${esc(d.label)}</text>`;
    }
  });

  return `${svgOpen(W, H)}${grid}${bars}</svg>`;
}

/** 稀有度：细环形 */
function rarityChart(el, rarity, total) {
  const items = (rarity || []).filter((r) => r.count > 0);
  if (!items.length) return emptyChart('暂无数据');
  const W = measure(el, 320);
  const H = 148;
  const cx = W / 2;
  const cy = 72;
  const r = 48;
  const sw = 10;
  const Cc = 2 * Math.PI * r;
  const sum = items.reduce((a, b) => a + b.count, 0) || 1;
  let offset = 0;
  let arcs = '';
  items.forEach((it) => {
    const rawLen = (it.count / sum) * Cc;
    const gap = items.length > 1 ? 3 : 0;
    // 极小占比（如万分之一的金色）也给一段可见的最小弧，避免"看不见"
    const drawLen = Math.max(rawLen - gap, 12);
    arcs += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${(RARITY[it.key] || {}).color || C.mint}"
      stroke-width="${sw}" stroke-dasharray="${drawLen.toFixed(2)} ${(Cc - drawLen).toFixed(2)}"
      stroke-dashoffset="${(-offset).toFixed(2)}" stroke-linecap="round" transform="rotate(-90 ${cx} ${cy})" opacity="0.92">
      <title>${esc(it.label)} ${fmt(it.count)} 条（${pctSmall((it.count / sum) * 100)}）</title></circle>`;
    offset += drawLen;
  });

  const legend = items
    .map((it) => {
      const meta = RARITY[it.key] || {};
      const swatch = meta.rainbow ? '<i class="lg-rainbow"></i>' : `<i style="background:${meta.color || C.mint}"></i>`;
      return `<div class="lg">
        ${swatch}
        <span>${esc(it.label)}</span>
        <b>${fmt(it.count)}</b>
        <em>${pctSmall((it.count / sum) * 100)}</em>
      </div>`;
    })
    .join('');

  const defs = `<defs><linearGradient id="radiantGrad" x1="0%" y1="0%" x2="100%" y2="100%">
    <stop offset="0%" stop-color="#ff5f6d"/>
    <stop offset="25%" stop-color="#ffc371"/>
    <stop offset="50%" stop-color="#6ee7cf"/>
    <stop offset="75%" stop-color="#60a5fa"/>
    <stop offset="100%" stop-color="#c084fc"/>
  </linearGradient></defs>`;

  return `${svgOpen(W, H)}
    ${defs}${arcs}
    <text x="${cx}" y="${cy - 1}" text-anchor="middle" fill="${C.text}" font-size="19" font-weight="640" letter-spacing="-0.5">${fmt(total)}</text>
    <text x="${cx}" y="${cy + 15}" text-anchor="middle" fill="${C.text3}" font-size="9.5">累计钓获</text>
  </svg><div class="legend">${legend}</div>`;
}

/** 鱼种排行：标签形式，按次数降序 */
function fishTags(fish, unidCount) {
  const items = fish || [];
  if (!items.length && !unidCount) return emptyChart('该区间还没有鱼种记录');

  const tags = items
    .map((f) => {
      const rarity = f.rarity || 'normal';
      const meta = RARITY[rarity] || RARITY.normal;
      const bits = [`${f.name} · ${fmt(f.count)} 条（${meta.label}`];
      if (f.share) bits.push(` · ${f.share}%`);
      bits.push('）');
      if (f.radiantCount) bits.push(` · 焕彩 ${fmt(f.radiantCount)} 条`);
      if (f.lastCaughtAt) bits.push(` · 最近 ${hhmm(f.lastCaughtAt)}`);
      const radiantBadge = f.radiantCount
        ? `<em class="radiant-badge" title="焕彩个体 ${fmt(f.radiantCount)} 条">✦${fmt(f.radiantCount)}</em>`
        : '';
      return `<span class="fish-tag ${rarity}${f.radiantCount ? ' has-radiant' : ''}" title="${esc(bits.join(''))}"><i></i><span>${esc(f.name)}</span><b>${fmt(f.count)}</b>${radiantBadge}</span>`;
    })
    .join('');
  const unidTag = unidCount
    ? `<span class="fish-tag unid" title="未识别个体 ${fmt(unidCount)} 条"><i></i><span>未识别</span><b>${fmt(unidCount)}</b></span>`
    : '';

  return `<div class="fish-tags">${tags}${unidTag}</div>`;
}

/** 单场效率折线 */
function effChart(el, sessions) {
  const pts = (sessions || [])
    .slice(0, 20)
    .reverse()
    .map((s) => s.perHour)
    .filter((v) => v !== null && Number.isFinite(Number(v)));
  if (pts.length < 2) return emptyChart('场次不足，暂无趋势');

  const W = measure(el, 330);
  const H = 150;
  const pad = { l: 31, r: 8, t: 12, b: 20 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = niceMax(Math.max(...pts));
  const stepX = iw / (pts.length - 1);
  const x = (i) => pad.l + stepX * i;
  const y = (v) => pad.t + ih - (v / max) * ih;

  let grid = '';
  for (let i = 0; i <= 2; i += 1) {
    const v = (max / 2) * i;
    const yy = y(v);
    grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="${C.grid}"/>`;
    grid += `<text x="${pad.l - 5}" y="${(yy + 3.2).toFixed(1)}" text-anchor="end" fill="${C.text3}" font-size="9">${Math.round(v)}</text>`;
  }

  const line = pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts.length - 1).toFixed(1)},${pad.t + ih} L${pad.l},${pad.t + ih} Z`;
  const last = pts.length - 1;
  const avg = pts.reduce((a, b) => a + Number(b), 0) / pts.length;

  return `${svgOpen(W, H)}
    <defs><linearGradient id="effG" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${C.mint}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="${C.mint}" stop-opacity="0"/>
    </linearGradient></defs>
    ${grid}
    <line x1="${pad.l}" y1="${y(avg).toFixed(1)}" x2="${W - pad.r}" y2="${y(avg).toFixed(1)}"
      stroke="${C.text3}" stroke-width="1" stroke-dasharray="2 4" opacity="0.6"/>
    <path d="${area}" fill="url(#effG)"/>
    <path d="${line}" fill="none" stroke="${C.mint}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    ${pts
      .map((v, i) =>
        i === last || i % Math.max(1, Math.ceil(pts.length / 6)) === 0
          ? `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${i === last ? 3 : 1.8}" fill="${C.mint}"/>`
          : '',
      )
      .join('')}
  </svg>`;
}

/** 动作耗时柱状 */
function perfChart(el, perf) {
  const items = (perf && perf.timeline) || [];
  if (items.length === 0) return emptyChart('还没有性能记录');
  const W = measure(el, 330);
  const H = 150;
  const pad = { l: 31, r: 8, t: 12, b: 20 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const list = items.slice(-40);
  const max = niceMax(Math.max(...list.map((i) => i.elapsedMs)));
  const slot = iw / list.length;
  const barW = Math.max(2, Math.min(7, slot * 0.62));

  let grid = '';
  const useMinute = max >= 120000;
  for (let i = 0; i <= 2; i += 1) {
    const v = (max / 2) * i;
    const yy = pad.t + ih - (v / max) * ih;
    grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="${C.grid}"/>`;
    const label = useMinute ? `${Math.round(v / 60000)}m` : `${Math.round(v / 1000)}s`;
    grid += `<text x="${pad.l - 5}" y="${(yy + 3.2).toFixed(1)}" text-anchor="end" fill="${C.text3}" font-size="9">${label}</text>`;
  }

  let bars = '';
  list.forEach((it, i) => {
    const h = Math.max(1.5, (it.elapsedMs / max) * ih);
    const xx = pad.l + slot * i + (slot - barW) / 2;
    bars += `<rect x="${xx.toFixed(1)}" y="${(pad.t + ih - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"
      fill="${it.ok ? C.mint : C.coral}" opacity="0.62" rx="1.6"><title>${esc(it.label)} · ${(it.elapsedMs / 1000).toFixed(1)}s · ${it.ok ? '成功' : '失败'}</title></rect>`;
  });

  return `${svgOpen(W, H)}${grid}${bars}</svg>`;
}

/* ---------------- 渲染 ---------------- */

function renderVisibility() {
  const has = !!(state.data && state.data.fishing);
  $('emptyState').classList.toggle('hidden', has);
  $('dashboard').classList.toggle('hidden', !has);
  if (has) return;

  const meta = (state.data && state.data.meta) || {};
  const hint = $('emptyHint');
  if (!hint) return;
  if (meta.root) {
    hint.innerHTML = `已定位目录 <code>${esc(meta.root)}</code>，但还没读到 <code>config/fishing_stats</code> 统计。运行一次钓鱼任务后会出现。`;
  } else {
    hint.innerHTML = '请选择包含 <code>MaaPetit.exe</code> 或 <code>config</code> 文件夹的安装目录。';
  }
}

function renderOverview() {
  const sc = currentScope();
  if (!sc) return;
  const t = sc.totals;
  const d = sc.derived;
  const f = state.data.fishing;

  setHtml($('bigCatches'), `${fmt(t.catches)}<small>条</small>`);
  setHtml(
    $('ovMeta'),
    [
      `<span><b>${fmt(t.casts)}</b> 抛竿</span>`,
      `<span><b>${pct(d.hookRate)}</b> 上钩率</span>`,
      `<span><b>${num1(d.perHour)}</b> 条/小时</span>`,
      `<span><b>${fmt(t.sessions)}</b> 场次</span>`,
    ].join(''),
  );
  setHtml($('heroTrend'), heroTrend($('heroTrend'), sc.series));
  setHtml($('ovUpdated'), f.updatedAt ? `更新于 ${hhmmShort(f.updatedAt)}` : '—');
}

function renderRange() {
  const sc = currentScope();
  syncRangeButtons();
  const note = $('rangeNote');
  if (!sc || !note) return;
  let text = '';
  if (sc.key === 'today') {
    text = sc.empty
      ? '今日还没有渔获记录，可切换到近 7 天或全部'
      : `${sc.startDate ? sc.startDate.slice(5) : '今日'} · ${sc.totals.sessions} 场 · ${fmt(sc.totals.catches)} 条`;
  } else if (sc.key === 'week') {
    text = sc.empty
      ? '近 7 天没有记录'
      : `${sc.startDate ? sc.startDate.slice(5) : ''} ~ ${sc.endDate ? sc.endDate.slice(5) : ''} · ${sc.dayCount} 天 · ${fmt(sc.totals.catches)} 条`;
  } else if (sc.key.startsWith('day:')) {
    text = sc.empty
      ? `${sc.key.slice(4)} 没有记录`
      : `${sc.key.slice(4)} · ${sc.totals.sessions} 场 · ${fmt(sc.totals.catches)} 条`;
  } else if (sc.key.startsWith('month:')) {
    text = sc.empty
      ? `${sc.label} 没有记录`
      : `${sc.label} · ${sc.dayCount} 天 · ${fmt(sc.totals.catches)} 条`;
  } else {
    text = sc.empty ? '还没有任何记录' : `共 ${sc.dayCount} 天 · ${fmt(sc.totals.catches)} 条`;
  }
  setHtml(note, text);

  const trendLabel = $('ovTrendLabel');
  if (trendLabel) trendLabel.textContent = trendTitle(sc);

  const monthLabel = $('monthLabel');
  if (monthLabel) {
    const mk = state.calMonth || monthOfRange(state.range);
    const [yy, mm] = mk.split('-');
    monthLabel.textContent = `${yy} 年 ${Number(mm)} 月`;
  }
  const prevBtn = $('monthPrev');
  const nextBtn = $('monthNext');
  if (prevBtn) prevBtn.disabled = !canShift(-1);
  if (nextBtn) nextBtn.disabled = !canShift(1);
}

function trendTitle(sc) {
  if (sc.key === 'today' || sc.key.startsWith('day:')) return '各场渔获';
  if (sc.key.startsWith('month:')) return '本月每日渔获';
  if (sc.key === 'week') return '近 7 天渔获';
  return '全部渔获趋势';
}

/* ---------------- 月历 ---------------- */

function canShift(delta) {
  const f = state.data && state.data.fishing;
  const months = (f && f.months) || [];
  const cur = state.calMonth || monthOfRange(state.range);
  const idx = months.indexOf(cur);
  if (idx >= 0) return !!months[idx + delta];
  return delta > 0 ? months.some((m) => m > cur) : months.some((m) => m < cur);
}

function gotoMonth(m) {
  state.calMonth = m;
  setRange(`month:${m}`);
}

function shiftMonth(delta) {
  const f = state.data && state.data.fishing;
  const months = (f && f.months) || [];
  if (!months.length) return;
  const cur = state.calMonth || monthOfRange(state.range);
  const idx = months.indexOf(cur);

  if (idx < 0) {
    if (delta > 0) {
      const next = months.find((m) => m > cur);
      if (next) gotoMonth(next);
    } else {
      const before = months.filter((m) => m < cur);
      if (before.length) gotoMonth(before[before.length - 1]);
    }
    return;
  }

  const next = months[idx + delta];
  if (next) gotoMonth(next);
}

function renderCalendar() {
  const el = $('calendar');
  const f = state.data && state.data.fishing;
  if (!el || !f) return;

  const month = state.calMonth || monthOfRange(state.range);
  const [y, m] = month.split('-').map(Number);
  if (!y || !m) return;

  const daysInMonth = new Date(y, m, 0).getDate();
  const firstDow = (new Date(y, m - 1, 1).getDay() + 6) % 7; // 周一为第一列
  const todayKey = f.today;

  let cells = '';
  for (let i = 0; i < firstDow; i += 1) cells += '<span class="cal-day"></span>';
  for (let d = 1; d <= daysInMonth; d += 1) {
    const key = `${month}-${String(d).padStart(2, '0')}`;
    const sc = f.scopes[`day:${key}`];
    const has = !!(sc && !sc.empty);
    const radiant = has ? sc.totals.radiant || 0 : 0;
    const cls = [
      'cal-day',
      has ? 'has' : '',
      radiant > 0 ? 'has-radiant' : '',
      key === todayKey ? 'today' : '',
      state.range === `day:${key}` ? 'active' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const tip = has
      ? ` title="${key} · ${fmt(sc.totals.catches)} 条 · ${sc.totals.sessions} 场${radiant > 0 ? ` · 焕彩 ${fmt(radiant)} 条` : ''}"`
      : '';
    cells += `<button type="button" class="${cls}" data-date="${key}"${tip}${has ? '' : ' disabled'}>
      <span class="cd-num">${d}</span>${has ? `<span class="cd-val">${fmt(sc.totals.catches)}</span>` : ''}
    </button>`;
  }

  el.innerHTML = `<div class="cal-head">${['一', '二', '三', '四', '五', '六', '日']
    .map((d) => `<span>${d}</span>`)
    .join('')}</div><div class="cal-grid">${cells}</div>`;
}

function renderStats() {
  const sc = currentScope();
  if (!sc) return;
  const t = sc.totals;
  const d = sc.derived;
  // 稀有度口径：与鱼种标签、稀有度环保持一致
  const split = sc.raritySplit || { gold: t.rarityGold ?? t.goldEdge, purple: t.purple };
  // 副标题只放和本卡片同一口径的数据；其它指标（金边/焕彩/进食/最佳效率等）放到悬停提示，
  // 避免"在金色下写焕彩、在时长下写进食"这种串类误导。
  const items = [
    {
      v: fmt(t.casts),
      u: '次',
      k: '抛竿',
      s: `平均每场 ${fmt(Math.round(t.casts / Math.max(1, t.sessions)))} 次`,
      tip: `${fmt(t.sessions)} 场 · 累计抛竿 ${fmt(t.casts)} 次`,
    },
    {
      v: pct(d.hookRate),
      u: '',
      k: '上钩率',
      s: `跑鱼 ${fmt(t.escaped)} · 超时 ${fmt(t.timeouts)}`,
      tip: `钓获 ${fmt(t.catches)} 条 / 抛竿 ${fmt(t.casts)} 次`,
    },
    {
      v: fmt(split.gold),
      u: '条',
      k: '金色',
      s: `占比 ${pct(d.goldRate)}`,
      tip: `金色品质 ${fmt(split.gold)} 条 · 另：金边 ${fmt(t.goldEdge)} 条、焕彩 ${fmt(t.radiant)} 条`,
    },
    {
      v: fmt(split.purple),
      u: '条',
      k: '紫色',
      s: `占比 ${pct(d.purpleRate)}`,
      tip: `紫色品质 ${fmt(split.purple)} 条`,
    },
    {
      v: duration(t.durationSecs),
      u: '',
      k: '累计时长',
      s: `平均每场 ${duration(d.avgSessionSecs)}`,
      tip: `${fmt(t.sessions)} 场 · 平均每场 ${duration(d.avgSessionSecs)} · 进食 ${fmt(t.eats)} 次`,
    },
    {
      v: fmt(d.speciesCount),
      u: '种',
      k: '鱼种',
      s: t.newFish ? `新图鉴 ${fmt(t.newFish)} 种` : `最佳 ${num1(t.bestPerHour)}/时`,
      tip: `共 ${fmt(d.speciesCount)} 种 · 新图鉴 ${fmt(t.newFish)} 次 · 最佳 ${num1(t.bestPerHour)} 条/时${d.activeDays > 1 ? ` · 活跃 ${d.activeDays} 天` : ''}`,
    },
  ];
  setHtml(
    $('statRow'),
    items
      .map(
        (i) => `<div class="stat"${i.tip ? ` title="${esc(i.tip)}"` : ''}>
          <div class="v">${esc(i.v)}${i.u ? `<small>${esc(i.u)}</small>` : ''}</div>
          <div class="k">${esc(i.k)}</div>
          <div class="s">${esc(i.s)}</div>
        </div>`,
      )
      .join(''),
  );
}

function renderCharts() {
  const sc = currentScope();
  if (!sc) return;

  const titles = { today: '今日渔获', week: '近 7 天渔获', all: '全部渔获' };
  setHtml($('dailyTitle'), titles[sc.key] || '渔获');
  const drawDaily = () =>
    setHtml($('chartDaily'), dailyChart($('chartDaily'), sc.series, {
      emptyText: sc.key === 'today' ? '今日还没有渔获，试试切换到近 7 天' : '该区间还没有渔获',
    }));
  drawDaily();
  setHtml($('chartRarity'), rarityChart($('chartRarity'), sc.rarity, sc.totals.catches));
  setHtml($('chartFish'), fishTags(sc.fish, sc.totals.unidentified));
  renderMini();

  // 同一行的「稀有度」面板先渲染完，这一行的高度才定格；此时按实际高度重绘柱状图，
  // 否则柱状图仍是按旧高度画的，底下会空一块。
  const dailyEl = $('chartDaily');
  if (dailyEl && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const h = Math.round(dailyEl.clientHeight || 0);
      if (h > 0 && Math.abs(h - Number(dailyEl.dataset.h || 0)) > 4) {
        dailyEl.dataset.h = String(h);
        dailyEl.__html = null;
        drawDaily();
      }
    });
  }

  setHtml($('rarityTotal'), fmt(sc.totals.catches));
  const note = $('dailyNote');
  if (note) {
    note.textContent = sc.seriesMode === 'session'
      ? `${sc.series.length} 场 · 按开始时间排列`
      : `${sc.dayCount} 天 · 悬停看每日明细`;
  }
  const fishNote = $('fishNote');
  if (fishNote) fishNote.textContent = `共 ${sc.fish.length} 种`;
}

function renderMini() {
  const sc = currentScope();
  const perf = state.data && state.data.perf;
  const box = $('chartMini');
  if (!box) return;

  if (state.miniView === 'perf') {
    setHtml($('miniTitle'), '动作耗时');
    setHtml(box, perfChart(box, perf));
    if (perf) {
      setHtml(
        $('miniFoot'),
        `<span>成功率 <b>${perf.successRate === null ? '—' : `${perf.successRate}%`}</b></span>
         <span>平均 <b>${duration(perf.avgMs / 1000)}</b></span>
         <span>共 <b>${fmt(perf.sampleCount)}</b> 次</span>`,
      );
    }
  } else {
    setHtml($('miniTitle'), '单场效率');
    setHtml(box, effChart(box, sc ? sc.sessions : []));
    const vals = sc
      ? sc.sessions.map((s) => s.perHour).filter((v) => v !== null && Number.isFinite(Number(v))).slice(0, 20)
      : [];
    if (vals.length) {
      const avg = vals.reduce((a, b) => a + Number(b), 0) / vals.length;
      const best = Math.max(...vals);
      setHtml(
        $('miniFoot'),
        `<span>均值 <b>${num1(avg)}</b> 条/时</span><span>最佳 <b>${num1(best)}</b> 条/时</span><span>最近 ${vals.length} 场</span>`,
      );
    } else {
      setHtml($('miniFoot'), '');
    }
  }
}

function renderSessions() {
  const sc = currentScope();
  const tbody = $('sessionTable').querySelector('tbody');
  if (!sc) return;
  const rows = sc.sessions.slice(0, 12);
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-3);padding:24px">该区间还没有会话记录</td></tr>`;
    return;
  }
  const tagOf = (s) => {
    const cls =
      s.status === 'running' ? 'running' : s.status === 'completed' ? 'completed' : s.status === 'failed' ? 'failed' : 'stopped';
    return `<span class="tag ${cls}">${esc(s.statusLabel)}</span>`;
  };

  tbody.innerHTML = rows
    .map((s) => {
      const open = state.openSessions.has(s.id);
      const range = s.startClock
        ? `${s.startClock}${s.endClock ? ` – ${s.endClock}` : s.status === 'running' ? ' – 进行中' : ''}`
        : hhmm(s.startedAt);

      const bits = [];
      // 焕彩比金色更稀有一档，排在最前
      if (s.radiant) bits.push(`<span class="sd-radiant">焕彩 ${fmt(s.radiant)} 条</span>`);
      if (s.rarityGold) bits.push(`<span class="sd-gold">金色 ${fmt(s.rarityGold)} 条</span>`);
      if (s.rarityPurple) bits.push(`<span class="sd-purple">紫色 ${fmt(s.rarityPurple)} 条</span>`);
      if (s.goldEdge) bits.push(`<span class="sd-goldrarity">金边 ${fmt(s.goldEdge)} 条</span>`);
      if (s.newFish) bits.push(`<span>新图鉴 ${fmt(s.newFish)} 次</span>`);
      if (s.eats) bits.push(`<span>进食 ${fmt(s.eats)} 次</span>`);
      if (s.escaped) bits.push(`<span>跑鱼 ${fmt(s.escaped)} 次</span>`);
      if (s.timeouts) bits.push(`<span>超时 ${fmt(s.timeouts)} 次</span>`);

      const all = s.fish || [];
      const shown = all.slice(0, 26);
      const fishTags = shown
        .map((f) => {
          const badge = f.radiantCount
            ? `<em class="radiant-badge" title="焕彩个体 ${fmt(f.radiantCount)} 条">✦${fmt(f.radiantCount)}</em>`
            : '';
          return `<span class="sf-tag ${f.rarity}${f.radiantCount ? ' has-radiant' : ''}"><i></i>${esc(f.name)} <b>×${fmt(f.count)}</b>${badge}</span>`;
        })
        .join('');
      const more = all.length > shown.length ? `<span class="sf-more">等 ${all.length} 种</span>` : '';
      const unidTag = s.unidentified
        ? `<span class="sf-tag unid"><i></i>未识别 <b>×${fmt(s.unidentified)}</b></span>`
        : '';

      const detail = `<tr class="sess-detail${open ? '' : ' hidden'}" data-detail="${esc(s.id)}">
        <td colspan="8">
          <div class="sd-line">
            <span class="sd-range">${esc(range)}</span>
            <span class="sd-mode">${esc(s.modeLabel)}</span>
            <span class="sd-main">钓获 <b>${fmt(s.catches)}</b> 条 / 抛竿 <b>${fmt(s.casts)}</b> 次</span>
            ${s.stopReason ? `<span class="sd-stop">${esc(s.stopReason)}</span>` : ''}
          </div>
          <div class="sd-line sub">
            <span>耗时 ${duration(s.durationSecs)}</span>
            <span>效率 ${num1(s.perHour)} 条/小时</span>
            ${bits.join('')}
          </div>
          <div class="sd-fish">${fishTags}${unidTag}${!fishTags && !unidTag ? '<span class="sf-more">本场没有鱼种记录</span>' : ''}${more}</div>
        </td>
      </tr>`;

      return `<tr class="sess-row${open ? ' open' : ''}" data-id="${esc(s.id)}" title="点击查看本场收获">
        <td><span class="sess-caret">▸</span>${esc(hhmm(s.startedAt))}</td>
        <td class="sess-mode">${esc(s.modeLabel)}${tagOf(s)}</td>
        <td class="c">${duration(s.durationSecs, true)}</td>
        <td class="c">${fmt(s.casts)}</td>
        <td class="c"><b>${fmt(s.catches)}</b>${s.radiant ? `<em class="radiant-badge row-badge" title="本场焕彩 ${fmt(s.radiant)} 条">✦${fmt(s.radiant)}</em>` : ''}</td>
        <td class="c">${s.escaped ? fmt(s.escaped) : 0}</td>
        <td class="c">${pct(s.hookRate)}</td>
        <td class="c">${num1(s.perHour)}</td>
      </tr>${detail}`;
    })
    .join('');
  setHtml($('sessionNote'), `${sc.totals.sessions} 场 · 完成 ${sc.totals.completedSessions}`);
}

function renderEvents() {
  const list = $('eventList');
  const evs = (state.data && state.data.events) || [];
  if (evs.length === 0) {
    setHtml(list, `<li style="color:var(--text-3);font-size:11.5px;padding:16px 2px;list-style:none">暂无运行日志，启动任务后会实时出现</li>`);
    return;
  }
  const cls = {
    'task-start': 'tl-start',
    'task-done': 'tl-done',
    'task-stop': 'tl-stop',
    'task-fail': 'tl-fail',
    error: 'tl-error',
    warn: 'tl-warn',
    fish: 'tl-fish',
    stop: 'tl-stop',
    fail: 'tl-fail',
    done: 'tl-done',
    log: 'tl-log',
  };
  // 两个数据源（任务生命周期 + 运行步骤）合并后按时间排序，再取最近 60 条倒序显示
  const ordered = evs
    .slice()
    .sort((a, b) => (a.ts || 0) - (b.ts || 0))
    .slice(-60)
    .reverse();
  const html = ordered
    .map(
      (e) => `<li class="tl-item ${cls[e.kind] || 'tl-log'}" title="${esc(e.text)}">
        <span class="tl-dot"></span>
        <div class="tl-body">
          <div class="tl-title">${esc(e.title)}${e.actionLabel || e.instance ? `<span>${esc(e.actionLabel || e.instance)}</span>` : ''}</div>
          <div class="tl-text">${esc(e.text)}</div>
        </div>
        <time>${esc(e.time || '')}</time>
      </li>`,
    )
    .join('');
  setHtml(list, html);
  setHtml($('eventNote'), `实时运行日志 · 最近 ${ordered.length} 条`);
}

function renderAlerts() {
  const zone = $('alertZone');
  const data = state.data;
  const items = [];

  if (data && data.errors && data.errors.length) {
    data.errors
      .slice(-3)
      .reverse()
      .forEach((err) => {
        items.push(`<div class="alert"><span>⚠</span><div>${esc(err.message)}</div>
          <span class="at">${esc(timeAgo(Date.parse(err.at)))}</span></div>`);
      });
  }

  if (data && data.meta && data.meta.root) {
    const ss = data.meta.sourceStatus || {};
    if (ss.fishing && !ss.fishing.ok) {
      items.push(`<div class="alert warn"><span>·</span><div>钓鱼统计：${esc(ss.fishing.detail || '未就绪')}</div></div>`);
    }
  }

  if (!state.connected && state.everConnected) {
    items.push(`<div class="alert warn"><span>·</span><div>与本地服务的实时连接已断开，正在重连…</div></div>`);
  }

  setHtml(zone, items.join(''));
}

/** 目录只显示名字 + 版本，完整路径放 tooltip：MaaPetit-v0.1.11-win-x86_64 -> MaaPetit v0.1.18 */
function shortDirLabel(root, version) {
  if (!root) return '未选择';
  const base = String(root).split(/[\\/]/).filter(Boolean).pop() || String(root);
  const m = base.match(/^(.*?)[-_ ]+v?(\d+\.\d+\.\d+)/i);
  const name = m && m[1] ? m[1] : base;
  const ver = version || (m ? m[2] : null);
  return ver ? `${name} v${ver}` : name;
}

function renderChrome() {
  const server = state.server || (state.data && state.data.server) || {};
  const meta = (state.data && state.data.meta) || {};
  const f = state.data && state.data.fishing;

  const local = $('urlLocal');
  const lan = $('urlLan');
  if (server.localUrl) {
    local.textContent = server.localUrl.replace('http://', '');
    local.href = server.localUrl;
  }
  const primary = (server.addresses || []).find((a) => !a.virtual);
  if (primary) {
    lan.textContent = primary.url.replace('http://', '');
    lan.href = primary.url;
    lan.title = `${primary.name} · 同一局域网设备可访问`;
    lan.classList.remove('hidden');
  } else {
    lan.classList.add('hidden');
  }

  // 新版本提示：服务端查到更大的 tag 时才出现
  const upd = meta.update;
  const updChip = $('updateChip');
  if (updChip) {
    const hasUpdate = !!(upd && upd.hasUpdate && upd.latest);
    updChip.classList.toggle('hidden', !hasUpdate);
    if (hasUpdate) {
      updChip.href = upd.url || 'https://github.com/CuteLeaf/MaaPetit-StatWeb/releases';
      setHtml($('updateVersion'), `v${upd.latest}`);
      updChip.title = `发现新版本 v${upd.latest}（当前 v${upd.current}），点击查看 Release`;
    }
  }

  // MaaPetit（MXU）的 WebUI 入口：配置里启用了才显示
  const web = meta.maaWeb;
  const webLink = $('linkMaaWeb');
  if (webLink) {
    const on = !!(web && web.enabled && (web.actualPort || web.port));
    webLink.classList.toggle('hidden', !on);
    if (on) {
      const port = web.actualPort || web.port;
      const loopback = /^(127\.0\.0\.1|localhost|::1|\[::1\])$/.test(location.hostname);
      const host = loopback ? '127.0.0.1' : location.hostname;
      webLink.href = `http://${host}:${port}/`;
      webLink.title = web.reachable
        ? `打开 MaaPetit 网页版（${host}:${port}）`
        : `MaaPetit 网页版已启用，但 ${host}:${port} 暂无响应`;
      webLink.classList.toggle('warn', !web.reachable);
    }
  }

  setHtml($('dirValue'), shortDirLabel(meta.root, meta.version));
  const chip = $('btnDir');
  if (chip) chip.title = meta.root ? `当前：${meta.root}（点击切换）` : '点击选择数据目录';

  // 账号（UID）切换：收起时只显示打码 UID，展开下拉才显示完整 UID
  const acctWrap = $('accountWrap');
  const acctBtn = $('accountBtn');
  const acctMenu = $('accountMenu');
  const accounts = (meta.accounts || []).slice();
  if (acctWrap && acctBtn && acctMenu) {
    const show = accounts.length > 1;
    acctWrap.classList.toggle('hidden', !show);
    if (!show) closeAccountMenu();
    if (show) {
      const hit = accounts.find((a) => a.key === meta.account) || accounts[0];
      setHtml($('accountLabel'), maskUid(hit.name));
      acctWrap.title = '';
      acctBtn.title = `当前 UID：${hit.name}（${fmt(hit.catches)} 条 · ${fmt(hit.sessions)} 场）\n点击切换`;

      const sig = accounts.map((a) => `${a.key}|${a.updatedAt}|${a.catches}`).join(',');
      if (acctMenu.dataset.sig !== sig) {
        acctMenu.dataset.sig = sig;
        acctMenu.innerHTML = accounts
          .map(
            (a) => `<button type="button" role="option" class="acct-item${a.key === hit.key ? ' active' : ''}"
              data-key="${esc(a.key)}" aria-selected="${a.key === hit.key}">
              <span class="acct-uid">${esc(a.name)}</span>
              <span class="acct-meta">${a.region ? `${esc(a.region)} · ` : ''}${fmt(a.catches)} 条 · ${fmt(a.sessions)} 场</span>
            </button>`,
          )
          .join('');
      }
      Array.from(acctMenu.children).forEach((el) => {
        const on = el.dataset.key === hit.key;
        el.classList.toggle('active', on);
        el.setAttribute('aria-selected', String(on));
      });
    }
  }

  const parts = [];
  if (f && f.updatedAt) parts.push(`数据更新 ${hhmm(f.updatedAt)}（${timeAgo(Date.parse(f.updatedAt))}）`);
  if (meta.lastScanAt) parts.push(`扫描 ${timeAgo(Date.parse(meta.lastScanAt))}`);
  if (meta.watching) parts.push('文件监听运行中');
  setHtml($('footMeta'), parts.join(' · '));

  // 标题后跟 MaaPetit 本体版本，副标题后跟数据看板（本项目）版本
  const maaVer = $('brandMaaVer');
  if (maaVer) maaVer.textContent = meta.version ? `v${meta.version}` : '';

  const sub = $('brandSub');
  if (sub) {
    const appVer = server.version ? ` · v${server.version}` : '';
    if (f) {
      sub.textContent = `数据看板${appVer}`;
    } else if (meta.root) {
      sub.textContent = `数据看板${appVer} · 等待统计数据`;
    } else {
      sub.textContent = `数据看板${appVer} · 正在连接`;
    }
  }
}

function renderAll() {
  renderVisibility();
  renderAlerts();
  renderRange();
  if (state.calOpen) renderCalendar();
  renderOverview();
  renderStats();
  renderCharts();
  renderSessions();
  renderEvents();
  renderChrome();
  renderStatus();
}


/* ---------------- 区间切换 ---------------- */

function syncRangeButtons() {
  document.querySelectorAll('#rangeSeg button').forEach((b) => {
    b.classList.toggle('active', b.dataset.range === state.range);
  });
}

/** 只接受 today / week / all / month:YYYY-MM / day:YYYY-MM-DD */
function normalizeRange(r) {
  const v = String(r || '');
  if (v === 'today' || v === 'week' || v === 'all') return v;
  if (/^day:\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (/^month:\d{4}-\d{2}$/.test(v)) return v;
  return 'all';
}

function setRange(range) {
  state.range = normalizeRange(range);
  try {
    localStorage.setItem('maapetit-range-v2', state.range);
  } catch {
    /* ignore */
  }
  syncRangeButtons();
  renderAll();
}

/** 本地月份的 YYYY-MM */
function localMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 当前区间落在哪个月 */
function monthOfRange(range) {
  if (range.startsWith('month:')) return range.slice(6);
  if (range.startsWith('day:')) return range.slice(4, 11);
  const t = state.data && state.data.fishing && state.data.fishing.today;
  if (t) return t.slice(0, 7);
  return localMonthKey();
}

/* ---------------- 数据通道 ---------------- */


/**
 * 顶栏状态：平时显示「最新一场任务」的状态（进行中 / 已完成 / 已停止），
 * 只有实时连接断开时才提示「已断开」。
 */
function renderStatus() {
  const box = $('liveDot');
  const text = $('liveText');
  if (!box || !text) return;

  box.classList.remove('running', 'done', 'idle', 'failed', 'offline', 'down');

  if (!state.connected && state.lastFetchAt) {
    box.classList.add('offline');
    text.textContent = '已断开';
    box.title = '与本地服务的实时连接已断开，正在重连…';
    return;
  }

  // MaaPetit 进程不在时，数据已经停止更新，优先提示这个
  const proc = state.data && state.data.meta && state.data.meta.maaPetit;
  if (proc && proc.running === false) {
    box.classList.add('down');
    text.textContent = 'MaaPetit 未运行';
    box.title = '检测不到 MaaPetit.exe，数据已停止更新';
    return;
  }

  const f = state.data && state.data.fishing;
  const latest = f && Array.isArray(f.sessions) ? f.sessions[0] : null;
  if (!latest) {
    box.classList.add('idle');
    text.textContent = '待开始';
    box.title = '还没有会话记录';
    return;
  }

  const map = {
    running: ['running', '进行中'],
    completed: ['done', '已完成'],
    stopped: ['idle', '已停止'],
    failed: ['failed', '失败'],
  };
  const [cls, label] = map[latest.status] || ['idle', latest.statusLabel || '未知'];
  box.classList.add(cls);
  text.textContent = label;

  const bits = [`${latest.modeLabel}`, `${hhmmShort(latest.startedAt)} 开始`];
  if (latest.catches) bits.push(`${fmt(latest.catches)} 条`);
  box.title = bits.join(' · ');
}

/** 连接状态变化（SSE 事件） */
function setLive(mode) {
  state.connected = mode === 'online';
  if (state.connected) state.everConnected = true;
  renderStatus();
}

async function refresh() {
  if (state.refreshing) {
    state.pending = true;
    return;
  }
  state.refreshing = true;
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    const data = await res.json();
    if (data && data.ok) {
      state.data = data;
      state.server = data.server;
      state.lastFetchAt = Date.now();
      renderAll();
    }
  } catch {
    setLive('offline');
  } finally {
    state.refreshing = false;
    if (state.pending) {
      state.pending = false;
      refresh();
    }
  }
}

function connect() {
  if (!('EventSource' in window)) {
    setInterval(refresh, 5000);
    return;
  }
  const es = new EventSource('/api/stream');
  es.addEventListener('open', () => {
    state.connected = true;
    setLive('online');
    renderAlerts();
  });
  es.addEventListener('snapshot', (ev) => {
    try {
      const data = JSON.parse(ev.data);
      state.data = data;
      state.server = data.server;
      state.lastFetchAt = Date.now();
      state.connected = true;
      setLive('online');
      renderAll();
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('update', () => refresh());
  es.addEventListener('error', () => {
    state.connected = false;
    setLive('offline');
    renderAlerts();
  });
}


/* ---------------- 内置目录浏览 ---------------- */

let browseSeq = 0;

/** 本地计算上级目录：E:////Games////x -> E:////Games，E:////Games -> E:////，E://// -> ''（盘符根） */
function parentOf(p) {
  if (!p) return '';
  const norm = String(p).replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(norm)) return '';
  if (/^[A-Za-z]:[\\/][^\\/]+$/.test(norm)) return norm.slice(0, 3);
  const idx = Math.max(norm.lastIndexOf('\\'), norm.lastIndexOf('/'));
  if (idx <= 0) return '';
  return norm.slice(0, idx);
}

async function browseDir(target) {
  const list = $('brList');
  const pathEl = $('brPath');
  if (!list) return;
  const seq = ++browseSeq;
  list.innerHTML = '<li class="br-hint">正在读取…</li>';
  try {
    const url = target ? `/api/browse?path=${encodeURIComponent(target)}` : '/api/browse';
    const res = await fetch(url);
    const data = await res.json();
    if (seq !== browseSeq) return;
    if (!data.ok) {
      list.innerHTML = `<li class="br-error">${esc(data.error || '无法读取该目录')}</li>`;
      return;
    }
    state.brPath = data.path || '';
    state.brParent = data.parent || null;
    if (pathEl) {
      pathEl.textContent = data.path || '此电脑';
      pathEl.title = data.path || '此电脑';
    }
    if (!data.entries.length) {
      list.innerHTML = '<li class="br-hint">没有可进入的子文件夹</li>';
      return;
    }
    list.innerHTML = data.entries
      .map(
        (e) => `<li class="br-item${e.isMaaPetit ? ' hit' : ''}" data-path="${esc(e.path)}">
        <span class="br-icon">${e.isMaaPetit ? '🎣' : e.isDrive ? '💽' : '📁'}</span>
        <span class="br-name">${esc(e.name)}</span>
        ${e.isMaaPetit ? `<button type="button" class="br-use" data-path="${esc(e.path)}">选用</button>` : ''}
      </li>`,
      )
      .join('');
  } catch (err) {
    if (seq !== browseSeq) return;
    list.innerHTML = `<li class="br-error">读取失败：${esc(err.message)}</li>`;
  }
}

/* ---------------- 主题 ---------------- */

function updateThemeMeta(theme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f4f5f7' : '#08090b');
}

function applyTheme(theme, { redraw = true } = {}) {
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem('maapetit-theme', theme);
  } catch {
    /* 隐私模式下忽略 */
  }
  updateThemeMeta(theme);
  syncPalette();
  if (redraw && state.data && state.data.fishing) {
    renderOverview();
    renderCharts();
  }
}

function bindTheme() {
  $('btnTheme')?.addEventListener('click', () => {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  });

  // 没手动选过主题时，跟随系统切换
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => {
      let saved = null;
      try {
        saved = localStorage.getItem('maapetit-theme');
      } catch {
        /* ignore */
      }
      if (!saved) applyTheme(e.matches ? 'dark' : 'light');
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
}

/* ---------------- 目录交互 ---------------- */

async function applyDir(dir) {
  const msg = $('dirMsg');
  if (msg) {
    msg.className = 'dialog-msg';
    msg.textContent = '正在切换…';
  }
  try {
    const res = await fetch('/api/dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir }),
    });
    const data = await res.json();
    if (data.ok) {
      if (msg) {
        msg.className = 'dialog-msg ok';
        msg.textContent = `已切换：${data.root}`;
      }
      $('dirDialog').close();
      refresh();
    } else if (msg) {
      msg.className = 'dialog-msg';
      msg.textContent = data.error || '切换失败';
    }
  } catch (err) {
    if (msg) msg.textContent = `请求失败：${err.message}`;
  }
}

function openDirDialog() {
  const dialog = $('dirDialog');
  const input = $('dirInput');
  const meta = (state.data && state.data.meta) || {};
  input.value = meta.root || '';
  $('dirMsg').textContent = '';
  browseDir(parentOf(meta.root));
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  setTimeout(() => input.focus(), 60);
}

function bindUi() {
  ['btnDir', 'btnDir3'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('click', openDirDialog);
  });

  $('btnRescan')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      await fetch('/api/rescan', { method: 'POST' });
      await refresh();
    } finally {
      e.currentTarget.disabled = false;
    }
  });

  // 账号（UID）：点开下拉才显示完整 UID，选择后切换数据源
  $('accountBtn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const menu = $('accountMenu');
    const btn = $('accountBtn');
    if (!menu || !btn) return;
    const willOpen = menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
  });

  $('accountMenu')?.addEventListener('click', async (ev) => {
    const item = ev.target.closest('.acct-item');
    if (!item) return;
    const name = item.dataset.key;
    closeAccountMenu();
    try {
      const res = await fetch('/api/account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!data.ok) throw new Error(data.error || '切换失败');
      await refresh();
    } catch (err) {
      setLive('error', `账号切换失败：${err.message}`);
      await refresh();
    }
  });

  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#accountWrap')) closeAccountMenu();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeAccountMenu();
  });

  $('brList')?.addEventListener('click', (ev) => {
    const use = ev.target.closest('.br-use');
    if (use) {
      ev.stopPropagation();
      applyDir(use.dataset.path);
      return;
    }
    const item = ev.target.closest('.br-item');
    if (!item) return;
    const p = item.dataset.path;
    $('dirInput').value = p;
    browseDir(p);
  });

  $('brUp')?.addEventListener('click', () => browseDir(parentOf(state.brPath)));

  $('btnNativePick')?.addEventListener('click', async () => {
    const msg = $('dirMsg');
    msg.className = 'dialog-msg';
    msg.textContent = '正在打开文件夹选择框…';
    try {
      const res = await fetch('/api/pick-dir', { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        msg.className = 'dialog-msg ok';
        msg.textContent = `已切换：${data.root}`;
        $('dirDialog').close();
        refresh();
      } else if (data.canceled) {
        msg.className = 'dialog-msg';
        msg.textContent = '已取消选择';
      } else {
        msg.className = 'dialog-msg';
        msg.textContent = `${data.error || '文件夹选择框不可用'}，可直接在上方列表里浏览并选用。`;
      }
    } catch (err) {
      msg.textContent = `请求失败：${err.message}`;
    }
  });

  $('btnApply')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    const val = $('dirInput').value.trim();
    if (!val) {
      $('dirMsg').textContent = '请填写目录路径';
      return;
    }
    applyDir(val);
  });

  $('btnCancel')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    $('dirDialog').close();
  });

  document.querySelectorAll('#rangeSeg button').forEach((btn) => {
    btn.addEventListener('click', () => setRange(btn.dataset.range));
  });
  syncRangeButtons();

  // 月份切换与月历
  $('monthPrev')?.addEventListener('click', () => shiftMonth(-1));
  $('monthNext')?.addEventListener('click', () => shiftMonth(1));
  $('monthLabel')?.addEventListener('click', () => {
    const m = state.calMonth || monthOfRange(state.range);
    gotoMonth(m);
  });

  $('btnCalendar')?.addEventListener('click', () => {
    state.calOpen = !state.calOpen;
    const btn = $('btnCalendar');
    const box = $('calendar');
    btn.classList.toggle('active', state.calOpen);
    btn.setAttribute('aria-expanded', String(state.calOpen));
    btn.textContent = state.calOpen ? '收起' : '日历';
    box.classList.toggle('hidden', !state.calOpen);
    if (state.calOpen) {
      state.calMonth = monthOfRange(state.range);
      renderCalendar();
    }
  });

  $('calendar')?.addEventListener('click', (ev) => {
    const cell = ev.target.closest('.cal-day.has');
    if (!cell) return;
    const date = cell.dataset.date;
    state.calMonth = date.slice(0, 7);
    setRange(`day:${date}`);
  });

  // 点会话行展开本场收获
  $('sessionTable')?.addEventListener('click', (ev) => {
    const row = ev.target.closest('tr.sess-row');
    if (!row) return;
    const id = row.dataset.id;
    if (!id) return;
    const detail = row.nextElementSibling;
    if (!detail || !detail.classList.contains('sess-detail')) return;
    const opened = row.classList.toggle('open');
    detail.classList.toggle('hidden', !opened);
    if (opened) state.openSessions.add(id);
    else state.openSessions.delete(id);
  });

  document.querySelectorAll('#miniSeg button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#miniSeg button').forEach((b) => b.classList.toggle('active', b === btn));
      state.miniView = btn.dataset.view;
      renderMini();
    });
  });


  let t = null;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (state.data && state.data.fishing) {
        renderOverview();
        renderCharts();
      }
    }, 200);
  });

  setInterval(() => {
    renderChrome();
    renderAlerts();
    renderStatus();
  }, 1000);
}

syncPalette();
updateThemeMeta(currentTheme());
bindTheme();
bindUi();
setLive('connecting');
refresh().then(connect);
