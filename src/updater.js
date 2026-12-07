'use strict';

/**
 * 版本更新检查：向 GitHub 查询最新 Release / Tag，和本地版本比较。
 * 由服务端统一发起（所有客户端共享结果），避免每个浏览器都去打 GitHub API。
 * 任何失败都静默处理——断网时面板不该多出一个红条。
 */

const REPO = 'CuteLeaf/MaaPetit-StatWeb';
const API = 'https://api.github.com';

/** "v1.2.3" -> [1,2,3] */
function parseVersion(input) {
  return String(input || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[.\-+_]/)
    .map((part) => {
      const n = parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

/** a > b 返回 1，相等 0，a < b 返回 -1 */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

async function fetchJson(url, timeoutMs = 8000) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'MaaPetit-StatWeb',
      Accept: 'application/vnd.github+json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return { ok: false, status: res.status };
  return { ok: true, data: await res.json() };
}

class Updater {
  constructor({ store, currentVersion, intervalMs = 60 * 60 * 1000, logger = console }) {
    this.store = store;
    this.currentVersion = currentVersion;
    this.intervalMs = intervalMs;
    this.logger = logger;
    this.timers = [];
    this.running = false;
    this.busy = false;
    this.lastResult = null;
  }

  start() {
    this.running = true;
    this.store.setMeta({
      update: {
        current: this.currentVersion,
        latest: null,
        hasUpdate: false,
        url: `https://github.com/${REPO}/releases`,
        status: 'pending',
        checkedAt: null,
      },
    });

    // 启动后稍等再查，不耽误面板首屏
    const first = setTimeout(() => this.check(), 6000);
    const loop = setInterval(() => this.check(), this.intervalMs);
    if (first.unref) first.unref();
    if (loop.unref) loop.unref();
    this.timers = [first, loop];
  }

  stop() {
    this.running = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  async check() {
    if (!this.running || this.busy) return this.lastResult;
    this.busy = true;
    try {
      const result = await this.queryLatest();
      this.lastResult = result;
      this.store.setMeta({ update: result });
      if (result.hasUpdate) {
        this.logger.log(`发现新版本 ${result.latest}（当前 ${this.currentVersion}）：${result.url}`);
      }
      return result;
    } catch (err) {
      // DNS 失败、超时、被墙……都当作「暂时查不到」，不提示用户
      const result = {
        current: this.currentVersion,
        latest: null,
        hasUpdate: false,
        url: `https://github.com/${REPO}/releases`,
        status: 'offline',
        error: err.message,
        checkedAt: new Date().toISOString(),
      };
      this.lastResult = result;
      this.store.setMeta({ update: result });
      return result;
    } finally {
      this.busy = false;
    }
  }

  async queryLatest() {
    // 优先 Release（正式发布），没有 Release 时退到最新的 tag
    const release = await fetchJson(`${API}/repos/${REPO}/releases/latest`);
    if (release.ok && release.data && release.data.tag_name) {
      const tag = release.data.tag_name;
      return this.buildResult(tag, release.data.html_url, release.data.published_at, release.data.name);
    }

    const tags = await fetchJson(`${API}/repos/${REPO}/tags?per_page=1`);
    if (tags.ok && Array.isArray(tags.data) && tags.data.length > 0 && tags.data[0].name) {
      const tag = tags.data[0].name;
      return this.buildResult(tag, `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`, null, tag);
    }

    // 仓库还没有任何 tag / release
    return {
      current: this.currentVersion,
      latest: null,
      hasUpdate: false,
      url: `https://github.com/${REPO}/releases`,
      status: release.status === 404 || tags.status === 404 ? 'none' : 'error',
      checkedAt: new Date().toISOString(),
    };
  }

  buildResult(tag, url, publishedAt, name) {
    const latest = String(tag).replace(/^v/i, '');
    const hasUpdate = compareVersions(latest, this.currentVersion) > 0;
    return {
      current: this.currentVersion,
      latest,
      tag,
      name: name || tag,
      hasUpdate,
      url: url || `https://github.com/${REPO}/releases`,
      publishedAt: publishedAt || null,
      status: 'ok',
      checkedAt: new Date().toISOString(),
    };
  }
}

module.exports = { Updater, compareVersions, parseVersion, REPO };
