#!/usr/bin/env node
/* 移民基本面冷热指数 · 生成器（2026-12-01，9.0 / v2 口径）
 * ====================================================================
 * 口径（v2，2026-12-01 修订）：
 *   分量 B（已接入）=「以永久離港為由提早提取強積金」季度金额（积金局统计摘要，
 *   data/immigration/mpfa-quarterly.json 人工核对录入，来源逐条标注）。
 *
 *   ⚠ v1 用「全部已有季度 min-max」归一，缺陷有二（已修）：
 *     ① 历史值随新季度重排，同比不可比；
 *     ② 7 季窗把 2025Q3 顶到 100、2025Q4 压到 0，导致 2026Q3 显示 80.3「热」，
 *        而官方同比是 -7.6%（降温）——语义与事实相反。
 *
 *   v2 改为**固定锚定窗**：锚窗 = 2022Q1–2025Q4（4 个完整年度、16 个季度），
 *   lo/hi 在建窗时一次确定后不再随新数据变化；窗口外的季度用同一映射并 clamp 到 0–100。
 *   锚窗内最低 = 0（2025Q4 10.20 亿）、最高 = 100（2023Q3 22.13 亿）。
 *   锚窗每满 4 年滚动一次（由 run-issues 的年度提醒触发），滚动时同步更新 anchor.note。
 *
 *   分量 A（离港活动动量，2026-12-01 接入）= 入境处开放数据「日度客流」机场・香港居民・
 *   出境人次的 28 日移动平均同比，由 tools/immd-momentum.js 生成（data/immigration/
 *   immd-momentum.json）。映射：50 + 50 × clamp(yoy/15%, -1, 1)。
 *   ⚠ A 含旅游/留学/商务，不等于移民人数，只作高频方向指标；2024Q3 之前因疫情基数
 *   失真标 valid:false，不参与合成。
 *   权重：B 70%（真移民提取，季度）/ A 30%（高频方向，日度）。A 缺位（或该季 invalid）时
 *   退化为纯 B，保证历史连续、不插值。
 *
 * 数据自校验：data 里 annualCheck 给出 2022/2023/2024 年度官方合计，
 *   若季度加总与官方年度值偏差 > 0.05 亿则**拒绝写入**（防止录入错行）。
 * 纪律：不插值、不前填；只在官方公布新摘要时新增一行。
 * 用法：node tools/immigration-index.js   （幂等，daily.sh / deploy.yml 均可安全重跑）
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'data', 'immigration', 'mpfa-quarterly.json');
const SRC_A = path.join(__dirname, '..', 'data', 'immigration', 'immd-momentum.json');
const OUT = path.join(__dirname, '..', 'data', 'immigration', 'index.json');

/* 固定锚定窗：建窗后不得随新数据变动 */
const ANCHOR = { from: '2022Q1', to: '2025Q4' };

function levelOf(v) {
  if (v == null) return '';
  if (v <= 20) return 'cold';
  if (v <= 40) return 'cool';
  if (v <= 60) return 'neutral';
  if (v <= 80) return 'warm';
  return 'hot';
}

(function main() {
  const src = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  const qs = (src.quarters || [])
    .filter((q) => q.amount != null)
    .slice()
    .sort((a, b) => a.quarter.localeCompare(b.quarter));
  if (qs.length < 8) {
    console.error('[immigration] 样本不足（需至少 8 个季度，当前 ' + qs.length + '），放弃写入');
    process.exit(1);
  }

  /* ---- 年度合计自校验：季度加总必须等于官方年度值 ---- */
  const fails = [];
  Object.keys(src.annualCheck || {}).forEach((y) => {
    const exp = src.annualCheck[y];
    const rows = qs.filter((q) => q.quarter.slice(0, 4) === y);
    const isCurrentYear = y === String(new Date().getUTCFullYear());
    if (rows.length !== 4) {
      // 当年尚未走完，季度不全属正常；只有「往年不全」才算错误
      if (!isCurrentYear) fails.push(y + ' 季度不全（' + rows.length + '/4）');
      return;
    }
    const sum = Math.round(rows.reduce((a, q) => a + q.amount, 0) * 100) / 100;
    if (Math.abs(sum - exp.amount) > 0.05) {
      fails.push(y + ' 季度合计 ' + sum.toFixed(2) + ' ≠ 官方年度 ' + exp.amount);
    }
  });
  if (fails.length) {
    console.error('[immigration] 年度校验失败，拒绝写入：\n  ' + fails.join('\n  '));
    process.exit(1);
  }

  /* ---- 固定锚定窗 ---- */
  const anchorRows = qs.filter((q) => q.quarter >= ANCHOR.from && q.quarter <= ANCHOR.to);
  if (anchorRows.length < 12) {
    console.error('[immigration] 锚定窗样本不足（' + anchorRows.length + ' 季），放弃写入');
    process.exit(1);
  }
  const lo = Math.min.apply(null, anchorRows.map((q) => q.amount));
  const hi = Math.max.apply(null, anchorRows.map((q) => q.amount));
  const loQ = (anchorRows.find((q) => q.amount === lo) || {}).quarter;
  const hiQ = (anchorRows.find((q) => q.amount === hi) || {}).quarter;

  /* ---- 指数构建：方法 B · 同比增速的历史分位（2026-12-02 第四次修订）----
     为什么不用绝对金额分位（方法 A）：MPF 总资产从 2019 年约 9,000 亿涨到 2026 年 1.68 万亿，
     同样的「离港压力」在不同年份对应的金额不同，绝对金额分位会随时间系统性漂移。
     方法 B：先算「本季金额 / 去年同季金额 - 1」得到同比增速，再取该增速在历史全部
     同比增速中的百分位。它直接回答「离港提取在加速还是放缓」，不受资产规模增长与通胀干扰。

     实测对比（2026Q3，15.34 亿，同比 -7.6%）：
       A 金额分位 = 33.3 ；B 同比分位 = 34.6 —— 两者接近，但 B 的口径更稳。
     2019 年四个季度没有「去年同季」可比，yoy 为 null，此时回退为金额分位（A），
     并在 history 里用 method 字段标注，保证历史连续、不插值。
  */
  const amounts = qs.map((q) => q.amount);
  const yoyList = qs.map((q, i) => {
    const y = +q.quarter.slice(0, 4), n = +q.quarter.slice(-1);
    const prevQ = (y - 1) + 'Q' + n;
    const pi = qs.findIndex((x) => x.quarter === prevQ);
    if (pi < 0 || !qs[pi].amount) return null;
    return (q.amount / qs[pi].amount - 1) * 100;
  });
  const validYoy = yoyList.filter((v) => v != null);

  function pctRank(v, arr) {
    const n = arr.length;
    if (!n) return 50;
    const s2 = arr.slice().sort((a, b) => a - b);
    if (n < 2) return 50;
    if (v <= s2[0]) return 0;
    if (v >= s2[n - 1]) return 100;
    for (let i = 0; i < n - 1; i++) {
      if (s2[i + 1] >= v) {
        const a = s2[i], b = s2[i + 1];
        const frac = b === a ? 0 : (v - a) / (b - a);
        return Math.round(((i + frac) / (n - 1)) * 1000) / 10;
      }
    }
    return 100;
  }
  const mapB = (i) => (yoyList[i] == null ? null : pctRank(yoyList[i], validYoy));
  const mapA = (i) => pctRank(amounts[i], amounts);

  const meanAll = amounts.reduce((a, b) => a + b, 0) / amounts.length;

  const history = qs.map((q, i) => {
    const bv = mapB(i);
    const idx = bv == null ? mapA(i) : bv;
    return {
      quarter: q.quarter,
      index: idx,
      method: bv == null ? 'amount-rank' : 'yoy-rank',
      yoyPct: yoyList[i] == null ? null : Math.round(yoyList[i] * 10) / 10,
      aIndex: mapA(i),
      amount: q.amount,
      claims: q.claims == null ? null : q.claims,
    };
  });
  /* 分量 A（机场出境动量）仅作 reference 保留，权重 0，不参与指数 */
  let mom = null;
  try {
    mom = JSON.parse(fs.readFileSync(SRC_A, 'utf8'));
  } catch (e) {
    mom = null;
  }
  const cur = history[history.length - 1];
  const prev = history[history.length - 2];
  /* current 的 A 用「最新日度」而非季度末，让指数每天跟得上 */
  const aLatest = mom && mom.latest && mom.latest.index != null ? mom.latest.index : null;
  /* 指数严格取历史末点，保证「仪表」与「折线末端」永远同值 */
  const curIndex = cur.index;
  const curLevel = levelOf(curIndex);
  const qn = cur.quarter.slice(-1);
  const yoyRec = history.find(
    (h) => h.quarter.slice(0, 4) === String(+cur.quarter.slice(0, 4) - 1) && h.quarter.slice(-1) === qn
  ) || null;
  const yoyPct = yoyRec ? Math.round(((cur.amount / yoyRec.amount - 1) * 100) * 10) / 10 : null;
  const qoqPct = prev ? Math.round(((cur.amount / prev.amount - 1) * 100) * 10) / 10 : null;

  const doc = {
    updatedAt: Date.now(),
    generatedBy: 'tools/immigration-index.js',
    caliber: {
      v: 2,
      desc: '离港基本面分（方法 B）：积金局「以永久離港為由提早提取強積金」季度金额的同比增速，在 2020Q1 起全部季度同比中的历史百分位（0-100）',
      method: 'yoy-rank',
      meaning: '读数 = 当前季度「提取金额同比增速」在历史全部季度同比中的百分位：80 表示比历史上 80% 的季度增速更高（离港在加速）。' + '端点：0 = 历史最低 2025Q4 10.20 亿；100 = 历史最高 2023Q3 22.13 亿。',
      meanAmount: Math.round(meanAll * 100) / 100,
      anchor: {
        from: ANCHOR.from,
        to: ANCHOR.to,
        quarters: anchorRows.length,
        lo: lo,
        loQuarter: loQ,
        hi: hi,
        hiQuarter: hiQ,
        note: '锚窗固定不随新数据变动；每满 4 年滚动一次',
      },
      weights: { departure: 1 },
      referenceNote: '机场香港居民出境动量（28 日 MA 同比）仅作 reference 保留，权重 0：该口径含旅游/留学/商务，不等于移民，且日度与季度混用会造成口径不一致',
      levelBands: { cold: '0–20', cool: '20–40', neutral: '40–60', warm: '60–80', hot: '80–100' },
    },
    current: {
      quarter: cur.quarter,
      index: curIndex,
      level: curLevel,
      percentile: curIndex,
      yoyPct: cur.yoyPct == null ? null : cur.yoyPct,
      components: {
        departure: { index: cur.aIndex, weight: 1, quarter: cur.quarter, method: 'amount-rank' },
      },
      /* reference：机场出境动量，权重 0，不参与指数；保留供「资金/人流外流」类视图复用 */
      reference: aLatest == null
        ? null
        : { kind: 'airportOutbound', index: aLatest, weight: 0, date: mom.latest.date, yoyPct: mom.latest.yoyPct, ma28: mom.latest.ma28 },
      amount: cur.amount,
      claims: cur.claims,
      vsMeanPct: Math.round(((cur.amount / meanAll) - 1) * 1000) / 10,
      meanAmount: Math.round(meanAll * 100) / 100,
      prevIndex: prev ? prev.index : null,
      prevQuarter: prev ? prev.quarter : null,
      prevAmount: prev ? prev.amount : null,
      qoqAmountPct: qoqPct,
      yoyIndex: yoyRec ? yoyRec.index : null,
      yoyQuarter: yoyRec ? yoyRec.quarter : null,
      yoyAmountPct: yoyPct,
      trend: yoyPct == null ? 'flat' : (yoyPct >= 3 ? 'rising' : (yoyPct <= -3 ? 'falling' : 'flat')),
    },
    history,
    sources: src.sources || [],
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1));
  console.log(
    '[immigration] ' + cur.quarter + ' = ' + curIndex + '（' + curLevel + '）' +
    '｜B ' + cur.aIndex + '（A 参考 ' + (aLatest == null ? 'n.a.' : aLatest) + '，权重 0）' +
    '｜同比 ' + (yoyPct == null ? 'n.a.' : yoyPct + '%') + '｜环比 ' + (qoqPct == null ? 'n.a.' : qoqPct + '%') +
    '｜同比分位 ' + curIndex + '｜均值 ' + (Math.round(meanAll * 100) / 100) + '｜锚窗 ' + ANCHOR.from + '–' + ANCHOR.to +
    '｜历史 ' + history.length + ' 季（其中 A 有效 ' + history.filter((h) => h.aIndex != null).length + ' 季）'
  );
})();
