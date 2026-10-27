# 2026-10-27 修复与验收记录

本轮修复已应用于当前工作区与本机服务，尚未提交 Git。安全项结果：fixed。

## 已完成

| 原问题 | 修改 |
| --- | --- |
| 全网卡写接口无鉴权 | 服务固定监听 127.0.0.1；所有请求校验本机 Host；所有写入口拒绝缺失、跨站或不匹配的 Origin，保留同源前端交易、自选和刷新行为。访问边界是本机进程，不是账号权限。 |
| 校准数据库路径 | paths.ts 统一环境变量及源码/dist 路径；校准默认只读预览，拒绝空库、缺表、缺基线；显式 --apply 才自动在线备份、校验并在事务内写入。共享纯函数回放成本。 |
| dist 入库 | 39 个生成文件已从索引移除，本地构建产物保留且被忽略。新检出运行编译版或测试前须 build。 |
| 过期 launchd 模板 | 模板内联 shell 查找 BUN_BIN/PATH/ZeroBrew/Homebrew/用户 Bun；由 Bun launcher.ts 启动服务，避免 macOS 限制 Python 读取 Documents。实际 LaunchAgent 已更新。 |
| 无交易日历 | 2026 CN/HK 分市场假日、港股半日市、收盘窗口；两市已知同休日不抓行情、不生成快照；已知单市场休市不再抓该市场探针；保留行情日期兜底。 |
| WAL 与备份 | 提供不会创建缺失源库的在线备份/完整性验证/SHA256/显式 checkpoint 维护命令；已成功 TRUNCATE checkpoint。运行后 WAL 重新增长是正常现象。 |
| 日志无轮转 | Bun 启动器分别消费 stdout/stderr，每流 1 MiB，各保留 3 份历史；旧禁用任务日志已归档。 |
| 周六快照 | 先备份校验，仅删除 2026-08-29 的 13 条 holdings 和 1 条 daily_summary；日盈亏总和不变。 |
| 日期索引与基线保护 | 增加 transactions(trade_date DESC,id DESC)；首次升级从旧备注迁移 is_initial，此后撤销保护与前端标记使用独立字段。 |
| 隐私漏数 | 隐私态整块替换流水表与持仓详情，金额相关 DOM 属性不会进入页面；补齐盈亏金额、残留浮层、旧周报金额、表单输入与换算提示；草稿移到模块内存，可恢复。等待中的响应和动画不能恢复隐藏数字。 |
| 搜索重复请求 | 30 秒详情缓存及并发合并，交易修改或持仓刷新使缓存失效；旧请求不能回填新缓存。 |
| 测试盲区 | 统一 bun:test，补成本、校准、迁移、日历窗口、自选写入、安全边界、隐私竞态、缓存、启动器轮转及在线备份/清理测试。 |

## 验收

- `cd server && bun run typecheck`：通过。
- `cd server && bun run build`：通过，源码和编译版均验收。
- `cd server && bun run test`：23 项 Bun 测试、2 项 Python 测试通过。全部写入测试使用临时数据库，无真实通知发送。
- `git diff --check`、`git diff --cached --check`、plist lint：通过。
- 实际 lsof：Bun 监听 `127.0.0.1:9123`，不再监听 `*:9123`。
- 实际 `/api/status`：ok，108 个快照日期，calendarKnown=true。
- 实际交易、自选、刷新、通知入口：25 个非法 Host/Origin 案例返回 403；同源空交易请求返回业务校验 400，没有真实交易写入。
- 浏览器：隐私开启后详情与近期流水均隐藏，敏感 data 属性数量 0、草稿输入清空、换算提示清空、提交禁用、浮层清空；恢复显示时草稿与正常详情恢复。
- 浏览器：展开持仓后连续触发 5 次搜索，详情请求数为 1。
- 实际校准源码与 dist 的 dry-run 输出完全一致，均指向项目根 holdings.db；未在真实库执行校准 --apply。
- 实际库 integrity_check=ok；52 条交易、14 个基础持仓/期初持仓、23 个自选逐行与升级前备份比对保留；除已授权周六清理和当前日正常行情刷新外，其他历史记录逐行保持一致。
- 期初流水迁移标记 9 条；日期排序已采用新索引。

## 本地恢复材料（均不入 Git）

- `backups/20261027-before-hardening.db`：在线备份，完整性 ok，SHA256 `ed079526922f066224577a4cbdbc2b2b47ed03ed47f9cefbb5f27e0fbcb6f8d5`。
- `backups/20261027-before-weekend-cleanup.db`：清理前再次备份，SHA256 同上。
- `backups/com.fei.holdings-server.before-hardening.plist`：原本机 LaunchAgent（权限 600）。
- `backups/20261027-live-verification.json`：实际接口验收结果。
- `backups/20261027-calibration-{source,dist}-preview.json`：真实库只读校准预览。
- `archives/20261027-hardening/`：旧任务日志和原 0 字节 server/holdings.db，未直接删除。

恢复数据库应先停止 LaunchAgent，使用备份恢复整库，确认没有遗留旧 WAL/SHM，再启动；不得覆盖正在使用的数据库文件。

## 复核后补修（同日 16:30）

- 无 Host 的 HTTP/1.0 请求此前会在 `new URL(c.req.url)` 抛错并返回 500；现在先校验 Host，缺失或 URL 非法统一返回 400，并在 `bun-migration.test.ts` 用原始 socket 增加回归断言。
- 隐私口径统一为“金额敏感、比例不敏感”：持仓明细表不再把收益率/仓位占比遮成 `****`，与 KPI、结构分析、跑赢大盘面板保持一致；金额、股数、成本、现价与交易明细继续隐藏。README 与本文件同步说明。
- `maintenance.py backup` 改为先校验源库再独占创建输出，源库缺失时不再留下 0 字节“备份”；`package.json` 的 `backup` 脚本改为写入带时间戳的 `../backups/manual-*.db`。
- `bun run test` 现在先执行 `bun run build`，新检出目录无需手动构建；README 的项目结构树补齐 calendar/cost/paths/launcher/notifier/cache/maintenance/tests/docs 等条目。

## 边界

- 日历目前覆盖 2026 年；未覆盖年份返回 calendarKnown=false，并按工作日和行情日期降级。换年前应更新日历；临时停市依赖行情日期兜底。
- 日历来源：[上交所 2026 假日通知](https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml)、[港交所 2026 假期与半日市通知](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/ce_SEHK_CT_075_2025.pdf)。
- 本机可信进程仍能读取 API 或提供 Origin；当前是本机应用隔离策略，未新增用户登录。局域网直连现在不支持。
- 隐私模式约束页面展示和 DOM，原始数据仍存在应用内存/API，不等同数据加密。
- 上游 DNS/行情超时仍可能发生；轮转与休市跳过处理日志和无效请求，不代表外部行情源故障已消除。
