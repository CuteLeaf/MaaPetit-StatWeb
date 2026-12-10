# MaaPetit StatWeb 

MaaPetit 最新版本已内置Web服务自带数据统计看版，该面板随时可能停更，不保证后续MaaPetit版本能用~

---

**MaaPetit 的实时数据看板** —— 读取 [MaaPetit](https://github.com/architect9331/MaaPetit)（《星布谷地》/ Petit Planet 自动化小助手）在本机写下的统计数据与运行日志，实时汇总成可视化面板，并起一个局域网可访问的 Web 服务，手机、平板连同一 Wi-Fi 就能看进度。

[![License](https://img.shields.io/badge/license-AGPL--3.0-2dd4bf)](https://github.com/CuteLeaf/MaaPetit-StatWeb/blob/main/LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-1f6feb)](#)
[![Node](https://img.shields.io/badge/node-%E2%89%A520.11-339933)](#)

<p align="center">
  <img src="docs/images/dashboard.png" width="880" alt="MaaPetit StatWeb 数据看板">
</p>

- 单文件 exe（自带 Node 运行时），目标机器**不需要装任何东西**
- 前端零外部依赖，不加载 CDN，断网可用
- 日志增量读取 + 文件监听，MaaPetit 一边跑，面板一边更新
- 日期口径与 MaaPetit 一致：**按游戏日 06:00 换日**（当天 06:00 至次日 06:00 算同一天），今日 / 近 7 天 / 日历均按此统计
- 深色 / 浅色主题，默认跟随系统
- 对 MaaPetit 目录**只读**，不写入、不修改任何文件

> 非官方工具，与 MaaPetit 项目无隶属关系。

## 下载 & 运行

1. 到 [Releases](../../releases) 下载 `MaaPetitStat-v1.3.0.exe`（文件名带版本号）；
2. 双击运行，**第一次会弹出文件夹选择框**，选到你的 MaaPetit 安装目录（包含 `MaaPetit.exe` 或 `config` 文件夹的那一层）即可；
3. 选择会记在 `maapetit-stat.config.json`，下次直接读取；如果目录被移动或删除，会提示重新选择；
4. 控制台打印访问地址，浏览器自动打开。

```
  数据目录   D:\Tools\MaaPetit\MaaPetit-v0.1.11-win-x86_64
  本机访问   http://127.0.0.1:7788
  局域网     http://192.168.31.209:7788
```

也可以跳过弹窗，直接用命令行指定：

```bat
MaaPetitStat-v1.3.0.exe --dir "D:\Tools\MaaPetit"
```

> 注入 SEA blob 后 exe 的微软数字签名会失效，首次运行 SmartScreen 可能提示未知发布者，选择「更多信息 → 仍要运行」。

## 功能

| 区域 | 内容 |
| --- | --- |
| 区间筛选 | **今日 / 近 7 天 / 全部** + 月份切换，默认今日，选择会记住；跨天自动重算 |
| 月历 | 点「日历」展开当月，每天显示渔获数，点某天切到那天；今天用薄荷色标出 |
| 顶栏状态 | 显示最新一场任务的状态（进行中 / 已完成 / 已停止 / 已中断），只有实时连接断开时才提示断开 |
| MaaPetit 入口 | 读 MXU 的 `webServerEnabled` / `webServerPort`，启用时顶栏出现显示器图标，新标签直达网页版；端口被占用自动顺延也能识别 |
| 概览 | 累计钓获、抛竿、上钩率、条/小时、该区间趋势曲线 |
| 指标条 | 抛竿、上钩率、金色渔获、紫色渔获、累计时长、鱼种数 |
| 渔获图 | 今日按「场次」排列（横轴为开始时间），其余按「天」；堆叠色区分普通 / 紫 / 金，悬停看明细 |
| 稀有度 | 环形占比 + 图例 |
| 鱼种排行 | **全部鱼种**，按 金 → 紫 → 普通 分组、同档按数量降序，颜色即稀有度 |
| 单场效率 | 每场「条/小时」折线，可切换到「动作耗时」视图 |
| 最近会话 | 开始时间、模式（含状态）、时长、抛竿、钓获、跑鱼、上钩率、效率；**点行展开**本场详情：起止时间、停止原因、金/紫/跑鱼/新鱼，以及本场鱼种清单 |
| 实时事件 | 来自 debug 日志的任务开始 / 完成 / 停止 / 告警 |

顶栏右侧的 ☀ / ☾ 切换深色 / 浅色，选择存在浏览器本地；从未手动切换过时跟随系统外观，图表配色同步重绘。

**版本更新提示**：启动后会向 GitHub 查一次仓库的最新 Release / tag，若发现自己落后，顶栏出现「新版本 vX.Y.Z」的提示，点击直达 Release 页；断网或查询失败时静默处理，不会打扰。可用 `--no-update` 关闭这项检查。

## 数据来源

面板不猜数据，全部来自 MaaPetit 自己写下的文件：

| 文件 | 用途 |
| --- | --- |
| `config/fishing_stats/*.json` | 主数据：累计统计、每日汇总、每场会话、鱼种与稀有度 |
| `debug/YYYY-MM-DD-N.log` | 事件流：任务启动、停止、失败、WARN/ERROR |
| `logs/performance/*.json` | 每次 Agent 动作的耗时与成败，用于性能视图 |

几个实现细节：

- 账号文件名即 `account_key`（默认 `default`），多账号时自动选 `updated_at` 最新的一份，也可用 `--account` 指定；
- 金色 / 紫色统一按 `totals.fish[name].rarity`（鱼的稀有度）统计，这样环形图、柱状图、鱼种标签三处数字始终一致；
- MaaPetit 里还有一组 `gold_catches` / `purple_catches`（口径不同，同一天可能是 8 和 12），面板不使用，避免两套数字打架；
- 日志读取带偏移量记忆，重启不会重复统计；日志被截断或轮转时自动从头读；
- 区间数据由 `days` 按日期重新聚合，不是前端截取，所以「今日」的鱼种、稀有度、会话都是当天真实值；
- MaaPetit 偶尔不会把被中断的场次改成 stopped（`ended_at` 为空、`status` 仍是 running），面板把「比最新场次更早却仍 running」的场次显示为**已中断**，只影响显示，不改动原始数据。

## 切换数据目录

点顶栏的目录胶囊或「选择目录」，弹窗里有三种方式：

1. **内置目录列表**（默认，最稳）：从当前目录的上一层开始，点文件夹进入、点 `↑` 逐级返回到「此电脑」选盘符；识别到 MaaPetit 安装目录的行带 🎣 与「选用」按钮；
2. **浏览…**：调 Windows 原生文件夹选择框（PowerShell + WinForms，带置顶处理）；
3. **直接输入**：粘贴路径后点「使用此目录」。

切换失败会在弹窗里给出具体原因（目录不存在、里面没有 MaaPetit 等）。目录浏览器只对本机开放，局域网设备只能查看面板。

## 局域网访问

1. 手机 / 平板与电脑连同一个 Wi-Fi；
2. 打开控制台打印的「局域网」地址（如 `http://192.168.31.209:7788`）。

打不开多是防火墙拦截，放行一次即可：

```bat
netsh advfirewall firewall add rule name="MaaPetitStat" dir=in action=allow program="%~dp0MaaPetitStat.exe" enable=yes
```

## 命令行参数

```
-d, --dir <路径>     指定 MaaPetit 安装目录（不指定则用上次记住的，没有就问你要）
-p, --port <端口>    端口，默认 7788；被占用时自动 +1 直到可用
    --host <地址>    监听地址，默认 0.0.0.0（允许局域网访问）
    --account <名>   指定统计数据文件（不含 .json）
    --no-open        不自动打开浏览器
-h, --help           帮助
```

## 开发

```bat
npm install
npm start            :: 启动（首次会让你选目录，之后记住）
npm run dev          :: 启动且不打开浏览器
```

技术栈刻意保持很轻：**纯 Node.js + 原生 HTTP + 手写 SVG 图表**，运行时零依赖。

```
src/
  main.js            入口：参数、目录解析、HTTP 启动、控制台输出
  discover.js        安装目录探测（选中父目录会自动下钻）
  watcher.js         文件监听 + 增量读取（含轮询兜底与跨日重算）
  store.js           数据仓库与变更广播
  server.js          REST + SSE + 内嵌静态资源
  parsers/
    fishing.js       fishing_stats 解析、区间聚合、派生指标
    textlog.js       文本日志事件解析
    performance.js   性能日志聚合
public/
  index.html app.js style.css    面板（无外部依赖）
scripts/
  build-exe.mjs      打包：esbuild → SEA blob → postject 注入
  render-check.mjs   jsdom 渲染冒烟测试
  calendar-check.mjs 月历与月份筛选测试
  dir-check.mjs      目录浏览器流程测试
  theme-check.mjs    深浅主题切换测试
  picker-check.mjs   系统选择框自检（会真弹框 3.5 秒）
  svg-preview.mjs    图表 SVG 光栅化为 PNG，便于无浏览器环境核对
```

## 打包

```bat
npm run build
```

流程：`esbuild` 把 `src/` 打成单个 CommonJS bundle → `node --experimental-sea-config` 生成内嵌前端资源的 SEA blob → 复制 `node.exe` 并用 `postject` 注入 → 输出 `dist\MaaPetitStat.exe`，最后自动跑一次 `--help` 自检。

## 发布新版本

1. 改 `package.json` 里的 `version`（面板上的版本号也来自这里）；
2. 提交后打 tag 推上去：

```bash
git tag v1.0.1
git push origin v1.0.1
```

3. GitHub Actions 自动在 Windows runner 上构建 `MaaPetitStat.exe`，挂到 Releases（`v*` 与 `1.x` 形式的 tag 都会触发，也可在 Actions 页手动运行）；
4. 已经装了旧版的人，打开面板就会在顶栏看到「新版本 v1.0.1」。

## 配置与状态

- `maapetit-stat.config.json`：记录上次使用的目录、端口（便携模式放在 exe 同目录；不可写时退到 `%LOCALAPPDATA%\MaaPetitStat`）；
- `.runtime/`：日志读取偏移等运行时状态，删掉只会重新读一遍日志，不影响 MaaPetit 数据。

两者都在 `.gitignore` 里。

## 许可证

[GNU AGPL-3.0](https://github.com/CuteLeaf/MaaPetit-StatWeb/blob/main/LICENSE) © 2026 CuteLeaf

