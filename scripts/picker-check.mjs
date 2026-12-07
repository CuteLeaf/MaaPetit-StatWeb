'use strict';

/**
 * 系统选择框自检：用生产代码生成同一份 .ps1，启动 PowerShell 3.5 秒，
 * 如果进程还活着说明对话框已经弹出（在等用户选择），随后强制结束。
 *
 * 注意：运行这几秒里屏幕上会真的出现一个文件夹选择框，然后自动关闭。
 * 用法：node scripts/picker-check.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildPickerScript } = require('../src/utils.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maapetit-pickcheck-'));
const psFile = path.join(dir, 'pick.ps1');
const outFile = path.join(dir, 'result.txt');
const errFile = path.join(dir, 'error.txt');

const script = buildPickerScript('E:\\Games\\MaaPetit', outFile, errFile);
fs.writeFileSync(psFile, `\uFEFF${script}`, 'utf8');
console.log('脚本已写入：', psFile, `(${Buffer.byteLength(script)} 字节)`);

const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', psFile], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderr = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', (c) => {
  stderr += c;
});

let exited = false;
child.on('close', (code) => {
  exited = true;
  console.log(`PowerShell 提前退出，code=${code}`);
  if (stderr.trim()) console.log('stderr:', stderr.trim().split(/\r?\n/).slice(0, 5).join('\n'));
  try {
    console.log('error.txt:', fs.readFileSync(errFile, 'utf8').trim());
  } catch {
    console.log('error.txt: (未生成)');
  }
});

await new Promise((r) => setTimeout(r, 3500));

if (!exited) {
  console.log('✅ 对话框已弹出（进程仍在等待选择），正在关闭…');
  spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 800));
} else {
  console.log('❌ 对话框没有弹出，请查看上面的错误信息');
}

try {
  fs.rmSync(dir, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exit(0);
