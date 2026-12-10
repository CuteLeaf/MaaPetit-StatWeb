'use strict';

/**
 * 解析 MaaPetit 的 debug/messages/*.log（JSON Lines）。
 * 这是任务运行时的详细日志：识别结果、定位坐标、抛竿/咬钩、进食、做菜等逐步消息。
 * 每行形如 { timestamp, pid, action, message, display }。
 */

/** 心跳类噪音：每天消息任务都会写一条 MaaPetit ready，不必展示 */
const NOISE_RE = /^MaaPetit ready$/i;

const ACTION_LABELS = {
  MaaPetit_Exploration: '探索',
  MaaPetit_AutoCook: '自动做菜',
  MaaPetit_CoastalFishing: '海岸钓鱼',
  MaaPetit_Fishing: '定点钓鱼',
  MaaPetit_BazaarBridgeFishing: '绕桥钓鱼',
  MaaPetit_Assist_Fishing: '辅助钓鱼',
  MaaPetit_Assist_Cooking: '辅助做菜',
  MaaPetit_DailyRoutine: '日常',
  MaaPetit_Daily_Action: '日常操作',
  MaaPetit_ClaimBazaarDaily: '街市日常',
  MaaPetit_Daily_Message: '消息',
};

const KIND_TITLE = {
  stop: '停止',
  fail: '异常',
  fish: '钓鱼',
  done: '完成',
  log: '日志',
};

/** 根据日志正文判断事件类别，用于时间线圆点配色 */
function classify(text) {
  const t = String(text);
  if (/安全停止|已停止|已暂停|已关闭|停止任务/.test(t)) return 'stop';
  if (/失败|错误|异常|无法|缺少|不可用|未能确认/.test(t)) return 'fail';
  // 「已启动/正在启动」类先归完成，避免正文里含「提竿/咬钩」被误判成钓鱼事件
  if (/启动/.test(t)) return 'done';
  if (/抛竿|咬钩|收线|提竿|收竿|鱼影|钓获|巡逻|赶海|捕虫|瞄准/.test(t)) return 'fish';
  if (/已完成|完成|成功|就绪|ready/.test(t)) return 'done';
  return 'log';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * @param {string} line JSON 行
 * @param {string} [file] 来源文件名
 * @returns {object|null} 事件对象，null 表示忽略
 */
function parseMessageLine(line, file) {
  const raw = String(line).replace(/\r$/, '').trim();
  if (!raw) return null;

  let rec;
  try {
    rec = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!rec || typeof rec !== 'object') return null;

  const ts = Date.parse(rec.timestamp);
  if (!Number.isFinite(ts)) return null;

  const message = String(rec.message || rec.display || '').trim();
  if (!message) return null;
  if (NOISE_RE.test(message)) return null;

  const action = rec.action || null;
  const kind = classify(message);
  const d = new Date(ts);

  return {
    ts,
    at: d.toISOString(),
    time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`,
    date: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    level: 'INFO',
    module: action,
    kind,
    instance: null,
    title: KIND_TITLE[kind] || '日志',
    actionLabel: ACTION_LABELS[action] || action || '',
    text: message.slice(0, 400),
    file: file || null,
  };
}

module.exports = { parseMessageLine, classify };
