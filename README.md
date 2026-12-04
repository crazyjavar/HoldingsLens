# HoldingsLens

HoldingsLens 是一个本地运行的 A 股、港股和 ETF 持仓分析面板。它会定时拉取行情，将持仓快照、交易流水和自选股保存在 SQLite，并通过单页网页展示组合市值、盈亏和历史趋势。

## 功能

- 持仓市值、当日盈亏、累计盈亏和本月盈亏
- 周五收盘后可在情绪卡片中切换查看本周盈亏战报
- 完整历史的日/周/月/年收益柱状图与自然月日历
- 买入、卖出、交易撤销和加权成本回放
- 自选股搜索、行情跟踪与拖拽排序
- 上证、深证、创业板、恒生等指数行情
- 港股使用 HKD → CNY 参考汇率折算
- 隐私数值隐藏和桌面/移动端响应式布局

## 技术栈

- Bun 1.4.2+（保留兼容的 `node:sqlite`，无需转换数据库）
- Hono + `@hono/bun` + `Bun.serve`
- SQLite
- 原生 HTML/CSS/JavaScript
- ECharts + GSAP（页面通过 CDN 加载）

## 启动

```bash
cd server
bun install --frozen-lockfile
bun run start
```

浏览器访问 [http://localhost:9123](http://localhost:9123)。开发时可以使用：

```bash
bun run dev
```

如需指定端口或数据库路径，可使用 `PORT` 和 `HOLDINGS_DB_PATH` 环境变量。

Bun 直接运行 TypeScript，开发模式使用 `--watch` 重启整个进程，避免热替换重复注册定时任务。Bun 不执行类型检查，仍需单独运行：

```bash
bun run typecheck
bun run build
bun run test
bun run start:prod
```

`bun run start` 直接运行源码，`start:prod` 使用 `build` 生成的 `dist/`，两种方式均由 Bun 启动。依赖版本由 `server/bun.lock` 锁定。

独立 worktree 验收时使用临时数据库和其他端口，例如：

```bash
PORT=19123 HOLDINGS_DB_PATH=/tmp/holdings-bun-check.db bun run start
```

此命令会启动正常定时任务；自动化测试只导入 `app.ts`，使用临时数据库，不启动刷新任务或通知。不要让验收进程使用真实持仓库。

macOS 的 `com.fei.holdings-server.plist` 是部署模板，通过内联 shell 定位 Bun 并启动 `server/launcher.ts`。部署模板从 `BUN_BIN`、PATH、ZeroBrew、Homebrew 和 `~/.bun/bin` 查找 Bun，启动器沿用 Bun 的文件访问权限，转发退出信号，并将 stdout/stderr 分别写入 `server/holdings-server.launchd.{out,err}.log`（每份上限 1 MiB，各保留 3 份历史文件）。部署前修改模板中的项目路径，再更新 LaunchAgent；worktree 开发不会自动切换现有服务。

服务固定监听 `127.0.0.1`，本机使用 `http://127.0.0.1:9123`（也接受 localhost）。所有请求检查本机 Host；写请求必须提供与请求 URL 完全一致的 Origin，拒绝跨站和缺失 Origin 的请求。命令行写请求示例：

```bash
curl --noproxy '*' -H 'Origin: http://127.0.0.1:9123' -H 'Content-Type: application/json' \
  -d '{}' http://127.0.0.1:9123/api/transactions
```

空请求会返回业务校验 400；无 Origin 则返回 403。这里的访问边界是本机进程，不提供用户账户认证。当前配置不支持直接从局域网访问，也不能直接作为公开反向代理后端；如需远程访问，应另行配置认证、TLS 和明确的代理来源策略。

`dist/` 为忽略的构建产物，新检出目录运行 `start:prod` 前需先构建；`bun run test` 会自动先执行构建，再跑 Bun 与 Python 测试，所有写入测试使用独立临时数据库。

启动时会尝试刷新行情，交易时段内每 5 分钟自动刷新。2026 年日历按 A 股、港股分别判断节假日和港股半日市（仍保留收盘行情缓冲）；已知两市同休日即使强制刷新也不会创建快照。行情日期探测继续作为兜底。

日历来源：[上交所 2026 休市通知](https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml)、[港交所 2026 证券市场假期及半日市通知](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/ce_SEHK_CT_075_2025.pdf)。`server/calendar.ts` 目前覆盖 2026 年；未覆盖年份按工作日和行情日期探测降级，`/api/status.calendarKnown=false`，应在换年前更新日历。临时停市仍由行情日期兜底。

收盘通知等待当天所有开市市场收盘后，在 10 分钟窗口内发送；已知两市同休不发送。推送成功才记录已发送标记。隐私模式统一按“金额敏感、比例不敏感”处理：隐藏交易明细、金额、股数、成本与现价，保留收益率和仓位占比；原始数据仍保留于本机应用内存和 API，不将其作为账户权限或数据加密功能。

## 数据与行情来源

- 持仓、交易、历史和自选数据：项目根目录的 `holdings.db`
- 股票行情：腾讯行情为主，新浪行情为备用
- HKD/CNY 参考汇率：[Frankfurter](https://frankfurter.dev/)
- ECharts 和 GSAP：公共 CDN

汇率获取成功后会写入 `app_metadata`。外部汇率服务暂时不可用时，服务会使用 SQLite 中最近一次成功值；新库首次获取失败时才会回退到内置参考值。

## 数据模型

| 表 | 用途 |
| --- | --- |
| `opening_holdings` | 不可变的期初持仓，作为交易回放基线 |
| `base_holdings` | 回放交易后的当前持仓和加权成本 |
| `transactions` | 买入、卖出流水和成交时汇率 |
| `holdings` | 每个交易日的单只持仓快照 |
| `daily_summary` | 每个交易日的组合汇总 |
| `watchlist` | 自选股元数据与排序 |
| `watchlist_price` | 自选股每日价格快照 |
| `app_metadata` | 汇率等可持久化的运行元数据 |

旧版数据库首次使用新版服务时，会自动创建 `opening_holdings` 并迁移现有期初持仓。后续交易回放只依赖 SQLite，不再依赖代码中的种子常量。

## 备份

停止服务并确认 SQLite 连接已正常关闭、WAL 已合并后，可备份主库：

```bash
cp holdings.db holdings.db.backup
```

服务运行中必须使用 SQLite 在线备份，优先使用会验证完整性并输出 SHA256 的维护命令：

```bash
python3 server/scripts/maintenance.py backup --output backups/manual-YYYYMMDD.db
cd server && bun run backup        # 等价的便捷入口，写入 ../backups/manual-<时间戳>.db
# 或使用 SQLite 自带的在线备份
sqlite3 holdings.db ".backup 'holdings.db.backup'"
```

`HOLDINGS_DB_PATH` 对服务、校准和维护脚本一致生效，维护脚本也可显式传 `--db`。目标库必须已经存在，备份文件必须尚不存在；不得在运行中仅 `cp holdings.db`。WAL 比主库大本身不代表异常；需要维护时执行 `python3 server/scripts/maintenance.py checkpoint`，若仍占用会报告 busy。

港股历史成本校准默认仅预览，源码版与编译版使用同一数据库路径：

```bash
cd server
bun run calibrate                         # dry-run，不修改数据库
bun run calibrate --apply                 # 先自动备份并校验，再在一个事务内修改
bun dist/scripts/recalibrate_hk_costs.js   # 编译版同样默认 dry-run
```

脚本不会自动创建目标库；缺少表或期初基线时拒绝校准，不自动刷新行情。校准变更 `base_holdings` 成本与数量、港股历史快照成本/累计盈亏以及历史汇总累计盈亏，不修改当日盈亏。真实库校准应先审阅预览结果。

维护命令 `cleanup-weekend --output backups/before-weekend-cleanup.db` 仅清理已核实的 `2026-08-29` 零当日盈亏快照；先备份校验，再原子删除持仓与汇总，并核对当日盈亏总和不变。不会批量删除其他周末历史。期初流水使用 `transactions.is_initial` 保护；旧库首次升级才从原有备注迁移，之后修改备注不改变该标记。

## 项目结构

```text
.
├── holdings.db                      # SQLite 数据库（含 -wal / -shm，不入库）
├── com.fei.holdings-server.plist    # launchd 守护配置（本地运行）
├── README.md
├── BUN_MIGRATION_ACCEPTANCE.md      # Bun 迁移验收记录
├── docs/                            # 加固与验收记录
├── backups/                         # 在线备份与验收快照（不入库）
├── archives/                        # 旧任务日志、空库归档（不入库）
├── public/                          # 前端（原生 HTML/CSS/JS，ES 模块，无构建）
│   ├── 持仓明细展示.html            # 页面入口
│   ├── index.html                   # 指向上述入口的符号链接
│   ├── app.js                       # 前端入口模块
│   ├── style.css
│   ├── favicon.svg
│   ├── winning_character.svg       # 盈利态插画（Apple 风格矢量图）
│   └── js/
│       ├── state.js                 # 全局状态
│       ├── utils.js                 # 工具函数
│       ├── rendering.js             # 渲染与隐私遮罩
│       ├── effects.js               # 动效（GSAP）
│       ├── indices.js               # 指数与跑赢大盘
│       ├── history.js               # 历史收益与自然月日历
│       ├── transactions.js          # 买卖流水与录入
│       ├── transaction-cache.js     # 交易详情 30s 缓存
│       └── watchlist.js             # 自选股
└── server/                          # 后端（TypeScript + Bun）
    ├── server.ts                    # Bun 服务入口与定时任务
    ├── app.ts                       # Hono 路由、安全中间件与静态文件
    ├── launcher.ts                  # launchd 启动器与日志轮转
    ├── paths.ts                     # 数据库/根目录路径解析
    ├── calendar.ts                  # 2026 A股/港股交易日历与收盘窗口
    ├── cost.ts                      # 加权成本回放纯函数
    ├── db.ts                        # 数据库连接、建表与迁移
    ├── types.ts                     # 共享类型
    ├── fetcher.ts                   # 行情/汇率抓取（腾讯/新浪、Frankfurter）
    ├── refresh.ts                   # 定时刷新与快照写入
    ├── notifier.ts                  # 收盘通知
    ├── cache.ts                     # 辅助数据 TTL 缓存
    ├── routes/
    │   ├── holdings.ts
    │   ├── indices.ts
    │   ├── transactions.ts
    │   └── watchlist.ts
    ├── scripts/
    │   ├── recalibrate_hk_costs.ts  # 港股加权成本重算（默认 dry-run）
    │   └── maintenance.py           # 在线备份、周末清理、checkpoint
    ├── tests/                       # bun:test 与 Python 运维测试
    ├── dist/                        # 本地 tsc 构建产物，不入库（start:prod）
    ├── tsconfig.json
    ├── package.json
    └── bun.lock
```

## 注意事项

- 项目以个人本地使用为目标：不提供用户账户认证，服务只监听 `127.0.0.1` 并校验同源写请求，不要把它直接暴露到公网或作为公开反向代理后端。
- 行情和汇率均来自第三方参考数据，不应当作交易所或券商结算数据。
- 页面依赖公共 CDN，完全离线时图表和动画库不会加载。
- 隐私模式只约束页面展示与 DOM，原始数据仍在应用内存与 API 中，不等同于数据加密。

## License

[MIT](LICENSE)
