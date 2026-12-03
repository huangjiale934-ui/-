#!/usr/bin/env node
/**
 * 来港人才热度指数（2026-12-03 重构）
 * ============================================================
 * 目的：衡量「每年有多少人来港定居/工作/读书」——这批人开强积金账户，
 *       是潜在客户规模的先行指标。
 *
 * 相比上一版的三处改动：
 *   1) 学生签证纳入（按留存概率折算，不直接当人才用）；
 *   2) 消除 2023 年高才通造成的口径断裂 —— 各渠道改为「相对自身基准的倍数」
 *      再做几何加权，高才通以 2023 年（首个完整年）为自身基准，
 *      这样新计划的首年放量不会把总指数一次性拉爆；
 *   3) 分渠道赋权（按「到港后进入就业市场、开立强积金账户」的概率）。
 *
 * 合成：R = exp( Σ w_c · ln(V_c / B_c) )      各渠道倍数（几何加权平均）
 *       heat = 100 / (1 + (1/R)^K)            R=1（等于 2019 基准）时恰为 50 分
 *
 * 输出：data/immigration/inbound-index.json
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'data', 'immigration', 'inbound-raw.json');
const OUT = path.join(__dirname, '..', 'data', 'immigration', 'inbound-index.json');

const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const rows = raw.rows.slice().sort((a, b) => a.year - b.year);

/* 渠道定义：权重 = 到港后进入就业市场、开立强积金账户的相对概率 */
const CHANNELS = [
  /* 权重 = 留港并进入就业市场的概率（已含学生留存，不再另乘系数，避免二次折算） */
  { key: 'asmtp', weight: 0.32, base: 2019, label: '专才（雇主担保）' },
  { key: 'iang', weight: 0.26, base: 2019, label: '非本地毕业生留港' },
  { key: 'ttps', weight: 0.20, base: 2023, since: 2023, label: '高才通（2023 起）' },
  { key: 'qmas', weight: 0.12, base: 2019, label: '优才（打分制）' },
  { key: 'student', weight: 0.10, base: 2019, label: '学生签证' },
];

const byYear = new Map(rows.map((r) => [r.year, r]));

function valueOf(year, key) {
  const r = byYear.get(year);
  if (!r) return null;
  const v = r[key];
  if (v == null || v <= 0) return null;
  return v;
}

CHANNELS.forEach((c) => { c.baseValue = valueOf(c.base, c.key); });

rows.forEach((r) => {
  let sum = 0, wsum = 0;
  const parts = {};
  CHANNELS.forEach((c) => {
    /* 计划上线前的年份不参与合成：否则 2022 年高才通只有 12 月末几天（875 宗），
       却被拿去和 2023 全年（49,737）比，会把 2022 误算成大幅下滑。 */
    if (r.year < (c.since || 0)) return;
    const v = valueOf(r.year, c.key);
    if (v == null || !c.baseValue) return;
    const ratio = v / c.baseValue;
    parts[c.key] = Math.round(ratio * 1000) / 1000;
    sum += c.weight * Math.log(ratio);
    wsum += c.weight;
  });
  r.channels = parts;
  r.ratio = wsum ? Math.exp(sum / wsum) : null;
});

/* 标定：R=1（2019 基准年）= 50 分；K 由「R=2.2 → 85 分」定标 */
const K = Math.log(100 / 85 - 1) / Math.log(1 / 2.2);
/* 先算人才合计：动量分依赖它，顺序不能放在后面（2026-12-03 踩过：talent 未赋值导致动量全部退化为 50） */
rows.forEach((r) => {
  r.talent = (r.asmtp || 0) + (r.qmas || 0) + (r.iang || 0) + (r.ttps || 0);
  r.totalInbound = r.talent + (r.dependant || 0);
});

/* 水平 → 分数 */
rows.forEach((r) => {
  if (r.ratio == null) { r.levelScore = null; return; }
  const s = 1 / (1 + Math.pow(1 / r.ratio, K));
  r.levelScore = Math.min(99.9, Math.max(0.1, s * 100));
});

/* 同比动量 → 分数：以「与上年持平」（1.0 倍）为 50 分。
   2026-12-03 用户要求：以 2019 为基期会让长期水平虚高，把同比变动也纳入，
   同比下降就把热度往下拉。权重 8:2（水平为主、动量为修正）。 */
const K_MOM = 3.0;
rows.forEach((r, i) => {
  const prev = rows[i - 1];
  r.yoyRatio = (prev && prev.talent > 0) ? r.talent / prev.talent : null;
  r.momScore = r.yoyRatio == null ? null
    : Math.min(99.9, Math.max(0.1, 100 / (1 + Math.pow(1 / r.yoyRatio, K_MOM))));
  if (r.levelScore == null) { r.heat = null; return; }
  const m = r.momScore == null ? 50 : r.momScore;
  r.heat = Math.round((r.levelScore * 0.5 + m * 0.5) * 10) / 10;
});

const cur = rows[rows.length - 1];
const prev = rows[rows.length - 2];
const yoy = prev && prev.talent ? ((cur.talent / prev.talent - 1) * 100) : null;
const peak = rows.reduce((a, r) => (r.talent > a.talent ? r : a), rows[0]);

const mix = [
  { key: 'ttps', label: '高才通', value: cur.ttps || 0 },
  { key: 'asmtp', label: '专才', value: cur.asmtp || 0 },
  { key: 'iang', label: '非本地毕业生', value: cur.iang || 0 },
  { key: 'qmas', label: '优才', value: cur.qmas || 0 },
].map((m) => Object.assign(m, { pct: cur.talent ? Math.round((m.value / cur.talent) * 1000) / 10 : 0 }));

const doc = {
  updatedAt: raw.updatedAt,
  unit: raw.unit,
  note: raw.note,
  sources: raw.sources,
  method: {
    formula: 'heat = 0.5 × 水平分 + 0.5 × 同比动量分；水平分 = 100/(1+(1/R)^2.2)，R = exp(Σ w·ln(V_c/B_c))',
    k: Math.round(K * 1000) / 1000,
    channels: CHANNELS.map((c) => ({
      key: c.key, label: c.label, weight: c.weight, base: c.base, baseValue: Math.round(c.baseValue || 0),
    })),
    note: '水平为各渠道相对 2019 的倍数（高才通以 2023 为自身基准）；同比与上年持平记 50 分；水平 50% + 动量 50%',
  },
  current: {
    year: cur.year,
    heat: cur.heat,
    ratio: Math.round(cur.ratio * 1000) / 1000,
    talent: cur.talent,
    dependant: cur.dependant,
    student: cur.student || 0,
    totalInbound: cur.totalInbound,
    yoyPct: yoy == null ? null : Math.round(yoy * 10) / 10,
    peakYear: peak.year,
    peakTalent: peak.talent,
    mix: mix,
  },
  years: rows.map((r) => ({
    year: r.year,
    asmtp: r.asmtp, qmas: r.qmas, iang: r.iang, ttps: r.ttps,
    student: r.student || 0,
    talent: r.talent,
    dependant: r.dependant,
    totalInbound: r.totalInbound,
    ratio: r.ratio == null ? null : Math.round(r.ratio * 1000) / 1000,
    heat: r.heat,
  })),
};

fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n', 'utf8');
console.log('[inbound] ' + cur.year + ' 指数 ' + cur.heat + '（R=' + cur.ratio.toFixed(2) +
  '）｜人才 ' + cur.talent + '｜学生 ' + cur.student + '｜K=' + K.toFixed(3));
