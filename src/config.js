'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readJson, exists } = require('./utils');

const isSea = (() => {
  try {
    return require('node:sea').isSea() === true;
  } catch {
    return false;
  }
})();

/** 程序所在目录：打包后是 exe 目录，开发时是项目根目录 */
const APP_DIR = isSea ? path.dirname(process.execPath) : path.resolve(__dirname, '..');

const CONFIG_NAME = 'maapetit-stat.config.json';
const LOCAL_DIR = path.join(APP_DIR, '.runtime');

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** 配置写在哪里：优先便携（exe 同目录），不可写时退到 LOCALAPPDATA */
function resolveConfigPath() {
  const portable = path.join(APP_DIR, CONFIG_NAME);
  if (exists(portable)) return portable;
  try {
    fs.accessSync(APP_DIR, fs.constants.W_OK);
    return portable;
  } catch {
    const fallbackDir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'MaaPetitStat');
    ensureDir(fallbackDir);
    return path.join(fallbackDir, CONFIG_NAME);
  }
}

const DEFAULTS = {
  dir: null,
  port: 7788,
  host: '0.0.0.0',
  openBrowser: true,
  lastAccount: null,
  recentLimit: 400,
};

function loadConfig() {
  const file = resolveConfigPath();
  const data = readJson(file, {}) || {};
  return { ...DEFAULTS, ...data, __file: file };
}

function saveConfig(patch) {
  const file = resolveConfigPath();
  const current = readJson(file, {}) || {};
  const next = { ...DEFAULTS, ...current, ...patch };
  delete next.__file;
  try {
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
    return { ok: true, file };
  } catch (err) {
    return { ok: false, file, error: err.message };
  }
}

/** 运行时状态目录（记录日志读取偏移，避免重复统计） */
function runtimeDir() {
  const portable = LOCAL_DIR;
  if (ensureDir(portable)) {
    try {
      fs.accessSync(portable, fs.constants.W_OK);
      return portable;
    } catch {
      /* fall through */
    }
  }
  const fallback = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'MaaPetitStat');
  ensureDir(fallback);
  return fallback;
}

module.exports = { APP_DIR, isSea, loadConfig, saveConfig, runtimeDir, resolveConfigPath, DEFAULTS };
