'use strict';

/**
 * 把 MaaPetit 的 fishing_stats JSON 转成面板模型。
 *
 * 原始结构：totals（全量累计）、days（按日：summary / fish / fish_rarity / sessions）。
 * 输出结构：顶层为「全部」视图，另有 scopes.today / week / all 三个区间视图，
 * 前端切换区间时直接用对应的 scope，不需要再算。
 */

const MODE_LABELS = {
  coastal: '海岸钓鱼',
  assist: '协助模式',
  normal: '普通模式',
  deepsea: '深海钓鱼',
  pond: '池塘钓鱼',
};

const STATUS_LABELS = {
  running: '进行中',
  completed: '已完成',
  stopped: '已停止',
  aborted: '异常中断',
  failed: '失败',
};

const RARITY_LABELS = { gold: '金色', purple: '紫色', normal: '普通' };
const RARITY_RANK = { gold: 0, purple: 1, normal: 2 };
// 一场「进行中」超过这个时长没有新数据，就认为它已经停了
const STALE_RUNNING_MS = 10 * 60 * 1000;
// MaaPetit 按游戏时间换日：每天 06:00 才算第二天，[当天 06:00, 次日 06:00) 是同一个游戏日
const GAME_DAY_START_HOUR = 6;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function perHour(catches, durationSecs) {
  const d = num(durationSecs);
  if (d <= 0) return null;
  return Math.round((num(catches) / (d / 3600)) * 10) / 10;
}

function ratio(a, b) {
  const d = num(b);
  if (d <= 0) return null;
  return Math.round((num(a) / d) * 1000) / 10;
}

function modeLabel(key) {
  return MODE_LABELS[key] || key || '未知';
}

/**
 * 游戏日期键 YYYY-MM-DD，按 MaaPetit 的 06:00 换日规则。
 * [当天 06:00, 次日 06:00) 属于同一天；06:00 之前算作前一天。
 */
function localDateKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const y = d.getFullYear();
  const m = d.getMonth();
  const day = d.getDate();
  const shifted = d.getHours() < GAME_DAY_START_HOUR ? new Date(y, m, day - 1) : new Date(y, m, day);
  return `${shifted.getFullYear()}-${p(shifted.getMonth() + 1)}-${p(shifted.getDate())}`;
}

/** ISO 时间所属的游戏日期键（06:00 换日），无效值返回 null */
function gameDayOf(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return localDateKey(d);
}

function clockLabel(iso) {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** HH:MM:SS，用于会话展开里的起止时间 */
function clockSecLabel(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function normalizeSession(s) {
  const duration = num(s.duration_secs);
  const fishes = Object.entries(s.fish || {})
    .sort((a, b) => num(b[1]) - num(a[1]))
    .slice(0, 4)
    .map(([name, count]) => ({ name, count: num(count) }));

  // 按「稀有度」口径汇总，和鱼种标签的颜色保持一致
  let rarityGold = 0;
  let rarityPurple = 0;
  const fr = s.fish_rarity || {};
  for (const [name, count] of Object.entries(s.fish || {})) {
    const r = fr[name];
    if (r === 'gold') rarityGold += num(count);
    else if (r === 'purple') rarityPurple += num(count);
  }

  // 完整鱼种清单（展开详情时展示，按数量降序）
  const srf = s.radiant_fish || {};
  const allFish = Object.entries(s.fish || {})
    .map(([name, count]) => ({ name, count: num(count), rarity: fr[name] || 'normal', radiantCount: num(srf[name]) }))
    // 先按稀有度分档（金→紫→普通），同档内带焕彩的排第一，再看数量
    .sort(
      (a, b) =>
        RARITY_RANK[a.rarity] - RARITY_RANK[b.rarity] ||
        (b.radiantCount > 0 ? 1 : 0) - (a.radiantCount > 0 ? 1 : 0) ||
        b.count - a.count,
    );

  return {
    id: s.id || s.session_id || `${s.started_at}-${s.mode}`,
    mode: s.mode || 'unknown',
    modeLabel: modeLabel(s.mode),
    startedAt: s.started_at || null,
    updatedAt: s.updated_at || null,
    endedAt: s.ended_at || null,
    durationSecs: duration,
    status: s.status || 'unknown',
    statusLabel: STATUS_LABELS[s.status] || s.status || '未知',
    stopReason: s.stop_reason || null,
    casts: num(s.casts),
    catches: num(s.catches),
    // 注意：gold_catches 是「金边」（瞄准品质），gold_rarity_catches 才是「金色品质」稀有度
    goldEdge: num(s.gold_catches),
    purple: num(s.purple_catches),
    rarityGold,
    rarityPurple,
    goldRarity: num(s.gold_rarity_catches),
    radiant: num(s.radiant_catches),
    radiantFish: Object.entries(s.radiant_fish || {})
      .map(([name, count]) => ({ name, count: num(count) }))
      .sort((a, b) => b.count - a.count),
    newFish: num(s.new_catches),
    unidentified: num(s.unidentified_catches),
    eats: num(s.eats),
    redPauses: num(s.red_pauses),
    escaped: num(s.escaped),
    timeouts: num(s.timeouts),
    perHour: perHour(s.catches, duration),
    hookRate: ratio(s.catches, s.casts),
    topFish: fishes,
    fish: allFish,
    startClock: clockSecLabel(s.started_at),
    endClock: clockSecLabel(s.ended_at),
    startDay: gameDayOf(s.started_at),
    endDay: gameDayOf(s.ended_at),
    // 跨游戏日的场次：MaaPetit 整场记在开始的那个游戏日。
    // 已结束的看结束游戏日，还在跑的看最后更新时间的游戏日。
    crossDay:
      !!gameDayOf(s.started_at) &&
      gameDayOf(s.started_at) !== (gameDayOf(s.ended_at) || gameDayOf(s.updated_at) || gameDayOf(s.started_at)),
    clock: clockLabel(s.started_at),
  };
}

/** 合并若干天的 summary / fish / sessions / by_mode */
function buildScope({ key, label, dayKeys, daysRaw, rarityIndex, latestStartedAt = null, maaRunning = true }) {
  const t = {
    sessions: 0,
    completedSessions: 0,
    casts: 0,
    catches: 0,
    goldEdge: 0,
    purple: 0,
    goldRarity: 0,
    radiant: 0,
    newFish: 0,
    unidentified: 0,
    eats: 0,
    redPauses: 0,
    escaped: 0,
    timeouts: 0,
    durationSecs: 0,
  };
  const fishCount = {};
  const fishLast = {};
  const fishRadiant = {};
  const byMode = {};
  const sessions = [];
  const series = [];
  let bestPerHour = 0;
  // 「稀有度」口径：rarity=gold/purple 的条数，与鱼种标签的颜色一致
  let rarityGold = 0;
  let rarityPurple = 0;

  for (const date of dayKeys) {
    const day = daysRaw[date];
    if (!day) continue;
    const s = day.summary || {};

    t.sessions += num(s.sessions);
    t.completedSessions += num(s.completed_sessions);
    t.casts += num(s.casts);
    t.catches += num(s.catches);
    t.goldEdge += num(s.gold_catches);
    t.purple += num(s.purple_catches);
    t.goldRarity += num(s.gold_rarity_catches);
    t.radiant += num(s.radiant_catches);
    t.newFish += num(s.new_catches);
    t.unidentified += num(s.unidentified_catches);
    t.eats += num(s.eats);
    t.escaped += num(s.escaped);
    t.timeouts += num(s.timeouts);
    t.durationSecs += num(s.duration_secs);

    let dayGold = 0;
    let dayPurple = 0;
    for (const [name, count] of Object.entries(day.fish || {})) {
      const c = num(count);
      fishCount[name] = (fishCount[name] || 0) + c;
      const r = rarityIndex[name];
      if (r === 'gold') dayGold += c;
      else if (r === 'purple') dayPurple += c;
    }
    rarityGold += dayGold;
    rarityPurple += dayPurple;

    for (const [mode, mv] of Object.entries(s.by_mode || {})) {
      if (!byMode[mode]) {
        byMode[mode] = {
          sessions: 0,
          completed: 0,
          casts: 0,
          catches: 0,
          goldEdge: 0,
          purple: 0,
          goldRarity: 0,
          radiant: 0,
          escaped: 0,
          timeouts: 0,
          eats: 0,
          redPauses: 0,
          newFish: 0,
          durationSecs: 0,
          lastRunAt: null,
        };
      }
      const m = byMode[mode];
      m.sessions += num(mv.sessions);
      m.completed += num(mv.completed);
      m.casts += num(mv.casts);
      m.catches += num(mv.catches);
      m.goldEdge += num(mv.gold_catches);
      m.purple += num(mv.purple_catches);
      m.goldRarity += num(mv.gold_rarity_catches);
      m.radiant += num(mv.radiant_catches);
      m.escaped += num(mv.escaped);
      m.timeouts += num(mv.timeouts);
      m.eats += num(mv.eats);
      m.redPauses += num(mv.red_pauses);
      m.newFish += num(mv.new_catches);
      m.durationSecs += num(mv.duration_secs);
      if (mv.last_run_at && (!m.lastRunAt || mv.last_run_at > m.lastRunAt)) m.lastRunAt = mv.last_run_at;
    }

    if (Array.isArray(day.sessions)) {
      for (const raw of day.sessions) {
        const sess = normalizeSession(raw);
        sessions.push(sess);
        for (const rf of sess.radiantFish) fishRadiant[rf.name] = (fishRadiant[rf.name] || 0) + rf.count;
        t.redPauses += sess.redPauses;
        if (sess.perHour && sess.perHour > bestPerHour) bestPerHour = sess.perHour;
      }
    }

    series.push({
      key: date,
      label: date.slice(5),
      full: date,
      sessions: num(s.sessions),
      casts: num(s.casts),
      catches: num(s.catches),
        gold: dayGold,
        purple: dayPurple,
        goldRarity: num(s.gold_rarity_catches),
        radiant: num(s.radiant_catches),
        escaped: num(s.escaped),
        timeouts: num(s.timeouts),
        durationSecs: num(s.duration_secs),
        perHour: perHour(s.catches, s.duration_secs),
      });
  }

  sessions.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));

  // MaaPetit 偶尔不会把被中断的场次改成 stopped（ended_at 为空、status 仍是 running）。
  // 同一时刻只可能有一场在跑，所以比最新场次更早的 running 一律视为已中断。
  const markStale = (s, reason) => {
    s.status = 'stopped';
    s.statusLabel = '已中断';
    s.staleRunning = true;
    if (!s.stopReason) s.stopReason = reason;
  };

  if (!maaRunning) {
    // MaaPetit 已经不在运行，数据不会再更新，进行中的场次一律判为中断
    for (const s of sessions) {
      if (s.status === 'running') markStale(s, 'MaaPetit 已退出');
    }
  } else {
    // 进程在跑也不代表真在钓：用数据新鲜度判断。
    // 钓鱼时每抛一竿都会刷新更新时间的场次，长时间不动说明这场早就停了。
    const nowMs = Date.now();
    for (const s of sessions) {
      if (s.status !== 'running') continue;
      const ts = s.updatedAt ? new Date(s.updatedAt).getTime() : 0;
      if (!ts || nowMs - ts > STALE_RUNNING_MS) markStale(s, '长时间没有新数据');
    }
    // 同一时刻只可能有一场在跑，比最新场次更早的 running 也算中断
    if (latestStartedAt) {
      for (const s of sessions) {
        if (s.status === 'running' && s.startedAt && s.startedAt < latestStartedAt) {
          markStale(s, '未正常结束');
        }
      }
    }
  }

  // 今日视图换成「按场次」的横轴，避免只有一根柱子
  const seriesMode = key === 'today' || key.startsWith('day:') ? 'session' : 'day';
  if (seriesMode === 'session') {
    series.length = 0;
    for (const s of sessions.slice().reverse()) {
      series.push({
        key: s.id,
        label: s.clock,
        full: `${s.clock} · ${s.modeLabel}`,
        sessions: 1,
        casts: s.casts,
        catches: s.catches,
        gold: s.rarityGold,
        purple: s.rarityPurple,
        goldRarity: s.goldRarity,
        radiant: s.radiant,
        escaped: s.escaped,
        timeouts: s.timeouts,
        durationSecs: s.durationSecs,
        perHour: s.perHour,
      });
    }
    if (!bestPerHour) {
      for (const s of sessions) if (s.perHour && s.perHour > bestPerHour) bestPerHour = s.perHour;
    }
  }

  const fishList = Object.entries(fishCount)
    .map(([name, count]) => {
      const rarity = rarityIndex[name] || 'normal';
      return {
        name,
        count,
        rarity,
        rarityLabel: RARITY_LABELS[rarity] || '普通',
        radiantCount: fishRadiant[name] || 0,
        lastCaughtAt: fishLast[name] || null,
      };
    })
    .sort(
      (a, b) =>
        RARITY_RANK[a.rarity] - RARITY_RANK[b.rarity] ||
        (b.radiantCount > 0 ? 1 : 0) - (a.radiantCount > 0 ? 1 : 0) ||
        b.count - a.count,
    )
    .map((f, i, arr) => {
      const total = arr.reduce((a, b) => a + b.count, 0) || 1;
      return { ...f, share: Math.round((f.count / total) * 1000) / 10 };
    });

  const derived = {
    hookRate: ratio(t.catches, t.casts),
    escapeRate: ratio(t.escaped, t.catches),
    timeoutRate: ratio(t.timeouts, t.casts),
    eatRate: ratio(t.eats, t.catches),
    perHour: perHour(t.catches, t.durationSecs),
    goldRate: ratio(rarityGold, t.catches),
    purpleRate: ratio(rarityPurple, t.catches),
    rareRate: ratio(rarityGold + rarityPurple, t.catches),
    avgCatchPerSession: t.sessions > 0 ? Math.round(t.catches / t.sessions) : 0,
    avgSessionSecs: t.sessions > 0 ? Math.round(t.durationSecs / t.sessions) : 0,
    speciesCount: fishList.length,
    dailyAvgCatches: dayKeys.length > 0 ? Math.round(t.catches / dayKeys.length) : 0,
    durationSecs: t.durationSecs,
    activeDays: dayKeys.length,
  };

  // 稀有度环：焕彩 / 金 / 紫 / 普通 四段互斥。
  // 焕彩比金色更稀有，排在金色前面；它是独立识别的一类（当前数据里焕彩鱼都属普通），
  // 从普通里扣出，保证总和守恒。
  const radiantCount = t.radiant;
  const normalCount = Math.max(0, t.catches - rarityGold - rarityPurple - radiantCount);
  const rarity = [
    { key: 'radiant', label: '焕彩', count: radiantCount },
    { key: 'gold', label: '金色', count: rarityGold },
    { key: 'purple', label: '紫色', count: rarityPurple },
    { key: 'normal', label: '普通', count: normalCount },
  ];

  const modes = Object.entries(byMode).map(([mode, m]) => ({
    key: mode,
    label: modeLabel(mode),
    ...m,
    perHour: perHour(m.catches, m.durationSecs),
    hookRate: ratio(m.catches, m.casts),
  }));

  return {
    key,
    label,
    seriesMode,
    dayCount: dayKeys.length,
    startDate: dayKeys[0] || null,
    endDate: dayKeys[dayKeys.length - 1] || null,
    // 以实际会话为准：summary 偶尔滞后（刚写入的场次还没汇总），
    // 只看 summary 会误判成「今日暂无记录」
    empty: sessions.length === 0 && t.catches === 0 && t.sessions === 0,
    totals: { ...t, bestPerHour, activeDays: dayKeys.length, rarityGold, rarityPurple },
    raritySplit: { gold: rarityGold, purple: rarityPurple, radiant: radiantCount, normal: normalCount },
    derived,
    fish: fishList,
    rarity,
    modes,
    sessions,
    series,
  };
}

/**
 * @param {object} raw fishing_stats JSON
 * @param {{account?: string}} opts
 */
function buildFishingModel(raw, opts = {}) {
  const maaRunning = opts.maaRunning !== false;
  if (!raw || typeof raw !== 'object') throw new Error('fishing_stats JSON 结构无效');

  const totals = raw.totals || {};
  const daysRaw = raw.days && typeof raw.days === 'object' ? raw.days : {};
  const account = raw.account_key || opts.account || 'default';

  // 稀有度索引：totals.fish 优先，其次每日的 fish_rarity
  const rarityIndex = {};
  for (const day of Object.values(daysRaw)) {
    if (day && day.fish_rarity && typeof day.fish_rarity === 'object') {
      for (const [name, r] of Object.entries(day.fish_rarity)) if (r) rarityIndex[name] = r;
    }
  }
  const fishMap = totals.fish && typeof totals.fish === 'object' ? totals.fish : {};
  for (const [name, info] of Object.entries(fishMap)) {
    if (info && info.rarity) rarityIndex[name] = info.rarity;
  }

  const sortedKeys = Object.keys(daysRaw).sort();
  const today = localDateKey();
  const todayKeys = sortedKeys.includes(today) ? [today] : [];

  // 全局最新一场的开始时间：比它更早、却仍标着 running 的场次视为已中断
  let latestStartedAt = null;
  for (const date of sortedKeys) {
    for (const raw of (daysRaw[date] && daysRaw[date].sessions) || []) {
      if (raw.started_at && (!latestStartedAt || raw.started_at > latestStartedAt)) latestStartedAt = raw.started_at;
    }
  }

  const scopes = {
    today: buildScope({ key: 'today', label: '今日', dayKeys: todayKeys, daysRaw, rarityIndex, latestStartedAt, maaRunning }),
    week: buildScope({ key: 'week', label: '近 7 天', dayKeys: sortedKeys.slice(-7), daysRaw, rarityIndex, latestStartedAt, maaRunning }),
    all: buildScope({ key: 'all', label: '全部', dayKeys: sortedKeys, daysRaw, rarityIndex, latestStartedAt, maaRunning }),
  };

  // 按天 / 按月各建一个视图，供日历与月份筛选使用
  const months = [];
  for (const date of sortedKeys) {
    const m = date.slice(0, 7);
    if (months[months.length - 1] !== m) months.push(m);
    scopes[`day:${date}`] = buildScope({
      key: `day:${date}`,
      label: date.slice(5),
      dayKeys: [date],
      daysRaw,
      rarityIndex,
      latestStartedAt,
      maaRunning,
    });
  }
  for (const m of months) {
    scopes[`month:${m}`] = buildScope({
      key: `month:${m}`,
      label: `${m.slice(0, 4)} 年 ${Number(m.slice(5, 7))} 月`,
      dayKeys: sortedKeys.filter((d) => d.startsWith(m)),
      daysRaw,
      rarityIndex,
      latestStartedAt,
      maaRunning,
    });
  }

  // 补充「最近钓到时间」——总量里才有跨天信息
  for (const scope of Object.values(scopes)) {
    for (const f of scope.fish) {
      const info = fishMap[f.name];
      if (info && info.last_caught_at) f.lastCaughtAt = info.last_caught_at;
    }
  }

  const updatedTs = raw.updated_at ? Date.parse(raw.updated_at) : null;

  return {
    account,
    schemaVersion: raw.schema_version || null,
    updatedAt: raw.updated_at || null,
    updatedTs: Number.isFinite(updatedTs) ? updatedTs : null,
    firstRecordedAt: totals.first_recorded_at || null,
    today,
    todayCounted: todayKeys.length > 0,
    months,
    scopes,
    // 兼容字段：顶层即「全部」
    ...scopes.all,
  };
}

module.exports = {
  buildFishingModel,
  buildScope,
  MODE_LABELS,
  STATUS_LABELS,
  RARITY_LABELS,
  perHour,
  ratio,
  localDateKey,
  gameDayOf,
};
