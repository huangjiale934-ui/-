# HANDOVER.md — 香港强积金数据平台 · 交接说明

> 交接对象：接手开发的同学/模型。**先读 `HANDOVER-9.0.md`（2026-12-01 最新交接，含当前状态、未完成项与核验报告处置）**，再读 `RULES.md`，最后看本文档与 `TASKS.md`。

## 1. 项目是什么

香港强积金（MPF）全市场数据平台：451 只成分基金、11 家受托人。

四个页面：
| 页面 | 文件 | 作用 |
|---|---|---|
| 首页 | `public/home.html` | 市场概览、6 张榜单、月度板块 |
| 基金最新数据 | `public/index.html`（db 页签） | 官网净值口径，自算指标 + 名次 |
| MPFA 基金榜单 | `public/index.html`（rank 页签） | 积金局口径，17 个维度 |
| 基金可视化对比 | `public/analysis.html` | 走势对比、基金详情、对比表 |

## 2. 技术栈与目录

```
mpf-app/
├─ server.js              # Node 静态服务 + JSON API（无框架、无数据库）
├─ data/                  # 全部数据快照（JSON，可直接读）
│   ├─ funds.json         # 451 只基金主表（含积金局月度指标）
│   ├─ nav.json           # 各受托人官网最新净值
│   ├─ nav-perf.json      # 自算指标（d1/w1/m1/ytd/y1/y3a/y5a/mdd/vol1/sharpe1/posM12）
│   ├─ holdings.json      # 十大持仓 + 资产分布
│   ├─ index.json         # 14 个指数日线
│   └─ hist/*.json        # 每只基金的日度净值序列
├─ public/                # 前端（原生 JS，无构建）
│   ├─ common.js          # 工具函数、弹窗、对比表、i18n 入口
│   ├─ app.js             # 基金最新数据页
│   ├─ rank.js            # MPFA 榜单页
│   ├─ analysis.js        # 对比页 + 详情页
│   ├─ trend.js           # 走势图组件
│   ├─ home.js            # 首页
│   └─ i18n.js            # 简/繁/英 字典
├─ navbuild.js            # 抓各受托人官网净值 → nav.json
├─ navperf.js             # 计算自算指标 → nav-perf.json
├─ indexbuild.js          # 抓指数 → index.json
├─ alloc_fill.py          # 解析各便览 PDF 的资产分布 → holdings.json
├─ fetch-bea-hist.py      # 東亞 40 只日度历史
├─ nav-etnet.py           # etnet 環富通 1 年日度
└─ tools/                 # 回归与检查工具
```

## 3. 数据流

```
受托人官网 ─┬─ navbuild.js --render ──→ data/nav.json ──┐
            ├─ nav-etnet.py ───────────→ nav.json        ├→ navperf.js → nav-perf.json → 前端
            ├─ fetch-bea-hist.py ──────→ data/hist/*.json┤
            └─ indexbuild.js ──────────→ data/index.json┘

便覽 PDF ── alloc_fill.py ──→ data/holdings.json ──→ 前端（持仓与分布区块）
积金局平台 ──（月度）────→ data/funds.json ────────→ MPFA 榜单页
```

## 4. 本地跑起来

```bash
cd mpf-app
PORT=3999 node server.js          # http://127.0.0.1:3999
```
> 改了 `public/` 下的 js/css 必须重启 node（`ASSET_V` 在启动时扫描生成）。

## 5. 发布

用 WorkBuddy 的发布能力（当前站点：`https://mpf-data.app.workbuddy.host/`）。

**换账号发布会产生新链接**，旧的会失效——对外分享的地址要同步替换。

发布后必查：
```bash
curl -s <url>/api/status | jq '{build, dataAsOf, histBackfilled}'
bash tools/regdump.sh <url>
node tools/regcheck.js <url>        # 期望 304 / 304
```

## 6. 回归网（唯一质量闸门）

| 工具 | 作用 | 说明 |
|---|---|---|
| `tools/regdump.sh <url>` | 抓 4 个页面到本地 | 产物 0 字节 = 抓取失败，**不要**继续 check |
| `tools/regcheck.js <url>` | 304 项断言 | div 配平、榜单数量、文案、结构、口径 |
| `tools/miss.js` | 译键覆盖 | 输出 0 表示无缺失 |

断言里不要写会变动的数字（日期/条数），用正则或区间。

## 7. 每日自动更新（19:00）

详见 `docs/daily-task.md`。链路：
`navbuild --render → nav-etnet → fetch-bea-hist → bct_ffs_auto → alloc_fill → navperf → deploy`

## 8. 常见故障

| 现象 | 原因 | 处理 |
|---|---|---|
| 日涨跌整列「—」 | 净值间隔 >40 天 | 看 `navperf` 的 `gap1`，确认抓取是否成功 |
| 某指数缺失 | indexbuild 抓取失败被丢弃 | 已加合并护栏；用 `tmp/idxfix3.py` 思路补 |
| 列表顺序/列错位 | `COL_DEFS` 索引与 `<th>` 不同步 | 重排序号 |
| 页面某块整片消失 | 隐藏了父容器（子节点一起被藏） | 只隐藏目标层级 |
| 回归大批失败 | regdump 产物为 0 字节 | 重跑 dump 再 check |
| 资产分布为空 | 该便览无「資產分佈」章节 | 见 TASKS.md 的阻塞列表 |

## 9. 交接给谁、还要做什么

见 `TASKS.md`：B6 详情页重排、A2–A6 资产分布、C2 HSBC 直连。阻塞项已标注，不建议盲目投入。
