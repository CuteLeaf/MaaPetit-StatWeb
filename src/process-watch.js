'use strict';

/**
 * 监控 MaaPetit.exe 是否还在跑。
 * MaaPetit 退出后不会再更新 fishing_stats，会话会一直卡在 running，
 * 所以面板要能主动发现「进程没了」并把进行中的场次判为中断。
 */

const { execFile } = require('node:child_process');

let cache = { at: 0, running: true };
const CACHE_MS = 8000;

/** @returns {Promise<boolean|null>} null 表示这次没查成 */
function query() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve(null);
      return;
    }
    execFile(
      'tasklist',
      ['/FI', 'IMAGENAME eq MaaPetit.exe', '/NH', '/FO', 'CSV'],
      { timeout: 4000, windowsHide: true },
      (err, stdout) => {
        // 查询失败（超时、被拦截等）时返回 null，由调用方沿用上次结论，避免状态乱跳
        if (err) return resolve(null);
        resolve(/"MaaPetit\.exe"/i.test(String(stdout || '')));
      },
    );
  });
}

async function isMaaPetitRunning() {
  const now = Date.now();
  if (now - cache.at < CACHE_MS) return cache.running;

  const result = await query();
  if (result !== null) cache = { at: now, running: result };
  else cache = { at: now, running: cache.running };

  return cache.running;
}

module.exports = { isMaaPetitRunning };
