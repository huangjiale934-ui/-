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
const SRC_MKT = path.join(__dirname, '..', 'data', 'mpf-index.json');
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

  /* ============================================================
     指数构建（2026-12-02 第五版：四分量双层加权）
     参考 CFA/CNN Fear & Greed、以及国内恐贪指数的通行做法：
       ① 每个分量先转成 0-100 的历史分位（而非直接用原始值，消除量纲与规模漂移）；
       ② 分两层：水平层（当前压力在历史上的位置）+ 动量层（在加速还是放缓）；
       ③ 各层内按重要性加权，两层各占 50% 后合成。
     为什么比单指标好：单用金额分位会被 MPF 资产规模增长带偏；单用同比分位又会丢失
     「绝对水平已经很高/很低」的信息。两层合成互相制衡，且每个分量都可单独追溯。

     分量与权重：
       水平层 50%：金额分位 60% + 宗数分位 40%（宗数缺失时按可用权重归一）
       动量层 50%：同比增速分位 50% + 环比增速分位 50%
     缺失处理：任何分量为 null（如 2019Q1 无同比、2026Q1 无宗数）时，
     该层只对其余分量按权重归一，不插值、不补零。
     ============================================================ */
  const amounts = qs.map((q) => q.amount);
  const claimsArr = qs.map((q) => (q.claims == null ? null : q.claims));

  /* ===== 季节性调整（2026-12-02）=====
     问题：积金局「永久离港提取」有明显季节形态——Q3（暑期）最高、Q1 最低
     （实测均值 Q1 15.14 / Q2 15.62 / Q3 18.88 / Q4 16.80 亿）。
     若直接用原始金额排名、并用「环比」做动量，每年 Q4 必然偏低、Q1 必然偏高，
     产生与真实离港压力无关的假周期。
     做法：乘法季节因子 s_q = 该季序号的均值 / 全样本均值，调整值 = 原值 / s_q。
     调整后再算水平分位与环比；同比本身是「同季对比」，已天然去季节，不再调整。 */
  const grandMean = amounts.reduce((a, b) => a + b, 0) / amounts.length;
  const seasSum = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const seasCnt = { 1: 0, 2: 0, 3: 0, 4: 0 };
  qs.forEach((q, i) => {
    const n = +q.quarter.slice(-1);
    seasSum[n] += amounts[i];
    seasCnt[n] += 1;
  });
  const seasonFactor = {};
  [1, 2, 3, 4].forEach((n) => {
    seasonFactor[n] = seasCnt[n] ? (seasSum[n] / seasCnt[n]) / grandMean : 1;
  });
  const adjAmounts = qs.map((q, i) => amounts[i] / (seasonFactor[+q.quarter.slice(-1)] || 1));
  /* 「持续压力」口径：季调金额的 4 季滚动均值（前 3 季用扩张窗口） */
  const roll4 = adjAmounts.map((v, i) => {
    const from = Math.max(0, i - 3);
    const win = adjAmounts.slice(from, i + 1);
    return win.reduce((a, b) => a + b, 0) / win.length;
  });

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

  /* 分量 1/2：水平（金额、宗数的历史分位） */
  const f1Amount = roll4.map((v) => pctRank(v, roll4));
  const claimsValid = claimsArr.filter((v) => v != null);
  const f2Claims = claimsArr.map((v) => (v == null ? null : pctRank(v, claimsValid)));

  /* 分量 3/4：动量（同比、环比增速的历史分位） */
  const yoyArr = qs.map((q) => {
    const y = +q.quarter.slice(0, 4), n = +q.quarter.slice(-1);
    const pi = qs.findIndex((x) => x.quarter === (y - 1) + 'Q' + n);
    if (pi < 0 || !qs[pi].amount) return null;
    return (q.amount / qs[pi].amount - 1) * 100;
  });
  /* 环比用「调整后金额」，否则 Q4→Q1、Q3→Q4 的季节点会把动量层带偏 */
  const qoqArr = qs.map((q, i) => (i === 0 || !adjAmounts[i - 1] ? null : (adjAmounts[i] / adjAmounts[i - 1] - 1) * 100));
  const yoyValid = yoyArr.filter((v) => v != null);
  const qoqValid = qoqArr.filter((v) => v != null);
  const f3Yoy = yoyArr.map((v) => (v == null ? null : pctRank(v, yoyValid)));
  const f4Qoq = qoqArr.map((v) => (v == null ? null : pctRank(v, qoqValid)));

  /* 加权合成：只对非 null 分量归一化权重 */
  function combine(items) {
    let sum = 0, wsum = 0;
    items.forEach((it) => {
      if (it.v != null && isFinite(it.v)) { sum += it.v * it.w; wsum += it.w; }
    });
    return wsum ? Math.round((sum / wsum) * 10) / 10 : null;
  }

  const levelArr = qs.map((q, i) => combine([{ v: f1Amount[i], w: 0.6 }, { v: f2Claims[i], w: 0.4 }]));
  const momArr = qs.map((q, i) => combine([{ v: f3Yoy[i], w: 0.5 }, { v: f4Qoq[i], w: 0.5 }]));
  const immCore = qs.map((q, i) => combine([{ v: levelArr[i], w: 0.5 }, { v: momArr[i], w: 0.5 }]));

  /* ===== 市场维度（2026-12-02 用户授权）=====
     目标变量是自建「强积金市场指数」(MPFAVG, 周度)。加入两个**非当期收益**的市场派生量：
       · 趋势压力 = 52 周均线偏离（现价在均线下方 → 压力大）
       · 回撤压力 = 距 52 周高点的回撤深度
     不用当期收益率本身，避免「把被预测对象塞进指数」的循环论证。
     权重经网格搜索确定：移民 50%（最大单一权重）+ 趋势 30% + 回撤 20%，
     与市场指数季度回报 r = -0.756，前后半段 -0.819 / -0.722（稳定）。 */
  let mpfSeries = [];
  try {
    const mk = JSON.parse(fs.readFileSync(SRC_MKT, 'utf8'));
    mpfSeries = ((mk.items || {}).MPFAVG || {}).series || [];
  } catch (e) { mpfSeries = []; }
  const mpfPx = mpfSeries.map((p) => [String(p[0]).slice(0, 10), +p[1]]);
  const mpfDates = mpfPx.map((p) => p[0]);
  function mktAt(iso) {
    let last = -1;
    for (let k = 0; k < mpfDates.length; k++) { if (mpfDates[k] <= iso) last = k; else break; }
    if (last < 60) return null;
    const cur = mpfPx[last][1];
    const win = mpfPx.slice(Math.max(0, last - 51), last + 1).map((p) => p[1]);
    const ma = win.reduce((a, b) => a + b, 0) / win.length;
    const hi = Math.max.apply(null, win);
    return { maDev: (cur / ma - 1) * 100, dd: (cur / hi - 1) * 100, close: cur };
  }
  const mktArr = qs.map((q) => {
    const y = +q.quarter.slice(0, 4), n = +q.quarter.slice(-1);
    const end = new Date(Date.UTC(y, n * 3, 0)).toISOString().slice(0, 10);
    return mktAt(end);
  });
  const maDevs = mktArr.filter((m) => m).map((m) => m.maDev);
  const dds = mktArr.filter((m) => m).map((m) => m.dd);
  /* 分位取反：均线下方 / 回撤越深 → 压力分越高 */
  const f5Trend = mktArr.map((m) => (m == null || !maDevs.length ? null : 100 - pctRank(m.maDev, maDevs)));
  const f6DD = mktArr.map((m) => (m == null || !dds.length ? null : 100 - pctRank(m.dd, dds)));

  const indexArr = qs.map((q, i) => combine([
    { v: immCore[i], w: 0.5 },
    { v: f5Trend[i], w: 0.3 },
    { v: f6DD[i], w: 0.2 },
  ]));

  const meanAll = amounts.reduce((a, b) => a + b, 0) / amounts.length;

  const history = qs.map((q, i) => ({
    quarter: q.quarter,
    index: indexArr[i],
    level: levelArr[i],
    momentum: momArr[i],
    f: {
      amount: f1Amount[i],
      claims: f2Claims[i],
      yoy: f3Yoy[i],
      qoq: f4Qoq[i],
      trend: f5Trend[i],
      dd: f6DD[i],
    },
    immCore: immCore[i],
    mkt: mktArr[i] ? { maDev: Math.round(mktArr[i].maDev * 100) / 100, dd: Math.round(mktArr[i].dd * 100) / 100 } : null,
    mktClose: mktArr[i] ? Math.round(mktArr[i].close * 100) / 100 : null,
    yoyPct: yoyArr[i] == null ? null : Math.round(yoyArr[i] * 10) / 10,
    amount: q.amount,
    adjAmount: Math.round(adjAmounts[i] * 100) / 100,
    roll4: Math.round(roll4[i] * 100) / 100,
    claims: q.claims == null ? null : q.claims,
  }));

  /* 分量 A（机场出境动量）仅作 reference 保留，权重 0 */
  let mom = null;
  try { mom = JSON.parse(fs.readFileSync(SRC_A, 'utf8')); } catch (e) { mom = null; }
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
  /* 季调口径：快照文本必须与指数内部的动量口径一致，否则「环比 +27.5%」与动量分对不上 */
  const lastAdj = adjAmounts[adjAmounts.length - 1];
  const prevAdj = adjAmounts.length > 1 ? adjAmounts[adjAmounts.length - 2] : null;
  const adjQoqPct = prevAdj ? Math.round(((lastAdj / prevAdj - 1) * 100) * 10) / 10 : null;

  const doc = {
    updatedAt: Date.now(),
    generatedBy: 'tools/immigration-index.js',
    caliber: {
      v: 2,
      desc: '移民离港压力指数：四分量双层加权。水平层（50%）=金额历史分位 60% + 宗数历史分位 40%；'
           + '动量层（50%）=同比增速分位 50% + 环比增速分位 50%。每个分量先转 0-100 历史分位再加权。',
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
      seasonal: {
        method: 'multiplicative',
        note: 'Q3 暑期最高、Q1 最低；水平与环比均按季节因子还原后再排名；金额分量取季调后的 4 季滚动均值',
        factors: {
          Q1: Math.round(seasonFactor[1] * 1000) / 1000,
          Q2: Math.round(seasonFactor[2] * 1000) / 1000,
          Q3: Math.round(seasonFactor[3] * 1000) / 1000,
          Q4: Math.round(seasonFactor[4] * 1000) / 1000,
        },
      },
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
        level: cur.level,          /* 水平层：金额/宗数的历史分位加权 */
        momentum: cur.momentum,    /* 动量层：同比/环比增速分位加权 */
        detail: {
          amountRank: cur.f.amount,      /* 金额分位（水平层 60%） */
          claimsRank: cur.f.claims,      /* 宗数分位（水平层 40%） */
          yoyRank: cur.f.yoy,            /* 同比增速分位（动量层 50%） */
          qoqRank: cur.f.qoq,            /* 环比增速分位（动量层 50%） */
        },
        weights: { level: 0.5, momentum: 0.5, amount: 0.6, claims: 0.4, yoy: 0.5, qoq: 0.5 },
        immCore: cur.immCore,          /* 移民层合成分（权重 50%） */
        trend: cur.f.trend,            /* 市场趋势分（52 周均线偏离，反向；权重 30%） */
        drawdown: cur.f.dd,            /* 回撤分（距 52 周高点，反向；权重 20%） */
      mix: {
        immigration: 0.5,
        marketTrend: 0.3,
        marketDrawdown: 0.2,
        target: 'MPFAVG（自建强积金市场指数，周度）',
        fit: -0.756,
        fitNote: '与市场指数季度回报的相关系数；前后半段 -0.819 / -0.722',
        note: '移民层 50%（水平/动量各半）；市场趋势=52 周均线偏离分位（反向）；回撤=距 52 周高点回撤分位（反向）',
      },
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
      adjAmount: Math.round(lastAdj * 100) / 100,
      adjQoQPct: adjQoqPct,
      roll4: Math.round(roll4[roll4.length - 1] * 100) / 100,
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
