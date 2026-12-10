'use strict';

const EventEmitter = require('node:events');

const MAX_EVENTS = 1000;
const MAX_ERRORS = 30;

/**
 * 运行期数据仓库：解析结果进这里，面板通过 snapshot 读取，变更通过 SSE 广播。
 */
class Store extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(20);
    this.meta = {
      root: null,
      inputDir: null,
      version: null,
      account: null,
      startedAt: Date.now(),
      lastScanAt: null,
      watching: false,
      sourceStatus: {},
    };
    this.fishing = null;
    this.perf = null;
    this.events = [];
    this.errors = [];
    this.counters = {
      logLines: 0,
      logFiles: 0,
      perfSamples: 0,
      fishingUpdates: 0,
      lastDataAt: null,
    };
    this._pending = null;
    this._timer = null;
    this._seq = 0;
  }

  setMeta(patch) {
    Object.assign(this.meta, patch);
    this.touch('meta');
  }

  setFishing(model) {
    this.fishing = model;
    this.counters.fishingUpdates += 1;
    if (model && model.updatedAt) this.counters.lastDataAt = Date.now();
    this.touch('fishing');
  }

  setPerf(model) {
    this.perf = model;
    this.touch('perf');
  }

  addEvents(batch) {
    if (!batch || batch.length === 0) return;
    for (const ev of batch) {
      this._seq += 1;
      ev.seq = this._seq;
      this.events.push(ev);
    }
    if (this.events.length > MAX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_EVENTS);
    }
    this.counters.lastDataAt = Date.now();
    this.touch('events');
  }

  addError(message, scope = 'runtime') {
    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      at: new Date().toISOString(),
      scope,
      message: String(message).slice(0, 500),
    };
    this.errors.push(item);
    if (this.errors.length > MAX_ERRORS) this.errors.shift();
    this.touch('error');
    return item;
  }

  clearErrors() {
    this.errors = [];
    this.touch('error');
  }

  touch(kind) {
    if (!this._pending) this._pending = new Set();
    this._pending.add(kind);
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      const kinds = this._pending ? [...this._pending] : [];
      this._pending = null;
      this.emit('change', kinds);
    }, 260);
  }

  /** 面板使用的完整快照 */
  snapshot() {
    return {
      meta: this.meta,
      fishing: this.fishing,
      perf: this.perf,
      events: this.events.slice(-200),
      errors: this.errors,
      counters: this.counters,
      generatedAt: new Date().toISOString(),
    };
  }
}

module.exports = { Store, MAX_EVENTS };
