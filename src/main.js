'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const { Store } = require('./store');
const { Updater } = require('./updater');
const { getMaaWeb } = require('./maaweb');
const { isMaaPetitRunning } = require('./process-watch');
const { Monitor } = require('./watcher');
const { createHttpServer } = require('./server');
const { loadConfig, saveConfig, APP_DIR, isSea } = require('./config');
const { resolveMaaPetitRoot, scoreDir, readVersion, defaultBrowsePath } = require('./discover');
const {
  exists,
  lanAddresses,
  listenWithFallback,
  openBrowser,
  pickFolderNative,
  validPort,
  formatClock,
} = require('./utils');

const { version: VERSION } = require('../package.json');
const APP_NAME = 'MaaPetit 实时数据看板';

// ---------------- 命令行 ----------------

function parseArgs(argv) {
  const out = { dir: null, port: null, host: null, open: true, help: false, account: null, once: false, update: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--no-open') out.open = false;
    else if (a === '--open') out.open = true;
    else if (a === '--once') out.once = true;
    else if (a === '--no-update') out.update = false;
    else if (a === '--dir' || a === '-d') out.dir = argv[++i] || null;
    else if (a === '--port' || a === '-p') out.port = argv[++i] || null;
    else if (a === '--host') out.host = argv[++i] || null;
    else if (a === '--account') out.account = argv[++i] || null;
    else if (!a.startsWith('-') && !out.dir) out.dir = a;
  }
  return out;
}

function printHelp() {
  console.log(`
${APP_NAME} v${VERSION}

用法：
  MaaPetitStat.exe [目录] [选项]

选项：
  -d, --dir <路径>     指定 MaaPetit 安装目录（默认自动扫描常见位置，找不到会让你选）
  -p, --port <端口>    本地服务端口，默认 7788，被占用时自动顺延
      --host <地址>    监听地址，默认 0.0.0.0（允许局域网访问）
      --account <名>   指定统计数据文件名（默认自动选择最新的账号文件）
      --no-open        启动后不自动打开浏览器
      --no-update      不检查 GitHub 上的新版本
  -h, --help           显示本帮助

示例：
  MaaPetitStat.exe --dir "E:\\Games\\MaaPetit" --port 7788
`);
}

// ---------------- 主控制器 ----------------

class App {
  constructor({ store, config, args }) {
    this.store = store;
    this.config = config;
    this.args = args;
    this.monitor = null;
    this.updater = null;
    this.server = null;
    this.port = null;
    this.host = args.host || config.host || '0.0.0.0';
    this.startedAt = Date.now();
    this.boundRoot = null;
  }

  localInfo() {
    const addrs = lanAddresses();
    const primary = addrs[0] || null;
    return {
      name: APP_NAME,
      version: VERSION,
      port: this.port,
      host: this.host,
      localUrl: this.port ? `http://127.0.0.1:${this.port}` : null,
      primaryUrl: primary && this.port ? `http://${primary.address}:${this.port}` : this.localInfoFallback(),
      addresses: addrs.map((a) => ({
        ...a,
        url: this.port ? `http://${a.address}:${this.port}` : null,
      })),
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      startedAt: new Date(this.startedAt).toISOString(),
      hostname: os.hostname(),
      pid: process.pid,
      packaged: isSea,
      appDir: APP_DIR,
      root: this.boundRoot,
    };
  }

  localInfoFallback() {
    return this.port ? `http://127.0.0.1:${this.port}` : null;
  }

  /** 启动监听与 HTTP 服务 */
  async bootstrap() {
    const dirArg = this.args.dir || this.config.dir || '';
    const resolved = await this.resolveDirectory(dirArg, { interactive: true });
    if (!resolved.ok) {
      this.fatal(resolved.reason || '无法定位 MaaPetit 安装目录');
      return false;
    }

    this.boundRoot = resolved.root;
    this.store.setMeta({
      root: resolved.root,
      inputDir: resolved.input,
      version: resolved.version,
      account: this.args.account || this.config.lastAccount || null,
    });
    if (this.args.account) this.monitorAccount = this.args.account;

    // 监听目录
    this.startMonitor();

    // 端口：优先 --port / 配置 / 7788
    const desiredPort = validPort(this.args.port || this.config.port) || 7788;
    this.server = createHttpServer(this);
    try {
      const { port } = await listenWithFallback(this.server, this.host, desiredPort);
      this.port = port;
    } catch (err) {
      this.store.addError(`本地服务启动失败：${err.message}`, 'server');
      this.fatal(`本地服务启动失败：${err.message}`);
      return false;
    }

    saveConfig({ dir: resolved.root, port: this.port, host: this.host });
    this.printBanner(resolved);

    this.refreshProcess();
    const procTimer = setInterval(() => this.refreshProcess(), 12 * 1000);
    if (procTimer.unref) procTimer.unref();

    this.refreshMaaWeb();
    const maaTimer = setInterval(() => this.refreshMaaWeb(), 30 * 1000);
    if (maaTimer.unref) maaTimer.unref();

    if (this.args.update !== false) {
      this.updater = new Updater({ store: this.store, currentVersion: VERSION });
      this.updater.start();
    }

    if (this.args.open) {
      setTimeout(() => openBrowser(`http://127.0.0.1:${this.port}`), 350);
    }
    return true;
  }

  /**
   * 定位目录：命令行/配置里的路径有效就直接用；
   * 没配置（首次运行）或已失效，就弹选择框让用户选，选完写进配置记住。
   */
  /** 检测 MaaPetit.exe 是否在跑；状态变化时让监控器重新计算会话状态 */
  async refreshProcess() {
    try {
      const running = await isMaaPetitRunning();
      if (this.lastProcRunning === running) return;
      this.lastProcRunning = running;
      if (this.monitor) this.monitor.setMaaRunning(running);
      this.store.setMeta({ maaPetit: { running } });
    } catch {
      /* 查询失败就保持原状态 */
    }
  }

  /** 读取 MaaPetit（MXU）的 WebUI 设置，放进 meta 供面板显示入口 */
  async refreshMaaWeb() {
    try {
      const info = await getMaaWeb(this.boundRoot);
      this.store.setMeta({ maaWeb: info });
    } catch {
      /* 读不到就算了，不影响面板 */
    }
  }

  async resolveDirectory(input, { interactive = true } = {}) {
    let result = null;
    if (input) {
      result = resolveMaaPetitRoot(input);
      if (result.ok) return result;
    }

    if (interactive && process.platform === 'win32' && process.stdout.isTTY) {
      console.log('');
      if (result) {
        console.log(`⚠  上次使用的目录已不可用：${result.reason}`);
        console.log('   请重新选择 MaaPetit 安装目录…');
      } else {
        console.log('首次运行：请选择 MaaPetit 安装目录（包含 MaaPetit.exe 或 config 文件夹）…');
      }

      const pick = await pickFolderNative(defaultBrowsePath(this.config.dir));
      if (pick.ok && pick.path) {
        const picked = resolveMaaPetitRoot(pick.path);
        if (picked.ok) return picked;
        console.log(`   所选目录不可用：${picked.reason}`);
      } else if (pick.canceled) {
        console.log('   已取消选择');
      } else if (pick.error) {
        console.log(`   文件夹选择框不可用：${pick.error}`);
        console.log('   可以在下面直接粘贴路径，或用 --dir 参数指定。');
      }

      if (process.stdin.isTTY) {
        const typed = await promptLine('直接粘贴 MaaPetit 安装目录（回车退出）：');
        if (typed) {
          const manual = resolveMaaPetitRoot(typed);
          if (manual.ok) return manual;
          console.log(`   该目录不可用：${manual.reason}`);
        }
      }
    }

    return {
      ok: false,
      reason: result ? result.reason : '未指定 MaaPetit 安装目录',
      input,
    };
  }

  startMonitor() {
    if (this.monitor) this.monitor.stop();
    this.monitor = new Monitor({
      root: this.boundRoot,
      store: this.store,
      pollMs: 4000,
    });
    if (this.monitorAccount) this.monitor.currentAccount = this.monitorAccount;
    if (this.lastProcRunning === false) this.monitor.maaRunning = false;
    this.monitor.start();
  }

  /** 切换数据目录（供面板与命令行共用） */
  async switchDirectory(dir) {
    const resolved = resolveMaaPetitRoot(dir);
    if (!resolved.ok) {
      return { ok: false, error: resolved.reason || '目录无效', input: dir };
    }
    if (resolved.root === this.boundRoot) {
      return { ok: true, root: resolved.root, unchanged: true, version: resolved.version };
    }

    this.monitor?.stop();
    this.store.fishing = null;
    this.store.perf = null;
    this.store.events = [];
    this.store.counters.fishingUpdates = 0;
    this.store.counters.logLines = 0;
    this.store.counters.perfSamples = 0;

    this.boundRoot = resolved.root;
    this.store.setMeta({ root: resolved.root, inputDir: resolved.input, version: resolved.version, account: null, accounts: [] });
    this.startMonitor();

    const saved = saveConfig({ dir: resolved.root });
    if (!saved.ok) this.store.addError(`配置保存失败：${saved.error}`, 'config');

    console.log(`[${formatClock()}] 已切换数据目录 -> ${resolved.root}`);
    return { ok: true, root: resolved.root, version: resolved.version };
  }

  async pickDirectory() {
    const pick = await pickFolderNative(defaultBrowsePath(this.boundRoot || this.config.dir));
    if (!pick.ok) {
      return { ok: false, canceled: !!pick.canceled, error: pick.error || '未选择目录' };
    }
    return this.switchDirectory(pick.path);
  }

  async rescan() {
    if (!this.monitor) return { ok: false, error: '监听尚未启动' };
    this.monitor.lastFishingMtime = 0;
    this.monitor.lastFishingStamp = null;
    this.monitor.logState.clear();
    this.monitor.logPending.clear();
    this.monitor.perfSeen.clear();
    this.monitor.perfEntries = [];
    this.monitor.accountCache.clear();
    this.store.events = [];
    this.monitor.scanFishing({ initial: true });
    this.monitor.scanLogs({ initial: true });
    this.monitor.scanPerformance({ initial: true });
    return { ok: true };
  }

  /** 切换要展示的账号（UID） */
  async switchAccount(name) {
    if (!this.monitor) return { ok: false, error: '监听尚未启动' };
    if (!name) return { ok: false, error: '未指定账号' };
    const result = this.monitor.setAccount(name);
    if (!result.ok) return result;
    const saved = saveConfig({ lastAccount: result.account });
    if (!saved.ok) this.store.addError(`配置保存失败：${saved.error}`, 'config');
    console.log(`[${formatClock()}] 已切换账号 -> ${result.account}`);
    return result;
  }

  browse(target) {
    // 空路径 -> 列出盘符，方便从「此电脑」开始浏览
    if (!target || !String(target).trim()) {
      const drives = [];
      for (let code = 65; code <= 90; code += 1) {
        const letter = String.fromCharCode(code);
        const root = `${letter}:\\`;
        if (exists(root)) {
          drives.push({ name: `${letter}:`, path: root, isMaaPetit: false, isDrive: true, version: null });
        }
      }
      return { ok: true, path: '', parent: null, entries: drives, root: true };
    }

    const start = path.resolve(String(target).trim());
    const entries = [];
    try {
      for (const d of fs.readdirSync(start, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const full = path.join(start, d.name);
        // 只做轻量判断（看有无 MaaPetit.exe / config），不下钻，
        // 否则盘符根这种大目录会递归探测上千次，接口直接卡死。
        const hit = scoreDir(full);
        const isRoot = hit.score >= 3;
        entries.push({
          name: d.name,
          path: full,
          isMaaPetit: isRoot,
          version: isRoot ? readVersion(full) : null,
        });
      }
    } catch (err) {
      return { ok: false, error: err.message, path: start, parent: null, entries: [] };
    }
    const parent = path.dirname(start);
    entries.sort((a, b) => Number(b.isMaaPetit) - Number(a.isMaaPetit) || a.name.localeCompare(b.name, 'zh-CN'));
    return { ok: true, path: start, parent: parent === start ? null : parent, entries: entries.slice(0, 300) };
  }

  printBanner(resolved) {
    const info = this.localInfo();
    const line = '─'.repeat(52);
    const status = this.store.meta.sourceStatus || {};
    const mark = (k) => (status[k] && status[k].ok ? '✓' : '·');
    const lanList = info.addresses.filter((a) => !a.virtual).slice(0, 3);
    const lan = lanList.length > 0 ? lanList[0].url : '（未检测到局域网地址）';

    console.log('');
    console.log(`  ${APP_NAME}  v${VERSION}`);
    console.log(`  ${line}`);
    console.log(`  数据目录   ${resolved.root}`);
    if (resolved.version) console.log(`  安装版本   ${resolved.version}`);
    console.log(`  本机访问   ${info.localUrl}`);
    console.log(`  局域网     ${lan}`);
    if (lanList.length > 1) {
      for (const a of lanList.slice(1)) console.log(`             ${a.url}   (${a.name})`);
    }
    console.log(`  监听源     ${mark('fishing')} 钓鱼统计   ${mark('log')} 运行日志   ${mark('perf')} 性能记录`);
    console.log(`  ${line}`);
    console.log('  手机 / 平板与电脑连同一 WiFi，浏览器打开「局域网」地址即可查看。');
    console.log('  按 Ctrl+C 退出。');
    console.log('');
  }

  fatal(message) {
    this.store.addError(message, 'startup');
    console.error('');
    console.error(`  ✖ 启动失败：${message}`);
    console.error('    可用 --dir "路径" 指定 MaaPetit 安装目录，或加 --help 查看用法。');
    console.error('');
  }

  async shutdown() {
    this.monitor?.stop();
    this.updater?.stop();
    if (this.server) {
      await new Promise((resolve) => this.server.close(resolve));
    }
  }
}

function promptLine(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** 检测端口上是否已有本程序实例在跑 */
function probeExisting(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 800 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (data && data.ok && data.root) resolve(data);
          else resolve(null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const config = loadConfig();
  const store = new Store();
  const app = new App({ store, config, args });

  // 已有实例在同一端口上运行时，直接复用，避免开一堆服务
  const desiredPort = validPort(args.port || config.port) || 7788;
  const existing = await probeExisting(desiredPort);
  if (existing && !args.dir) {
    const url = `http://127.0.0.1:${desiredPort}`;
    console.log(`已有一个实例在运行（数据目录 ${existing.root}），已为你打开 ${url}`);
    if (args.open) openBrowser(url);
    return;
  }

  const ok = await app.bootstrap();
  if (!ok) {
    process.exitCode = 1;
    if (!process.stdout.isTTY) return;
    // 双击运行时保留窗口，方便看到错误信息
    if (isSea) await promptLine('按回车键关闭窗口…');
    return;
  }

  store.on('change', (kinds) => {
    if (!kinds.includes('error')) return;
    const last = store.errors[store.errors.length - 1];
    if (last) console.warn(`[${formatClock()}] ⚠ ${last.message}`);
  });

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    console.log('\n正在退出…');
    await app.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
  process.on('uncaughtException', (err) => {
    store.addError(`未捕获异常：${err.message}`, 'crash');
    console.error(err);
  });
}

main().catch((err) => {
  console.error('启动异常：', err);
  process.exit(1);
});

module.exports = { App, main, parseArgs, VERSION };
