'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readJson, statSafe, exists } = require('./utils');

/** 一个合法 MaaPetit 根目录至少要有其中若干项 */
const MARKERS = ['MaaPetit.exe', 'interface.json', 'config', 'resource', 'tasks', 'maafw'];

/** 该目录像不像 MaaPetit 安装目录 */
function scoreDir(dir) {
  const s = statSafe(dir);
  if (!s || !s.isDirectory()) return { score: 0, markers: [] };
  const markers = MARKERS.filter((m) => exists(path.join(dir, m)));
  let score = markers.length;
  if (exists(path.join(dir, 'MaaPetit.exe'))) score += 3;
  if (exists(path.join(dir, 'config', 'fishing_stats'))) score += 5;
  if (exists(path.join(dir, 'interface.json'))) score += 2;
  return { score, markers, mtime: s.mtimeMs };
}

function readVersion(dir) {
  const iface = readJson(path.join(dir, 'interface.json'), null);
  if (iface && typeof iface.version === 'string') return iface.version;
  const m = path.basename(dir).match(/v?(\d+\.\d+\.\d+)/i);
  return m ? m[1] : null;
}

/** 列出直接子目录 */
function childDirs(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => path.join(dir, e.name));
}

/**
 * 解析用户给定的路径，定位真正的 MaaPetit 安装根目录。
 * 支持：直接选中版本目录、选中 `...\Games\MaaPetit` 这类父目录，
 *       甚至选中某个盘符根（会在两层内搜索）。
 * @returns {{ok:boolean, root:string|null, version:string|null, input:string, reason?:string, candidates:string[]}}
 */
function resolveMaaPetitRoot(input) {
  const raw = String(input || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) {
    return { ok: false, root: null, version: null, input: raw, reason: '未提供目录', candidates: [] };
  }

  const abs = path.resolve(raw);
  const stat = statSafe(abs);
  if (!stat) {
    return { ok: false, root: null, version: null, input: abs, reason: `目录不存在：${abs}`, candidates: [] };
  }
  if (!stat.isDirectory()) {
    return { ok: false, root: null, version: null, input: abs, reason: `不是文件夹：${abs}`, candidates: [] };
  }

  const direct = scoreDir(abs);
  if (direct.score >= 3) {
    return { ok: true, root: abs, version: readVersion(abs), input: abs, candidates: [abs], direct: true };
  }

  // 向下找两层：...\MaaPetit -> MaaPetit-v0.1.11-win-x86_64
  const candidates = [];
  for (const l1 of childDirs(abs)) {
    const s1 = scoreDir(l1);
    if (s1.score >= 3) {
      candidates.push({ dir: l1, ...s1, depth: 1 });
      continue;
    }
    for (const l2 of childDirs(l1)) {
      const s2 = scoreDir(l2);
      if (s2.score >= 3) candidates.push({ dir: l2, ...s2, depth: 2 });
    }
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      root: null,
      version: null,
      input: abs,
      reason: `在 ${abs} 中未找到 MaaPetit 安装目录（应包含 MaaPetit.exe 或 config 文件夹）`,
      candidates: [],
    };
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.mtime || 0) - (a.mtime || 0);
  });

  const best = candidates[0];
  return {
    ok: true,
    root: best.dir,
    version: readVersion(best.dir),
    input: abs,
    direct: false,
    candidates: candidates.map((c) => c.dir),
  };
}

/** 本机存在的盘符，如 ["C:\\", "D:\\"] */
function listDrives() {
  if (process.platform !== 'win32') return ['/'];
  const drives = [];
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const root = `${letter}:\\`;
    if (exists(root)) drives.push(root);
  }
  return drives;
}

/** 选择框 / 浏览器的初始位置：上次用过的目录，否则第一个盘符 */
function defaultBrowsePath(lastDir) {
  if (lastDir && exists(lastDir)) return lastDir;
  return listDrives()[0] || os.homedir();
}

module.exports = {
  resolveMaaPetitRoot,
  listDrives,
  defaultBrowsePath,
  scoreDir,
  readVersion,
  MARKERS,
};
