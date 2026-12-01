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
    if (rows.length !== 4) {
      fails.push(y + ' 季度不全（' + rows.length + '/4）');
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

  /* ---- 指数构建：历史百分位（2026-12-01 第三次修订）----
     弃用 min-max 的理由：端点由单个极值决定（2025Q4 恰好最低就变 0），
     且金额集中在 15-18 亿区间，线性映射会把中间样本压缩、两端拉伸，
     43 分并不能说明「在历史上算高还是低」。
     改为百分位：把全部季度金额升序排列，当前值按名次线性插值到 0-100。
       0   = 历史最低（2025Q4 10.20 亿）
       100 = 历史最高（2023Q3 22.13 亿）
       40  = 比历史上 40% 的季度更高（即处于第 40 百分位）
     这是金融业描述「历史分位」的标准做法（同 CNN Fear & Greed 的分位思路），
     对极值不敏感、分布更均匀、含义可直接用一句话讲清。 */
  const allVals = qs.map((q) => q.amount).slice().sort((a, b) => a - b);
  const meanAll = allVals.reduce((a, b) => a + b, 0) / allVals.length;
  function pctRank(v) {
    const n = allVals.length;
    if (n < 2) return 50;
    if (v <= allVals[0]) return 0;
    if (v >= allVals[n - 1]) return 100;
    let i = 0;
    while (i < n - 2 && allVals[i + 1] < v) i++;
    const a = allVals[i], b = allVals[i + 1];
    const frac = b === a ? 0 : (v - a) / (b - a);
    return Math.round(((i + frac) / (n - 1)) * 1000) / 10;
  }
  const map = (v) => pctRank(v);

  /* ---- 分量 A（离港活动动量，日度；按季末对齐）---- */
  let mom = null;
  try {
    mom = JSON.parse(fs.readFileSync(SRC_A, 'utf8'));
  } catch (e) {
    mom = null;   /* A 缺位 → 纯 B 口径，历史连续 */
  }
  /* 2026-12-01 修订：A（机场出境）含旅游/留学/商务，用户明确质疑其代表性；
     且日度与季度混用会导致「仪表用最新日度、折线用季度末」两套口径对不上。
     指数回归单一 B 口径（积金局季度提取金额），A 仅作 reference 字段保留、权重 0。 */
  const W_B = 1.0, W_A = 0.0;
  const momQ = (mom && mom.quarterEnds) || {};
  const momOf = (q) => {
    const r = momQ[q];
    return r && r.valid && r.index != null ? r.index : null;
  };

  const history = qs.map((q) => {
    const b = map(q.amount);
    return {
      quarter: q.quarter,
      index: b,
      bIndex: b,
      aIndex: momOf(q.quarter),   /* 保留供参考，不参与 index */
      amount: q.amount,
      claims: q.claims == null ? null : q.claims,
    };
  });
  const cur = history[history.length - 1];
  const prev = history[history.length - 2];
  /* current 的 A 用「最新日度」而非季度末，让指数每天跟得上 */
  const aLatest = mom && mom.latest && mom.latest.index != null ? mom.latest.index : null;
  /* W_A = 0：指数严格等于季度 B，保证「仪表」与「折线末端」永远同值 */
  const curIndex = cur.bIndex;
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
      desc: '离港基本面分：积金局「以永久離港為由提早提取強積金」季度金额，在 2022Q1 起全部季度中的历史百分位（0-100）',
      meaning: '读数 = 当前季度金额在历史 19 个季度中的百分位：40 表示比历史上 40% 的季度更高。' + '端点：0 = 历史最低 2025Q4 10.20 亿；100 = 历史最高 2023Q3 22.13 亿。',
      method: 'percentile',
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
      components: {
        departure: { index: cur.bIndex, weight: 1, quarter: cur.quarter },
      },
      /* reference：机场出境动量，权重 0，不参与指数；保留供「资金/人流外流」类视图复用 */
      reference: aLatest == null
        ? null
        : { kind: 'airportOutbound', index: aLatest, weight: 0, date: mom.latest.date, yoyPct: mom.latest.yoyPct, ma28: mom.latest.ma28 },
      amount: cur.amount,
      claims: cur.claims,
      percentile: cur.bIndex,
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
    '｜B ' + cur.bIndex + '（A 参考 ' + (aLatest == null ? 'n.a.' : aLatest) + '，权重 0）' +
    '｜同比 ' + (yoyPct == null ? 'n.a.' : yoyPct + '%') + '｜环比 ' + (qoqPct == null ? 'n.a.' : qoqPct + '%') +
    '｜百分位 ' + cur.bIndex + '｜均值 ' + (Math.round(meanAll * 100) / 100) + '｜锚窗 ' + ANCHOR.from + '–' + ANCHOR.to +
    '｜历史 ' + history.length + ' 季（其中 A 有效 ' + history.filter((h) => h.aIndex != null).length + ' 季）'
  );
})();
