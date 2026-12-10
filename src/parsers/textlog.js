'use strict';

/**
 * 解析 MaaPetit 的 debug/*.log 文本日志（格式：时间 + 级别 + [模块] + 正文）。
 * 只保留对面板有价值的事件，避免把调度器心跳等噪音灌进来。
 */

const LINE_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,6}))?\s+(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|CRITICAL|FATAL)\s+\[([^\]]*)\]\s?(.*)$/;

const TASK_PATTERNS = [
  { kind: 'task-start', re: /开始执行任务|已开始执行|开始运行任务/ },
  { kind: 'task-done', re: /任务完成|全部任务完成|执行完成|任务已结束/ },
  { kind: 'task-stop', re: /停止任务|停止 Agent|任务已终止/ },
  { kind: 'task-fail', re: /任务失败|执行失败|任务异常/ },
  { kind: 'task-submit', re: /任务已提交/ },
];

/** 噪音：调度器轮询、配置重复保存、停止流程的中间步骤等 */
const NOISE_RE = /^\[调度器\]|跳过本客户端自身触发|保存配置|配置保存成功|已清空前端日志展示|收到 state-changed|停止任务请求已发送|停止 Agent|销毁实例|停止实例|\[task-stop#|MaaFramework 版本|获取 MaaFramework|检查 MaaFramework|控制器配置|Agent 配置|资源加载请求已发送|控制器连接请求已发送|加载资源|创建实例/;

function toLocalTs(y, mo, d, h, mi, s, ms) {
  return new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
    ms ? Number(String(ms).padEnd(3, '0').slice(0, 3)) : 0,
  ).getTime();
}

function extractInstance(text) {
  // 形式一：实例 maapetit-exploration: 开始执行任务
  let m = text.match(/实例\s+([^:：,，]+?)\s*[:：]/);
  if (m) return m[1].trim();
  // 形式二：停止 Agent, 实例: maapetit-exploration
  m = text.match(/实例\s*[:：]\s*([^\s,，]+)/);
  if (m) return m[1].trim();
  return null;
}

/**
 * @param {string} line 单行日志
 * @param {string} [file] 来源文件名
 * @returns {object|null} 事件对象，null 表示忽略
 */
function parseLine(line, file) {
  const text = String(line).replace(/\r$/, '').trim();
  if (!text) return null;

  const m = LINE_RE.exec(text);
  if (!m) return null;

  const [, y, mo, d, h, mi, s, ms, levelRaw, module, body = ''] = m;
  const level = levelRaw.startsWith('WARN') ? 'WARN' : levelRaw;
  const ts = toLocalTs(y, mo, d, h, mi, s, ms);
  const instance = extractInstance(body);

  if (NOISE_RE.test(body)) return null;

  let kind = null;
  for (const p of TASK_PATTERNS) {
    if (p.re.test(body)) {
      kind = p.kind;
      break;
    }
  }

  if (level === 'ERROR' || level === 'CRITICAL' || level === 'FATAL') {
    kind = 'error';
  } else if (level === 'WARN' && !kind) {
    kind = 'warn';
  }

  if (!kind) {
    if (/窗口已显示|MaaFramework 版本|启动成功/.test(body)) kind = 'app';
    else if (/程序退出|应用退出|关闭程序/.test(body)) kind = 'app-exit';
    else return null;
  }

  // 提交事件量大且信息量低，不进入面板
  if (kind === 'task-submit') return null;

  const titleMap = {
    'task-start': '开始任务',
    'task-done': '任务完成',
    'task-stop': '停止任务',
    'task-fail': '任务失败',
    error: '错误',
    warn: '警告',
    app: '程序事件',
    'app-exit': '程序退出',
  };

  return {
    ts,
    at: new Date(ts).toISOString(),
    time: `${h}:${mi}:${s}`,
    date: `${y}-${mo}-${d}`,
    level,
    module,
    kind,
    instance,
    title: titleMap[kind] || kind,
    text: body.slice(0, 400),
    file: file || null,
  };
}

module.exports = { parseLine, LINE_RE };
