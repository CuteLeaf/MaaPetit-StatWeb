'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { buildFishingModel, localDateKey } = require('./parsers/fishing');
const { parseLine } = require('./parsers/textlog');
const { parseMessageLine } = require('./parsers/messages');
const { buildPerfModel } = require('./parsers/performance');
const { statSafe, readJson } = require('./utils');

const LOG_FILE_RE = /^\d{4}-\d{2}-\d{2}-\d+\.log$/i;
const MESSAGE_FILE_RE = /^\d{8}-\d+\.log$/i;
const PERF_FILE_RE = /^\d{8}-\d{6}.*\.json$/i;

const INITIAL_LOG_BYTES = 96 * 1024; // 首次读取每个日志的尾部大小
const INITIAL_LOG_FILES = 3; // 首次回填的日志文件数
const INITIAL_MSG_BYTES = 128 * 1024; // 首次读取每个 messages 日志的尾部大小
const INITIAL_MSG_FILES = 3; // 首次回填的 messages 文件数
const PERF_KEEP = 240;

/**
 * 负责扫描 MaaPetit 目录、监听文件变化，并把解析结果写入 Store。
 */
class Monitor {
  constructor({ root, store, logger = console, pollMs = 4000 }) {
    this.root = root;
    this.store = store;
    this.logger = logger;
    this.pollMs = pollMs;
    this.maaRunning = true;

    this.fishingDir = path.join(root, 'config', 'fishing_stats');
    this.logDir = path.join(root, 'debug');
    this.messagesDir = path.join(root, 'debug', 'messages');
    this.perfDir = path.join(root, 'logs', 'performance');

    this.watchers = [];
    this.pollTimer = null;
    this.debounceTimers = new Map();
    this.running = false;

    /** @type {Map<string, {offset:number, mtime:number}>} */
    this.logState = new Map();
    /** @type {Map<string, {offset:number, mtime:number}>} messages 日志读取偏移 */
    this.msgState = new Map();
    /** @type {Map<string, string>} 日志待拼接的不完整行 */
    this.logPending = new Map();
    /** @type {Map<string, number>} 已解析的性能文件 mtime */
    this.perfSeen = new Map();
    /** @type {Map<string, object>} 账号文件摘要缓存（按 mtime） */
    this.accountCache = new Map();
    /** @type {Array<{file:string,data:object}>} */
    this.perfEntries = [];

    this.lastFishingMtime = 0;
    this.lastFishingStamp = null;
    this.lastPerfBuild = 0;
    this.currentAccount = null;
  }

  status(kind, ok, detail = '') {
    const s = { ...(this.store.meta.sourceStatus || {}) };
    s[kind] = { ok, detail, at: new Date().toISOString() };
    this.store.setMeta({ sourceStatus: s });
  }

  start() {
    this.running = true;
    this.store.setMeta({ root: this.root, watching: true });
    this.discover();

    // 初次扫描
    this.scanFishing({ initial: true });
    this.scanLogs({ initial: true });
    this.scanMessages({ initial: true });
    this.scanPerformance({ initial: true });

    this.watchDir(this.fishingDir, 'fishing', { recursive: true });
    this.watchDir(this.logDir, 'log');
    this.watchDir(this.messagesDir, 'messages');
    this.watchDir(this.perfDir, 'perf');

    this.pollTimer = setInterval(() => this.poll(), this.pollMs);
    if (this.pollTimer.unref) this.pollTimer.unref();

    this.store.setMeta({ lastScanAt: new Date().toISOString() });
  }

  stop() {
    this.running = false;
    for (const w of this.watchers) {
      try { w.close(); } catch { /* ignore */ }
    }
    this.watchers = [];
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.store.setMeta({ watching: false });
  }

  discover() {
    const st = statSafe(this.root);
    if (!st) {
      this.store.addError(`数据目录不存在：${this.root}`, 'monitor');
      return;
    }
    const parts = {
      fishing: statSafe(this.fishingDir),
      log: statSafe(this.logDir),
      messages: statSafe(this.messagesDir),
      perf: statSafe(this.perfDir),
    };
    this.status('fishing', !!parts.fishing, parts.fishing ? this.fishingDir : '缺少 config/fishing_stats');
    this.status('log', !!parts.log, parts.log ? this.logDir : '缺少 debug 目录');
    this.status('messages', !!parts.messages, parts.messages ? this.messagesDir : '缺少 debug/messages');
    this.status('perf', !!parts.perf, parts.perf ? this.perfDir : '缺少 logs/performance');

    if (!parts.fishing && !parts.log && !parts.perf) {
      this.store.addError(
        `在 ${this.root} 下未发现 MaaPetit 数据文件（config/fishing_stats、debug、logs/performance）`,
        'monitor',
      );
    }
  }

  watchDir(dir, kind, { recursive = false } = {}) {
    const st = statSafe(dir);
    if (!st || !st.isDirectory()) return;
    try {
      const onEvent = (event, filename) => {
        if (!this.running) return;
        const key = `${kind}:${filename || '*'}`;
        if (this.debounceTimers.has(key)) clearTimeout(this.debounceTimers.get(key));
        this.debounceTimers.set(
          key,
          setTimeout(() => {
            this.debounceTimers.delete(key);
            try {
              if (kind === 'fishing') this.scanFishing();
              else if (kind === 'log') this.scanLogs();
              else if (kind === 'messages') this.scanMessages();
              else this.scanPerformance();
            } catch (err) {
              this.store.addError(`监听回调失败（${kind}）：${err.message}`, 'monitor');
            }
          }, 180),
        );
      };

      let w = null;
      if (recursive) {
        // Windows / macOS 支持递归监听；其它平台会抛错，回退成非递归 + 轮询兜底
        try {
          w = fs.watch(dir, { persistent: true, recursive: true }, onEvent);
        } catch {
          w = null;
        }
      }
      if (!w) w = fs.watch(dir, { persistent: true }, onEvent);

      w.on('error', (err) => this.store.addError(`文件监听中断：${err.message}`, 'monitor'));
      this.watchers.push(w);
    } catch (err) {
      this.store.addError(`无法监听目录 ${dir}：${err.message}`, 'monitor');
    }
  }

  /** 轮询兜底：fs.watch 在部分场景（原子写、网络盘）会漏事件 */
  /** MaaPetit 进程是否在跑；状态变化时立刻重算，让「进行中」及时变成「已中断」 */
  setMaaRunning(running) {
    const next = running !== false;
    if (next === this.maaRunning) return;
    this.maaRunning = next;
    // 强制重新读取：两个缓存标记都要清，否则 mtime 未变会直接 return
    this.lastFishingMtime = 0;
    this.lastFishingStamp = null;
    this.poll();
  }

  poll() {
    if (!this.running) return;
    try {
      this.scanFishing();
      this.scanLogs();
      this.scanMessages();
      this.scanPerformance();
      this.store.setMeta({ lastScanAt: new Date().toISOString() });
    } catch (err) {
      this.store.addError(`轮询扫描失败：${err.message}`, 'monitor');
    }
  }

  // ---------------- 钓鱼统计 ----------------

  // MaaPetit 0.2.6-beta 起把账号数据挪到 config/fishing_stats/<区域>/<账号>.json，
  // 老版本直接放在 config/fishing_stats/*.json，这里两种都兼容（含一层子目录）。
  listFishingFiles() {
    const out = [];
    const collect = (dir) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          // 只下钻一层，避免扫到大目录；跳过明显的备份/导出目录
          if (/^(backup|bak|export|旧|old)$/i.test(ent.name)) continue;
          collect(full);
          continue;
        }
        if (!/\.json$/i.test(ent.name)) continue;
        // 迁移/备份产物不算当前数据
        if (/migrated|\.bak|backup/i.test(ent.name)) continue;
        out.push(full);
      }
    };
    collect(this.fishingDir);
    return out;
  }

  scanFishing({ initial = false } = {}) {
    // 跨日后「今日」区间要重算，否则面板会一直停在昨天
    const todayKey = localDateKey();
    if (this.lastDateKey && this.lastDateKey !== todayKey) {
      this.lastDateKey = todayKey;
      this.lastFishingMtime = 0;
      this.lastFishingStamp = null;
    } else if (!this.lastDateKey) {
      this.lastDateKey = todayKey;
    }

    const files = this.listFishingFiles();
    if (files.length === 0) {
      if (initial) this.status('fishing', false, '目录中没有 .json 统计数据');
      return;
    }

    // 优先锁定上次读到的账号文件；新版本的文件名是纯账号号，而 account_key 形如 CN:100108781，
    // 所以两种写法都要能匹配上。
    let target = files.find((f) => path.basename(f, '.json') === this.currentAccount);
    if (!target && this.currentAccount) {
      target = files.find((f) => String(this.currentAccount).endsWith(path.basename(f, '.json')));
    }
    if (!target) {
      // 没锁定账号时，选「数据最新」的那份（按 updated_at，而不是文件 mtime，
      // 否则刚复制出来的测试账号会抢走默认展示）
      const first = this.describeAccounts()[0];
      target = first ? first.file : files[0];
    }

    const st = statSafe(target);
    if (!st) return;
    if (st.mtimeMs === this.lastFishingMtime && !initial) return;

    const raw = readJson(target, null);
    if (!raw) {
      this.status('fishing', false, `无法解析 ${path.basename(target)}`);
      this.store.addError(`${path.basename(target)} 读取或解析失败（可能正在写入）`, 'fishing');
      return;
    }

    // 内容未变化（同一 updated_at）时跳过重算，避免无意义刷新
    if (raw.updated_at && raw.updated_at === this.lastFishingStamp && !initial) {
      this.lastFishingMtime = st.mtimeMs;
      return;
    }

    try {
      const model = buildFishingModel(raw, { account: path.basename(target, '.json'), maaRunning: this.maaRunning });
      model.file = target;
      this.currentAccount = model.account;
      this.lastFishingMtime = st.mtimeMs;
      this.lastFishingStamp = raw.updated_at || null;
      this.store.setFishing(model);
      this.store.setMeta({ version: this.store.meta.version, ...this.accountMeta(model.account) });
      this.status('fishing', true, `${path.basename(target)} · ${model.updatedAt || '未知更新时间'}`);
    } catch (err) {
      this.status('fishing', false, err.message);
      this.store.addError(`钓鱼统计解析失败：${err.message}`, 'fishing');
    }
  }

  /** 列出可切换的账号（MaaPetit 0.2.6+ 按 UID 分文件存放） */
  describeAccounts() {
    const files = this.listFishingFiles();
    const list = [];
    for (const file of files) {
      const st = statSafe(file);
      if (!st) continue;
      let info = this.accountCache.get(file);
      if (!info || info.mtime !== st.mtimeMs) {
        const raw = readJson(file, null);
        if (!raw) continue;
        const totals = raw.totals || {};
        info = {
          mtime: st.mtimeMs,
          key: raw.account_key || path.basename(file, '.json'),
          name: path.basename(file, '.json'),
          updatedAt: raw.updated_at || null,
          catches: Number(totals.total_catches) || 0,
          sessions: Number(totals.total_sessions) || 0,
        };
        this.accountCache.set(file, info);
      }
      const dirName = path.basename(path.dirname(file));
      list.push({
        ...info,
        file,
        region: dirName === path.basename(this.fishingDir) ? null : dirName,
      });
    }
    list.sort(
      (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || b.mtime - a.mtime,
    );
    return list;
  }

  /** 组装要写进 store.meta 的账号信息，未变化时不重复广播 */
  accountMeta(currentKey) {
    const accounts = this.describeAccounts();
    const pick = currentKey && accounts.some((a) => a.key === currentKey) ? currentKey : accounts[0] && accounts[0].key;
    const prev = this.store.meta;
    const same =
      prev.account === (pick || prev.account) &&
      JSON.stringify(prev.accounts || []) === JSON.stringify(accounts);
    if (same) return {};
    return { account: pick || prev.account, accounts };
  }

  /** 切换到指定账号（key 形如 CN:100108781，也接受纯 UID） */
  setAccount(name) {
    const accounts = this.describeAccounts();
    const hit =
      accounts.find((a) => a.key === name) ||
      accounts.find((a) => a.name === name) ||
      accounts.find((a) => String(a.key).endsWith(`:${name}`));
    if (!hit) return { ok: false, error: `未找到账号 ${name}` };
    this.currentAccount = hit.key;
    this.lastFishingMtime = 0;
    this.lastFishingStamp = null;
    this.store.setMeta({ account: hit.key, accounts });
    this.scanFishing({ initial: true });
    return { ok: true, account: hit.key, name: hit.name };
  }

  // ---------------- 文本日志 ----------------

  listLogFiles() {
    try {
      return fs
        .readdirSync(this.logDir)
        .filter((f) => LOG_FILE_RE.test(f))
        .map((f) => {
          const full = path.join(this.logDir, f);
          const st = statSafe(full);
          return { file: full, name: f, mtime: st ? st.mtimeMs : 0, size: st ? st.size : 0 };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch {
      return [];
    }
  }

  scanLogs({ initial = false } = {}) {
    const logs = this.listLogFiles();
    if (logs.length === 0) {
      if (initial) this.status('log', false, '还没有 debug 日志（MaaPetit 运行后生成）');
      return;
    }

    const backfillSet = new Set(logs.slice(0, INITIAL_LOG_FILES).map((l) => l.file));
    const batch = [];

    for (const log of logs) {
      const known = this.logState.get(log.file);
      if (!known) {
        if (initial) {
          if (!backfillSet.has(log.file)) {
            // 老日志只记录偏移，不入库
            this.logState.set(log.file, { offset: log.size, mtime: log.mtime });
            continue;
          }
          const start = Math.max(0, log.size - INITIAL_LOG_BYTES);
          const events = this.readLogChunk(log.file, start, log.size, { skipFirstPartial: start > 0, backfill: true });
          batch.push(...events);
          this.logState.set(log.file, { offset: log.size, mtime: log.mtime });
        } else {
          // 运行中新出现的日志文件，从头读（通常很小）
          const events = this.readLogChunk(log.file, 0, log.size, { backfill: false });
          batch.push(...events);
          this.logState.set(log.file, { offset: log.size, mtime: log.mtime });
        }
        continue;
      }

      if (log.size < known.offset) {
        // 文件被截断或轮转
        known.offset = 0;
      }
      if (log.size === known.offset && log.mtime === known.mtime) continue;

      const events = this.readLogChunk(log.file, known.offset, log.size, { backfill: false });
      batch.push(...events);
      known.offset = log.size;
      known.mtime = log.mtime;
    }

    if (batch.length > 0) {
      // 去重 + 时间正序
      const seen = new Set();
      const sorted = batch
        .filter((e) => {
          const k = `${e.file}|${e.ts}|${e.kind}|${e.text.slice(0, 40)}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .sort((a, b) => a.ts - b.ts);
      this.store.addEvents(sorted);
      this.store.counters.logLines += sorted.length;
      this.status('log', true, `${logs.length} 个日志文件 · 已解析 ${this.store.counters.logLines} 条事件`);
    }
    this.store.counters.logFiles = logs.length;
  }

  /** debug/messages/*.log：MaaPetit 任务运行时的详细步骤日志（JSON Lines） */
  listMessageFiles() {
    try {
      return fs
        .readdirSync(this.messagesDir)
        .filter((f) => MESSAGE_FILE_RE.test(f))
        .map((f) => {
          const full = path.join(this.messagesDir, f);
          const st = statSafe(full);
          return { file: full, name: f, mtime: st ? st.mtimeMs : 0, size: st ? st.size : 0 };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch {
      return [];
    }
  }

  scanMessages({ initial = false } = {}) {
    const files = this.listMessageFiles();
    if (files.length === 0) {
      if (initial) this.status('messages', false, '还没有 messages 日志（任务运行后生成）');
      return;
    }

    const backfillSet = new Set(files.slice(0, INITIAL_MSG_FILES).map((f) => f.file));
    const batch = [];

    for (const item of files) {
      const known = this.msgState.get(item.file);
      if (!known) {
        if (initial) {
          if (!backfillSet.has(item.file)) {
            this.msgState.set(item.file, { offset: item.size, mtime: item.mtime });
            continue;
          }
          const start = Math.max(0, item.size - INITIAL_MSG_BYTES);
          batch.push(
            ...this.readLogChunk(item.file, start, item.size, {
              skipFirstPartial: start > 0,
              backfill: true,
              parser: parseMessageLine,
            }),
          );
          this.msgState.set(item.file, { offset: item.size, mtime: item.mtime });
        } else {
          batch.push(...this.readLogChunk(item.file, 0, item.size, { parser: parseMessageLine }));
          this.msgState.set(item.file, { offset: item.size, mtime: item.mtime });
        }
        continue;
      }

      if (item.size < known.offset) known.offset = 0; // 文件被截断/清理
      if (item.size === known.offset && item.mtime === known.mtime) continue;

      batch.push(
        ...this.readLogChunk(item.file, known.offset, item.size, { parser: parseMessageLine }),
      );
      known.offset = item.size;
      known.mtime = item.mtime;
    }

    if (batch.length > 0) {
      const seen = new Set();
      const sorted = batch
        .filter((e) => {
          const k = `${e.file}|${e.ts}|${e.text.slice(0, 50)}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .sort((a, b) => a.ts - b.ts);
      this.store.addEvents(sorted);
      this.status('messages', true, `${files.length} 个运行日志 · 实时步骤 ${sorted.length} 条`);
    }
  }

  /**
   * 读取 [start, end) 区间，按行解析。
   * 使用 StringDecoder 保证多字节字符不被截断。
   * parser 默认按 MaaFramework 文本日志解析，messages 日志传入 parseMessageLine。
   */
  readLogChunk(file, start, end, { skipFirstPartial = false, backfill = false, parser = parseLine } = {}) {
    if (end <= start) return [];
    const size = end - start;
    const buf = Buffer.alloc(size);
    try {
      const fd = fs.openSync(file, 'r');
      try {
        let read = 0;
        while (read < size) {
          const n = fs.readSync(fd, buf, read, size - read, start + read);
          if (n <= 0) break;
          read += n;
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return [];
    }

    const decoder = new StringDecoder('utf8');
    let text = this.logPending.get(file) || '';
    text += decoder.write(buf);
    text = text.replace(/\u0000/g, '');

    const lines = text.split('\n');
    // 最后一段可能是不完整行，留到下次拼接（除非已经很长，直接丢弃防止内存膨胀）
    const tail = lines.pop();
    this.logPending.set(file, tail && tail.length < 64 * 1024 ? tail : '');

    const events = [];
    const startIdx = skipFirstPartial && lines.length > 0 ? 1 : 0;
    for (let i = startIdx; i < lines.length; i += 1) {
      const line = lines[i];
      if (backfill && line.length > 4000) continue;
      const ev = parser(line, path.basename(file));
      if (ev) events.push(ev);
    }
    return events;
  }

  // ---------------- 性能日志 ----------------

  scanPerformance({ initial = false } = {}) {
    let files;
    try {
      files = fs
        .readdirSync(this.perfDir)
        .filter((f) => PERF_FILE_RE.test(f))
        .sort();
    } catch {
      return;
    }
    if (files.length === 0) {
      if (initial) this.status('perf', false, '还没有性能记录');
      return;
    }

    const keep = files.slice(-PERF_KEEP);
    let changed = false;

    for (const name of keep) {
      const full = path.join(this.perfDir, name);
      const st = statSafe(full);
      if (!st) continue;
      const seen = this.perfSeen.get(name);
      if (seen !== undefined && seen === st.mtimeMs) continue;
      const data = readJson(full, null);
      if (!data) continue;
      this.perfSeen.set(name, st.mtimeMs);
      const idx = this.perfEntries.findIndex((e) => e.file === name);
      if (idx >= 0) this.perfEntries[idx].data = data;
      else this.perfEntries.push({ file: name, data });
      changed = true;
    }

    if (!changed && !initial) return;

    this.perfEntries.sort((a, b) => a.file.localeCompare(b.file));
    if (this.perfEntries.length > PERF_KEEP) this.perfEntries = this.perfEntries.slice(-PERF_KEEP);

    const model = buildPerfModel(this.perfEntries, { limit: PERF_KEEP });
    this.store.setPerf(model);
    this.store.counters.perfSamples = model.sampleCount;
    this.lastPerfBuild = Date.now();
    this.status(
      'perf',
      true,
      `${files.length} 份记录 · 成功率 ${model.successRate === null ? '—' : `${model.successRate}%`}`,
    );
  }
}

module.exports = { Monitor, LOG_FILE_RE, MESSAGE_FILE_RE, PERF_FILE_RE };
