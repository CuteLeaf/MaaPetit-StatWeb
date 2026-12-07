'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

/** 虚拟网卡名称特征，局域网地址展示时降权 */
const VIRTUAL_IFACE = /(vmware|virtualbox|vbox|hyper-?v|vethernet|docker|wsl|loopback|tap[-_]|tun[-_]|zerotier|tailscale|npcap|bluetooth|meta|radmin|hamachi)/i;

function isPrivateIPv4(ip) {
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  return false;
}

/**
 * 列出可用的局域网 IPv4 地址，按"像真实局域网"的程度排序。
 */
function lanAddresses() {
  const list = [];
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    for (const entry of entries || []) {
      const family = typeof entry.family === 'string' ? entry.family : `IPv${entry.family}`;
      if (family !== 'IPv4' || entry.internal) continue;
      list.push({
        name,
        address: entry.address,
        mac: entry.mac,
        virtual: VIRTUAL_IFACE.test(name) || VIRTUAL_IFACE.test(entry.address),
        private: isPrivateIPv4(entry.address),
        linkLocal: entry.address.startsWith('169.254.'),
      });
    }
  }
  const score = (a) => {
    let s = 0;
    if (!a.virtual) s += 100;
    if (a.private) s += 50;
    if (a.address.startsWith('192.168.')) s += 20;
    if (a.address.startsWith('10.')) s += 12;
    if (a.address.startsWith('172.')) s += 6;
    if (a.linkLocal) s -= 120;
    return s;
  };
  return list.sort((a, b) => score(b) - score(a));
}

/** 秒 → 中文时长，如 "7 小时 35 分" */
function formatDuration(secs) {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  if (s < 60) return `${s} 秒`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m} 分 ${s % 60} 秒`;
  return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/** 紧凑时长，用于表格，如 "2h14m" */
function compactDuration(secs) {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h > 0 ? `${h}h${m}m` : `${m}m`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatClock(d = new Date()) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${formatClock(d)}`;
}

/** 读取 JSON，失败返回 fallback，不抛异常 */
function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** 安静的 stat */
function statSafe(target) {
  try {
    return fs.statSync(target);
  } catch {
    return null;
  }
}

function exists(target) {
  try {
    fs.accessSync(target);
    return true;
  } catch {
    return false;
  }
}

/** 在端口被占用时向后寻找可用端口 */
function listenWithFallback(server, host, startPort, maxTries = 25) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    let tries = 0;

    const onError = (err) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
        tries += 1;
        if (tries >= maxTries) {
          cleanup();
          reject(new Error(`端口 ${startPort} 起连续 ${maxTries} 个端口都被占用，请用 --port 指定其他端口`));
          return;
        }
        port += 1;
        server.listen(port, host);
        return;
      }
      cleanup();
      reject(err);
    };

    const onListening = () => {
      cleanup();
      resolve({ port });
    };

    const cleanup = () => {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
    };

    server.on('error', onError);
    server.on('listening', onListening);
    server.listen(port, host);
  });
}

/** 用系统默认浏览器打开地址 */
function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 生成文件夹选择框的 PowerShell 脚本。
 * 走 .ps1 文件而不是 -Command 字符串：命令行中文会被控制台代码页破坏，
 * 导致脚本语法错误、对话框根本没弹出。结果写入文件再读回，绕开 stdout 编码问题。
 */
function buildPickerScript(defaultPath, outFile, errFile) {
  const q = (p) => String(p || '').replace(/'/g, "''");

    return [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      '  Add-Type -AssemblyName System.Windows.Forms | Out-Null',
      '  Add-Type -AssemblyName System.Drawing | Out-Null',
      '  $owner = New-Object System.Windows.Forms.Form',
      '  $owner.TopMost = $true',
      '  $owner.ShowInTaskbar = $false',
      '  $owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
      '  $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
      '  $owner.Size = New-Object System.Drawing.Size(1, 1)',
      '  $owner.Opacity = 0',
      '  $owner.Show()',
      '  [System.Windows.Forms.Application]::DoEvents()',
      '  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
      "  $dlg.Description = '请选择 MaaPetit 安装目录（含 MaaPetit.exe 或 config 文件夹）'",
      '  $dlg.ShowNewFolderButton = $false',
      `  if (Test-Path -LiteralPath '${q(defaultPath)}') { $dlg.SelectedPath = '${q(defaultPath)}' }`,
      '  $owner.Activate() | Out-Null',
      '  $res = $dlg.ShowDialog($owner)',
      '  $owner.Close()',
      '  if ($res -eq [System.Windows.Forms.DialogResult]::OK) {',
      `    [System.IO.File]::WriteAllText('${q(outFile)}', $dlg.SelectedPath, [System.Text.Encoding]::UTF8)`,
      '  }',
      '} catch {',
      `  [System.IO.File]::WriteAllText('${q(errFile)}', $_.Exception.Message, [System.Text.Encoding]::UTF8)`,
      '}',
    ].join('\r\n');
}

/**
 * 弹出 Windows 文件夹选择框
 * @returns {Promise<{ok:boolean, path?:string, error?:string, canceled?:boolean}>}
 */
function pickFolderNative(defaultPath) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: '仅支持在 Windows 上弹出系统选择框' });
      return;
    }
    let dir;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maapetit-pick-'));
    } catch (err) {
      resolve({ ok: false, error: `无法创建临时目录：${err.message}` });
      return;
    }
    const psFile = path.join(dir, 'pick.ps1');
    const outFile = path.join(dir, 'result.txt');
    const errFile = path.join(dir, 'error.txt');
    const script = buildPickerScript(defaultPath, outFile, errFile);

    const cleanup = () => {
      setTimeout(() => {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* 临时目录清理失败不影响结果 */
        }
      }, 500);
    };

    try {
      fs.writeFileSync(psFile, `\uFEFF${script}`, 'utf8');
    } catch (err) {
      cleanup();
      resolve({ ok: false, error: `无法写入选择框脚本：${err.message}` });
      return;
    }

    let child;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', psFile],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      cleanup();
      resolve({ ok: false, error: `无法启动 PowerShell：${err.message}` });
      return;
    }

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => {
      if (stderr.length < 4000) stderr += c;
    });
    child.stdout.resume();

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }, 5 * 60 * 1000);

    child.on('error', (err) => {
      clearTimeout(timer);
      cleanup();
      resolve({ ok: false, error: `无法启动 PowerShell：${err.message}` });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      let picked = null;
      let failure = null;
      try {
        picked = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim();
      } catch {
        picked = null;
      }
      try {
        failure = fs.readFileSync(errFile, 'utf8').replace(/^\uFEFF/, '').trim();
      } catch {
        failure = null;
      }
      cleanup();

      if (picked && exists(picked)) {
        resolve({ ok: true, path: picked });
        return;
      }
      if (failure) {
        resolve({ ok: false, error: `选择框打开失败：${failure}` });
        return;
      }
      if (code !== 0 && stderr.trim()) {
        resolve({ ok: false, error: `选择框打开失败：${stderr.trim().split(/\r?\n/)[0]}` });
        return;
      }
      resolve({ ok: false, canceled: true, error: '已取消选择' });
    });
  });
}

/** 校验端口号 */
function validPort(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/** 判断是否为回环地址（用于限制写操作） */
function isLoopback(remoteAddress) {
  if (!remoteAddress) return false;
  const ip = String(remoteAddress).replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost' || ip.startsWith('127.');
}

function formatNumber(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('zh-CN');
}

module.exports = {
  lanAddresses,
  isPrivateIPv4,
  formatDuration,
  compactDuration,
  formatClock,
  formatStamp,
  readJson,
  statSafe,
  exists,
  listenWithFallback,
  openBrowser,
  pickFolderNative,
  buildPickerScript,
  validPort,
  isLoopback,
  formatNumber,
  pad2,
  net,
};
