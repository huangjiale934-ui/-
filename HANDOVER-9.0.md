# 强积金数据平台 · 交接文档（给 9.0）

> 生成：2026-12-01 15:20 HKT
> 线上：A 站 <https://mpf-data.app.workbuddy.host/?sharecode=DXVA3ET2LW>｜B 站 <https://huangjiale934-ui.github.io/-/>
> 本文件是「完全接手」清单：环境、数据流、口径、Runbook、当前状态、未完成项、核验报告处置、坑与禁令。
> 先读本文件 → 再读 `RULES.md`（口径铁律）→ 再看 `HANDOVER-8.0.md`（更细的历史实现）。

---

## 0. 一句话现状

两站同代码、各自独立抓取与发布；当前 **451 条单位类别 / 382 只成分基金 / 11 家受托人**，
净值日与积金局字段以线上为准。**代码可发布、数据可用、但季度持仓仍有 5 个计划存在「官方已发布、本站未入库」**（见 §7）。

---

## 1. 资产与入口

| 项 | 位置 / 值 |
|---|---|
| 项目根 | `D:\2026-10-08-11-05-17\mpf-app` |
| 前端 | `public/`（同一套给 A/B） |
| A 站服务 | `server.js`（Node，读 `data/*.json`，`PORT=3999 node server.js`） |
| A 站发布 | WorkBuddy 部署工具（`workbuddy_sites_deploy`，目录=项目根） |
| B 站 | GitHub `huangjiale934-ui/-`，Actions 构建并发布 Pages |
| 分享码 | `data/wb-share.txt`（会轮换；A 站所有接口需 `?sharecode=`） |
| 上传令牌 | `data/upload-token`（被 gitignore，**不要提交**） |
| Git 凭据 | Windows 凭据管理器（`git credential fill`），不在仓库 |
| 数据快照 | `data/`（funds / holdings / hist / index / nav-perf / breadth / allstats / 各类监控） |
| 历史记录 | `.workbuddy/memory/MEMORY.md`（长期）、`.workbuddy/memory/YYYY-MM-DD.md`（每日） |
| 交接索引 | `HANDOVER-9.0.md`（本文件）、`HANDOVER-8.0.md`、`RULES.md`、`TASKS.md`、`REFERENCE-*.md` |

---

## 2. 架构与数据流

```
[受托人官网 / 积金局平台] ──抓取──> data/*.json ──归一/派生──> public/ 静态资源
        │                              │
        │                              ├─ A 站：server.js 直接读 data/，WorkBuddy 部署
        │                              └─ B 站：build-static 生成 api/*.json，push 到 main → Actions → Pages
        └─ 两站各自抓取，互不依赖；数值必须一致，更新时间允许不同
```

每日两条链路：

- **A（本机）**：09:40 轻量（只净值）→ 22:30 全量（净值 + 持仓 + 指数 + 派生 + 发布）；发布前 `predeploy-check` + `prepublish`。
- **B（Actions）**：`0 16 * * * # full`（00:00 HKT）、`0 1 * * 1-5 # light`（09:00 HKT）；分班**只认 deploy.yml 的 `# full`/`# light` 标记**。

---

## 3. 关键文件地图（改什么先看哪里）

| 文件 | 职责 | 注意 |
|---|---|---|
| `scraper.js` | 抓积金局列表 → 451 条；`mergeUnits` 归并 382 | 解析列位置强依赖官网表格；`launchTs` 已统一 HKT |
| `navbuild.js` | 逐家官网抓净值（Chrome 渲染 + API） | 云端无 Chrome 时需 API/JSON 兜底；AMTD 目前仍走 Chrome |
| `navperf.js` | 自算指标 d1/w1/m1/ytd/y1/y3a/y5a/mdd/vol/sharpe/rec1 | 落盘 `data/nav-perf.json` |
| `allstats.js` / `breadth.js` | 区间统计、市场宽度 | 前端只读，不再前端另算 |
| `indexbuild.js` | 指数序列 | **NDX 已改纳斯达克官网**（东财 100.NDX 实为综合指数） |
| `server.js` | A 站 API + 市场聚合 | `wavg` 计算曾引用未定义 `DATA`，已修 |
| `tools/daily.sh` | A 站每日编排 | 9.x 巡检、季度步骤、发布步骤 |
| `tools/quarterly.sh` | 季度持仓刷新（两站共用） | 解释器自动探测；静态录入默认跳过 |
| `tools/mpfa-ffs.js` | 积金局便览回退源映射 | `/assets/FF/MT|IS|ES*.pdf`，30 天刷新 |
| `tools/holdings-txn.js` / `holdings-guard.js` | 持仓写入事务 / 规则校验 | asOf 倒退、分布混入持仓名会被逐只回滚 |
| `tools/cross-check.js` / `site-diff.js` | 两站对账 | 见 §6 |
| `tools/run-issues.js` | 夜间遗留问题汇总 | `data/run-issues.json`，critical 进邮件 |
| `tools/regcheck.js` | 441+ 条回归断言 | 改文案/结构必须同步断言 |
| `tools/prepublish.sh` + `ui-smoke.js` | 发布前 UI 冒烟 6 例 | 含「表头排序三态」 |

---

## 4. 数据口径（违反就会被客户投诉）

1. **三个时间**：`funds.updatedAt`（同步时刻）/ `navStat.navRecheckAt`（逐只核对时刻）/ `navAsOf`（净值估值日）。首页同显同步+净值日。
2. **两级分类**：`typeFull='类别 — 细类'`，分隔符全角「—」，拆分必须兼容 `[—–-]`。
3. **精度**：全站 4 位；`hist-round4.js` / `nav-round4.js` 是闸门；比较一律按 4 位。
4. **451 vs 382**：数据按单位类别存 451 条；积金局按成分基金计 382 只。归并键 = 受托人+计划+基金主名+类别；**不能拿 451 说「多了 69 只」**。
5. **跨资产同日**：navperf 以多数基金共同净值日为锚（`meta.hsi.anchor`），指数常多一天，不可相减。
6. **空值**：`—`/`n.a.`，不插值不前填；`0` 与 `n.a.` 必须区分（历年回报 0 是真实值）。
7. **非单位化**：`data/non-unit.json` 的基金（利息基金）显示「不适用」，不是「待核实」，也不参与对比图/规模榜的排除（规模榜已修）。
8. **季度**：asOf 必须取数据区块日期，不是封面；同一基金不得倒退；资产分布标签不得与 top10 重名。
9. **两站**：同一净值日数值必须相同；`updatedAt` 不同不算缺陷。

---

## 5. Runbook（全部实测过）

### 5.1 本地起服务
```bash
cd /d/2026-10-08-11-05-17/mpf-app
PORT=3999 node server.js           # 必须用未被占用的端口；改完 public/ 需重启（ASSET_V 取 mtime）
```

### 5.2 发布 A 站
```bash
node tools/predeploy-check.js      # 四份核心数据一致
bash tools/prepublish.sh           # UI 冒烟 6/6（含排序三态）
# 然后调用 WorkBuddy 部署工具（directory=项目根）
```

### 5.3 发布 B 站（只推代码，默认不推数据）
```bash
# 吊树法，禁止 checkout / pull --rebase
git fetch origin main
PARENT=$(git ls-remote origin -h refs/heads/main | awk '{print $1}')
GIT_INDEX_FILE=tmp/x.idx git read-tree origin/main
GIT_INDEX_FILE=tmp/x.idx git add -f <files>
TREE=$(GIT_INDEX_FILE=tmp/x.idx git write-tree)
C=$(git commit-tree $TREE -p "$PARENT" -F tmp/msg.txt)
git push origin "$C:main"
```
推送后等 Actions，再核对 `https://huangjiale934-ui.github.io/-/api/status.json` 与页面。

### 5.4 每日/季度
- 每日：`tools/daily.sh`，会自动跑 9.x 巡检和季度判定（`tools/quarterly-due.js`）。
- 季度：`tools/quarterly.sh`；云端为 `deploy.yml` 的 `quarterly` job；应急可在提交信息加 `[quarterly-now]`。
- 积金局回退源：受托人站下载失败时自动 `tools/mpfa-ffs.js --get "<计划名>"`；旧季度会被 holdings-txn 拦下。

### 5.5 出问题先查
1. `tmp/.mpf-job.lock` 是否有残留空目录（`rmdir` 即可，否则 daily 静默排队）。
2. 是否还有旧的 `node server.js` 占端口（`netstat -ano | grep :3999`）。
3. `data/update-status.json` 是否 `phase=running` 卡住（跨天要重置为 done）。
4. `data/run-issues.json`、`data/scrape-health.json`、`data/freshness.json`。
5. B 站构建：Actions 最近 run 的 step，看是 `scraper` 还是 `build` 失败。

---

## 6. 质量闸门

| 闸门 | 期望 |
|---|---|
| `node tools/regcheck.js <url>` | 442/442（改结构/文案要同步断言） |
| `bash tools/prepublish.sh` | 6/6（① 清空对比 ② 悬浮 ③ 切页签 ④ 导出中心下拉 ⑤ 指数导出 ⑥ 表头排序三态） |
| `node tools/predeploy-check.js` | 四份核心数据一致、精度 4 位、跨资产同日 |
| `node tools/site-diff.js` | 两站 0 差异（允许 updatedAt） |
| `node tools/run-issues.js --print` | critical 0；warn 必须能解释 |
| `node tools/cross-check.js` | verdict=ok |

---

## 7. 当前已知问题与 9.0 优先级

### P0（会影响数字/决策）
1. **季度持仓有「官方已发布、本站未入库」**：至少 50 只成分基金（友邦 21、中銀保誠簡易 17、中國人壽 10、宏利 ≥2）。证据见 `C:\Users\11718\Documents\Codex\2026-11-27\...\香港强积金数据平台_独立检验报告.md` 第 7 节。
2. **guaranteeFee 445 条为 null，官网为 0**：需核对积金局第 28 列的实际含义后再改解析，不要直接填 0。
3. **B 站 `launchTs` 与 A 差 8 小时**：`scraper.js` 已改 HKT 零点，但 B 的存量数据要等下一次全量（或手动重抓）才会对齐。

### P1（功能/口径）
4. **资产配置 41 条合计 >100%**（最大 104.04）：官方舍入与解析差异混在一起；已把告警阈值改为 100.01 并全量列示。下一步：对 100–101% 标「舍入」，>101% 回源。
5. **中銀保誠 Q3 版式变化**：`bocpt_holdings.py` 已能取 `匯報日` 日期、封面兜底，但 Q3 页面**没有资产分布表**，top10 也只解析到部分；**暂不入库**（避免 alloc 从 3 行变 0 行）。需要按新版式重写解析。
6. **中國人壽 Q3 PDF 直链 404**：下载中心页未列出 Q3；需在站内再找入口或用官网 API。
7. **友邦 9 月概览**（21 只）无解析器：现有 AIA 只做净值，不做持仓。
8. **宏利 Q3 PDF 直连 403**：需 impersonation 或授权通道。
9. **C1 派生差异**：`hist-index` 116 条、`navperf` 52 条、`allstats` 52 条、`holdings.allocIncomplete` 83 条在两站不一致（多数是生成时点/布尔默认值/舍入时机）。建议：统一生成器或对账时按「同一数据版本」比对。
10. **BCT 策略计划 A/T 类别披露期不同**（13 只九月、13 只十月）：需按单位类别分别取便览，不能整计划取一个日期。

### P2（体验）
11. 积金局 XLSX 已补格式（净值 0.0000、百分比 0.00"%"），但「单位类别」合并列仍以文本存，Excel 里不能透视。
12. 首页「基金种类分布」有滚动揭示动画，首屏截图会显空白（实际滚动即出），可改为立即渲染。
13. 移动端 390 无横向滚动，但筛选栏会换行成多行，可考虑折叠为「筛选」按钮。

---

## 8. 11-27 独立核验报告处置表（逐项）

| 报告项 | 级别 | 处置 | 证据/说明 |
|---|---|---|---|
| B4 NDX 错用指数 | P0 | ✅ 已修 | 东财 `100.NDX` = 纳斯达克综合；改 `api.nasdaq.com`，11-25 收盘 26,046.90（原 23,585.80），11-30 27,065.43 |
| A2 AMTD 落后 | P1 | ✅ 现状已对齐 | 两站 AMTD 均 11-26（抽查时官方 11-25）；仍走 Chrome，建议改 JSON（见 §9） |
| A3 配置合计 >100% | P1 | ◐ 已告警 | 41 条 >100.01 全量列入 run-issues；未改数据（等回源区分舍入） |
| A5 温度计口径 | P0 | ✅ 已修 | `server.js` 引用未定义 `DATA` → wavg 恒 null；修正后 wavg=1.96%，与「规模加权」提示一致 |
| A5 规模榜漏利息基金 | P1 | ✅ 已修 | `/api/top?k=size` 纳入所有有 size 的基金；365（37,086 百万）回到第 5 |
| A7 零被当空 | P1 | ◐ cal 已好 / 费用待核 | `cal['2021']=0` 现存 22 条；`guaranteeFee` 仍 445 null（见 §7 P0-2） |
| B1 权重≠100 无提示 | P1 | ✅ 已修 | 结果区上方显示「权重合计 99.5%，实际每月投入 1,990 港元」 |
| B1 达上限后删除仍禁用 | P1 | ✅ 已修 | 删除后 `#dcaAdd.disabled=false`（实测 10→9 后可加回） |
| B7 XLSX 数字格式 | P2 | ✅ 已修 | 解包核对：nav s=6、pct s=21、size s=7、risk s=19 |
| B8 对比移除不同步 | P1 | ✅ 已修 | 移除后走 `__applyCmp`，实测勾选 2→1 |
| B9/C4 `?open=` 失效 | P1 | ✅ 已修 | `?open=1520` → `?fund=1520` 并打开弹窗；`#cmp` 转 `?cmp=` |
| C1 派生差异 | P1 | ◐ 部分 | launchTs 已统一 HKT（存量待刷新）；hist/navperf 差异见 §7 P1-9 |
| C9 完成后仍显示更新窗口 | P2 | ✅ 已修 | 静态站 `phase=done/error` 不再显示窗口 |
| C10 合法 na 报 critical | P1 | ✅ 已修 | 365 豁免；critical 0；配置阈值 100.01 全量列示；AMTD 已跟平时不再 warn |
| C11 季度漏抓 | P1 | ◐ 部分 | 中銀 Q3 解析器已适配日期但版式缺分布，暂不入库；其余见 §7 |

---

## 9. 数据源建议（来自核验报告第 8 节，均已实测）

1. **AMTD JSON**：`https://oogroup-mpf-price-updater.ooogroupltd.workers.dev/api/price`（16 只、四位、date 字段）。可替换 Chrome 渲染，云端更稳。
2. **BCT 官网**：`fundInformation?schemaInfoId={plan}&date=YYYY-MM-DD` 返回 `filenameOfFactSheet`，可用它发现便览；覆盖 116 条/6 计划。
3. **中銀保誠投资管理人页**：`https://www.boci-pru.com.hk/en/mpf/download`（Q3 已发布，17 只）；比受托人页更快。
4. **友邦发布页**：`aia.com.hk/.../mpf-fund-performance-review`（9 月，21 只）——需要新解析器。
5. **中國人壽下载中心**：`chinalife.com.hk/zh-cn/products/mpf/download-centre`（Q3 已发布，10 只）。
6. **宏利**：官方 PDF 直连 403，需 impersonate/授权；现有 `funddetail` API 也被 403。
7. **积金局便览**：`/assets/FF/{MT|IS|ES}*.pdf` 作回退，**不比发行人快**（本期多为 Q2/Q1）。

---

## 10. 接手第一周 checklist

1. 跑通本地：`PORT=3999 node server.js` → `regcheck` 442/442 → `prepublish` 6/6。
2. 核对两站：`site-diff` 0 差异；`cross-check` verdict=ok。
3. 读 §7 P0，先决定季度持仓的优先级与方案（解析器 vs 人工录入）。
4. 把 §9 的 AMTD JSON 接进 `navbuild`（收益：16 只净值不再依赖 Chrome）。
5. 处理 `guaranteeFee` 口径（先核对官网第 28 列，再改解析，不要批量填 0）。
6. 统一两站派生数据生成器（或先在对账里按字段分级）。
7. 更新 `run-issues` 的阈值与邮件收件人（见 `data/mail.json`）。

---

## 11. 禁令与坑（违反会出事）

1. **「排查/找 bug」= 只出报告，不动源码**；等明确说「修」再改。
2. **未经明确要求不增删界面元素**（颜色、位置、文案都算）。
3. **B 站默认不推数据**：只 `sync-github.sh --code-only`；推数据需用户明确许可。
4. **git 只能吊树**：绝不 `checkout` 到 origin 基分支、绝不 `pull --rebase`（会回滚未提交脚本）。
5. **workflow 调用的脚本必须真在仓库**（`git ls-tree -r origin/main | grep` 验）。
6. **分班只认 `# full`/`# light` 标记**，不要在第二步写 cron 字面量。
7. **python 写文件必须 `io.open(..., newline='\n')`**；CRLF 会让跨行断言失败。
8. **导出/下载改动必须真实下载 + 解包 + 读值**，不能只看源码。
9. **改 public 后必须重启 server**（ASSET_V 取 mtime）；否则页面还是旧包。
10. **搜索有防抖**（资料库 250ms / 导出中心 120ms），测试要等；**列设置有 localStorage**，默认态要清缓存。
11. **积金局页默认隐藏「单位类别/单位资产净值」**（在列设置里），不要报缺列。
12. **`?open=` 是旧深链**，现在兼容转 `?fund=`；不要删掉这段兼容。

---

## 12. 本次交接的验证记录（2026-12-01）

- A 站：NDX 11-25=26,046.90、11-30=27,065.43；`market.self.wavg=1.96`；`topSize` 含 365；`?open=1520` 打开详情；对比移除后勾选 2→1；计算器权重 99.5% 提示 1,990。
- 本地导出解包：积金局 XLSX 3 表、384 行、nav 4 位/百分比格式正确。
- `regcheck` 442/442；`prepublish` 6/6；`run-issues` critical 0。
- B 站：本轮代码已推（`8258e8d1`），等 Actions 完成后复核 NDX 与首页加权值。

**最后更新：2026-12-01 15:20 HKT / 交接人：上一任（8.x）**
