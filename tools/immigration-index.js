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
 *   分量 A（预约动量，入境处 24 天配额余量降幅）= 待接入：入境处接口对本机 WAF 封锁
 *   （Incapsula），报文契约未逆向。接口契约明确后在此挂入，届时权重改 A60/B40。
 *
 * 数据自校验：data 里 annualCheck 给出 2022/2023/2024 年度官方合计，
 *   若季度加总与官方年度值偏差 > 0.05 亿则**拒绝写入**（防止录入错行）。
 * 纪律：不插值、不前填；只在官方公布新摘要时新增一行。
 * 用法：node tools/immigration-index.js   （幂等，daily.sh / deploy.yml 均可安全重跑）
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'data', 'immigration', 'mpfa-quarterly.json');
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
  const map = (v) => Math.max(0, Math.min(100, Math.round(((v - lo) / (hi - lo)) * 1000) / 10));

  const history = qs.map((q) => ({
    quarter: q.quarter,
    index: map(q.amount),
    amount: q.amount,
    claims: q.claims == null ? null : q.claims,
  }));
  const cur = history[history.length - 1];
  const prev = history[history.length - 2];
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
      desc: '离港基本面分（积金局「永久離港」季度提取金额，固定锚定窗归一 0–100）',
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
      bookingMomentum: 'pending',
      weights: { departure: 1.0, booking: 0.0 },
      levelBands: { cold: '0–20', cool: '20–40', neutral: '40–60', warm: '60–80', hot: '80–100' },
    },
    current: {
      quarter: cur.quarter,
      index: cur.index,
      level: levelOf(cur.index),
      amount: cur.amount,
      claims: cur.claims,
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
    '[immigration] ' + cur.quarter + ' = ' + cur.index + '（' + levelOf(cur.index) + '）' +
    '｜同比 ' + (yoyPct == null ? 'n.a.' : yoyPct + '%') + '｜环比 ' + (qoqPct == null ? 'n.a.' : qoqPct + '%') +
    '｜锚窗 ' + ANCHOR.from + '–' + ANCHOR.to + ' [' + lo + ' / ' + hi + ']' +
    '｜历史 ' + history.length + ' 季'
  );
})();
