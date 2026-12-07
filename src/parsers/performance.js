'use strict';

/**
 * 解析 logs/performance/*.json（每次 Agent 动作的执行耗时记录）。
 * 文件名为 <YYYYMMDD>-<HHmmss>-<微秒>-<hash>.json。
 */

const FILE_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/;

const ACTION_LABELS = {
  MaaPetit_CoastalFishing: '海岸钓鱼',
  MaaPetit_Assist: '协助模式',
  MaaPetit_StartGame: '启动游戏',
  MaaPetit_CloseGame: '关闭游戏',
  MaaPetit_Daily: '日常任务',
  MaaPetit_Cooking: '料理',
};

function actionLabel(action) {
  if (!action) return '未知动作';
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  const short = String(action).replace(/^MaaPetit_/, '').replace(/_/g, ' ');
  return short || action;
}

function tsFromFilename(file) {
  const m = FILE_RE.exec(file);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)).getTime();
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * @param {Array<{file:string, data:object}>} entries 已解析的性能记录
 * @param {{limit?:number}} [opts]
 */
function buildPerfModel(entries, opts = {}) {
  const limit = opts.limit || 240;
  const samples = [];

  for (const entry of entries) {
    const d = entry.data;
    if (!d || typeof d !== 'object') continue;
    const elapsed = Number(d.elapsed_ms);
    if (!Number.isFinite(elapsed)) continue;
    const ts = tsFromFilename(entry.file) || Date.now();
    samples.push({
      file: entry.file,
      ts,
      action: d.action || 'unknown',
      actionLabel: actionLabel(d.action),
      ok: d.succeeded === true,
      elapsedMs: Math.round(elapsed),
      cpuMs: Number.isFinite(Number(d.agent_cpu_ms)) ? Math.round(Number(d.agent_cpu_ms)) : null,
      counters: d.counters || {},
    });
  }

  samples.sort((a, b) => a.ts - b.ts);
  const trimmed = samples.slice(-limit);

  const groups = new Map();
  for (const s of trimmed) {
    if (!groups.has(s.action)) {
      groups.set(s.action, { action: s.action, label: s.actionLabel, count: 0, ok: 0, fail: 0, times: [], totalMs: 0, lastTs: 0 });
    }
    const g = groups.get(s.action);
    g.count += 1;
    if (s.ok) g.ok += 1;
    else g.fail += 1;
    g.times.push(s.elapsedMs);
    g.totalMs += s.elapsedMs;
    g.lastTs = Math.max(g.lastTs, s.ts);
  }

  const byAction = [...groups.values()]
    .map((g) => {
      const sorted = g.times.slice().sort((a, b) => a - b);
      return {
        action: g.action,
        label: g.label,
        count: g.count,
        ok: g.ok,
        fail: g.fail,
        successRate: g.count > 0 ? Math.round((g.ok / g.count) * 1000) / 10 : null,
        avgMs: Math.round(g.totalMs / g.count),
        p95Ms: percentile(sorted, 95),
        maxMs: sorted[sorted.length - 1] || 0,
        minMs: sorted[0] || 0,
        totalSecs: Math.round(g.totalMs / 1000),
        lastTs: g.lastTs,
      };
    })
    .sort((a, b) => b.count - a.count);

  const allTimes = trimmed.map((s) => s.elapsedMs).sort((a, b) => a - b);
  const okCount = trimmed.filter((s) => s.ok).length;

  return {
    sampleCount: trimmed.length,
    totalFiles: samples.length,
    successRate: trimmed.length > 0 ? Math.round((okCount / trimmed.length) * 1000) / 10 : null,
    avgMs: allTimes.length > 0 ? Math.round(allTimes.reduce((a, b) => a + b, 0) / allTimes.length) : 0,
    p95Ms: percentile(allTimes, 95),
    maxMs: allTimes[allTimes.length - 1] || 0,
    byAction,
    timeline: trimmed.slice(-60).map((s) => ({
      ts: s.ts,
      elapsedMs: s.elapsedMs,
      ok: s.ok,
      label: s.actionLabel,
    })),
    lastTs: trimmed.length > 0 ? trimmed[trimmed.length - 1].ts : null,
  };
}

module.exports = { buildPerfModel, actionLabel, tsFromFilename };
