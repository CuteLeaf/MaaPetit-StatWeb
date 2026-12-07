'use strict';

/**
 * 打包 Windows 单文件 exe：
 *   1. esbuild 把 src/ 打成一个 CommonJS bundle
 *   2. node --experimental-sea-config 生成 SEA blob（内嵌前端资源）
 *   3. 复制 node.exe，用 postject 把 blob 注入，得到 dist/MaaPetitStat.exe
 *
 * 用法：npm run build
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_EXE = path.join(DIST_DIR, 'MaaPetitStat.exe');
const SENTINEL = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

function log(step, msg) {
  console.log(`\x1b[36m[${step}]\x1b[0m ${msg}`);
}

function human(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function main() {
  if (process.platform !== 'win32') {
    console.warn('提示：当前不是 Windows 平台，生成的仍是当前平台的 node 可执行文件。');
  }

  log('1/5', '清理构建目录');
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  log('2/5', '打包服务端代码（esbuild）');
  await build({
    entryPoints: [path.join(ROOT, 'src', 'main.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20', // 与 CI 的 Node 版本保持一致，两种运行时都能跑
    outfile: path.join(BUILD_DIR, 'bundle.js'),
    legalComments: 'none',
    minify: false,
    logLevel: 'warning',
  });
  const bundleSize = fs.statSync(path.join(BUILD_DIR, 'bundle.js')).size;
  log('  ', `bundle.js  ${human(bundleSize)}`);

  log('3/5', '生成 SEA blob（内嵌 index.html / app.js / style.css）');
  const seaConfig = {
    main: path.join(BUILD_DIR, 'bundle.js'),
    output: path.join(BUILD_DIR, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets: {
      'index.html': path.join(ROOT, 'public', 'index.html'),
      'app.js': path.join(ROOT, 'public', 'app.js'),
      'style.css': path.join(ROOT, 'public', 'style.css'),
    },
  };
  const seaConfigPath = path.join(BUILD_DIR, 'sea-config.json');
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
    cwd: ROOT,
    stdio: 'inherit',
  });

  log('4/5', '复制 node 运行时并注入 blob');
  fs.copyFileSync(process.execPath, OUT_EXE);
  const postjectCli = path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js');
  if (!fs.existsSync(postjectCli)) {
    throw new Error('未找到 postject，请先执行 npm install');
  }
  execFileSync(
    process.execPath,
    [
      postjectCli,
      OUT_EXE,
      'NODE_SEA_BLOB',
      path.join(BUILD_DIR, 'sea-prep.blob'),
      '--sentinel-fuse',
      SENTINEL,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );

  log('5/5', '自检：运行 --help');
  try {
    const out = execFileSync(OUT_EXE, ['--help'], { encoding: 'utf8', timeout: 20000 });
    if (!/MaaPetitStat|MaaPetit 实时数据看板/.test(out)) throw new Error('输出异常');
    console.log(out.trim().split('\n').slice(0, 3).join('\n'));
  } catch (err) {
    throw new Error(`打包产物无法正常运行：${err.message}`);
  }

  const size = fs.statSync(OUT_EXE).size;
  console.log('');
  console.log(`\x1b[32m✔ 构建完成\x1b[0m  ${OUT_EXE}  (${human(size)})`);
  console.log('  双击即可运行，或命令行指定目录：MaaPetitStat.exe --dir "E:\\Games\\MaaPetit"');
}

main().catch((err) => {
  console.error(`\n\x1b[31m✖ 构建失败：\x1b[0m ${err.message}`);
  process.exit(1);
});
