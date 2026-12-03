#!/usr/bin/env node
/**
 * 来港人才热度指数（2026-12-03 v4：inbound-total-z-v1）
 * ============================================================
 * 口径来自《香港移民基本面冷热指数_Z-score上线说明》，冻结参数，不再用主观权重。
 *
 *   规模：T = 专才 + 优才 + IANG + 高才通
 *         x = ln(1 + T)，Zₗ = (x − μ) / sₗ，规模分 = S(Zₗ)
 *   动量：g = ln(1 + 当年可比) − ln(1 + 上年可比)
 *         可比 = 2022/2023 取核心三渠道（无高才通），其余取四类
 *         动量分 = S(g / sᵍ)；2016 年无上年数据，动量按 50 参与
 *   合成：综合 = (2 × 规模分 + 动量分) / 3
 *
 * 冻结常数（全精度，勿改）：
 *   μ = 10.440022762986853
 *   sₗ = 0.7669927394193404
 *   sᵍ = 0.23548487647715946
 *
 * 输出：data/immigration/inbound-index.json
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'data', 'immigration', 'inbound-raw.json');
const OUT = path.join(__dirname, '..', 'data', 'immigration', 'inbound-index.json');

const METHOD = 'inbound-total-z-v1';
const P = Object.freeze({
  mu: 10.440022762986853,
  sLevel: 0.7669927394193404,
  sGrowth: 0.23548487647715946,
});
const CORE = ['asmtp', 'qmas', 'iang'];
const ALL = CORE.concat(['ttps']);

const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const rows = raw.rows.slice().sort((a, b) => a.year - b.year);

const sigmoid = (z) => 100 / (1 + Math.exp(-z));
const yoyPct = (now, before) => (before > 0 ? 100 * (now / before - 1) : null);
const sum = (row, keys) => keys.reduce((a, k) => a + (Number(row[k]) || 0), 0);

/* 完整性检查：年份唯一且连续 */
for (let i = 0; i < rows.length; i++) {
  if (!Number.isSafeInteger(rows[i].year)) throw new Error('非法年份');
  if (i && rows[i].year !== rows[i - 1].year + 1) throw new Error('年份不连续：' + rows[i - 1].year + ' → ' + rows[i].year);
}

const out = rows.map((row, i) => {
  const prev = rows[i - 1];
  const talent = sum(row, ALL);
  const levelScore = sigmoid((Math.log1p(talent) - P.mu) / P.sLevel);
  const base = {
    year: row.year,
    asmtp: row.asmtp, qmas: row.qmas, iang: row.iang, ttps: row.ttps,
    student: row.student || 0,
    dependant: row.dependant || 0,
    talent,
    totalInbound: talent + (row.dependant || 0),
    levelScore: Math.round(levelScore * 100) / 100,
  };

  if (!prev) {
    return Object.assign(base, {
      momScore: 50,
      heat: Math.round(((2 * levelScore + 50) / 3) * 100) / 100,
      yoyPct: null,
      comparableYoyPct: null,
      momentumAvailable: false,
      momentumBasis: 'none',
    });
  }

  /* 2022、2023 两年都存在「高才通刚上线/未上线」的口径断裂，动量改用核心三渠道 */
  const keys = (row.year === 2022 || row.year === 2023) ? CORE : ALL;
  const now = sum(row, keys);
  const before = sum(prev, keys);
  const g = Math.log1p(now) - Math.log1p(before);
  const momScore = sigmoid(g / P.sGrowth);

  return Object.assign(base, {
    momScore: Math.round(momScore * 100) / 100,
    heat: Math.round(((2 * levelScore + momScore) / 3) * 100) / 100,
    yoyPct: (() => { const v = yoyPct(talent, sum(prev, ALL)); return v == null ? null : Math.round(v * 100) / 100; })(),
    comparableYoyPct: (() => { const v = yoyPct(now, before); return v == null ? null : Math.round(v * 100) / 100; })(),
    momentumAvailable: true,
    momentumBasis: keys === CORE ? 'core' : 'all',
  });
});

const cur = out[out.length - 1];
const peak = out.reduce((a, r) => (r.talent > a.talent ? r : a), out[0]);

const doc = {
  updatedAt: raw.updatedAt,
  unit: raw.unit,
  note: raw.note,
  sources: raw.sources,
  method: {
    id: METHOD,
    formula: '综合 = (2 × 规模分 + 动量分) / 3；规模分 = S((ln(1+T) − μ)/sₗ)；动量分 = S(g/sᵍ)',
    constants: { mu: P.mu, sLevel: P.sLevel, sGrowth: P.sGrowth },
    weights: { level: 2, momentum: 1 },
    coreKeys: CORE,
    allKeys: ALL,
    note: '2022–2023 年动量取核心三渠道（高才通尚未形成可比基数）；2016 年无上年数据，动量按 50 参与合成',
    frozen: true,
  },
  current: {
    year: cur.year,
    heat: cur.heat,
    levelScore: cur.levelScore,
    momScore: cur.momScore,
    talent: cur.talent,
    dependant: cur.dependant,
    student: cur.student,
    totalInbound: cur.totalInbound,
    yoyPct: cur.yoyPct,
    comparableYoyPct: cur.comparableYoyPct,
    momentumAvailable: cur.momentumAvailable,
    peakYear: peak.year,
    peakTalent: peak.talent,
    mix: [
      { key: 'ttps', label: '高才通', value: cur.ttps || 0 },
      { key: 'asmtp', label: '专才', value: cur.asmtp || 0 },
      { key: 'iang', label: '非本地毕业生', value: cur.iang || 0 },
      { key: 'qmas', label: '优才', value: cur.qmas || 0 },
    ].map((m) => Object.assign(m, { pct: cur.talent ? Math.round((m.value / cur.talent) * 1000) / 10 : 0 })),
  },
  years: out,
};

fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n', 'utf8');
console.log('[inbound] ' + cur.year + ' 综合 ' + cur.heat + '｜规模 ' + cur.levelScore +
  '｜动量 ' + cur.momScore + '｜' + METHOD);
