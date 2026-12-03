#!/usr/bin/env node
/**
 * 来港人才热度指数（2026-12-02）
 * ============================================================
 * 目的：领导要的是「有多少人移居来港」——这些新香港人会开强积金账户，是潜在客户。
 *       原「移民基本面冷热指数」测的是离港，方向相反，不能反推，所以单独建这条。
 *
 * 数据：入境处开放数据「签证统计」年度获批宗数（2016–2025）
 *       专才 ASMTP / 优才 QMAS / 非本地毕业生 IANG / 高才通 TTPS
 *       （受养人单列，不计入人才口径）
 *
 * 指数：以 2016–2019（疫情前常态）四年合计的均值为基期 100
 *       index = 当年人才获批合计 / 基期 × 100
 *       选基期法而不是分位法：年度数据只有 10 个点，分位太粗；基期法可直接读成
 *       「相当于疫情前的 N%」，业务方最容易理解。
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

rows.forEach((r) => {
  r.talent = (r.asmtp || 0) + (r.qmas || 0) + (r.iang || 0) + (r.ttps || 0);
  r.totalInbound = r.talent + (r.dependant || 0);
});

const BASE_YEARS = [2016, 2017, 2018, 2019];
const baseRows = rows.filter((r) => BASE_YEARS.indexOf(r.year) >= 0);
if (baseRows.length !== 4) {
  console.error('[inbound] 基期年份不全，期望 2016–2019，实际 ' + baseRows.map((r) => r.year).join(','));
  process.exit(1);
}
const baseSum = baseRows.reduce((a, r) => a + r.talent, 0);
const baseAvg = baseSum / baseRows.length;

/* 0-100 热度：固定锚点，0 = 2020 年疫情低点，100 = 2023 年历史峰值。
   比「基期=100」更好讲：客户一眼知道现在离最冷/最热有多远。 */
const ANCHOR_LOW = Math.min.apply(null, rows.map((r) => r.talent));
const ANCHOR_LOW_YEAR = (rows.find((r) => r.talent === ANCHOR_LOW) || {}).year;
const ANCHOR_HIGH = Math.max.apply(null, rows.map((r) => r.talent));
const ANCHOR_HIGH_YEAR = (rows.find((r) => r.talent === ANCHOR_HIGH) || {}).year;

/* 0-100 热度（2026-12-03 三次修正：改用 logistic）：
   前两版都是「截断」——超过上锚就顶死在 100，低于下锚就压成 0，区间外没有分辨力。
   改为 S 型（logistic）映射：分数 = 100 / (1 + (中点 / 当年获批)^k)
     · 中点 = 2016–2019 均值（疫情前常态）= 50 分
     · k 由「15 万宗 = 95 分」定标 → k = ln(19) / ln(150000 / 中点) ≈ 1.573
     · 任何正数都有分数，且严格落在 (0,100) 开区间内：
       15 万 ≈ 95，30 万 ≈ 98.3，100 万 ≈ 99.7；5000 宗 ≈ 8，1000 宗 ≈ 0.6
   这正好是用户要的「越靠近两端，需要增加的数值越大」。 */
const HEAT_MID = baseAvg;                 /* 中点：2016–2019 均值 = 50 分 */
const HEAT_K = Math.log(19) / Math.log(150000 / HEAT_MID);   /* 15 万 → 95 分 */

rows.forEach((r) => {
  r.index = Math.round((r.talent / baseAvg) * 1000) / 10;   /* 基期倍数，保留供参考 */
  const s = 1 / (1 + Math.pow(HEAT_MID / Math.max(1, r.talent), HEAT_K));
  r.heat = Math.round(Math.min(99.9, Math.max(0.1, s * 100)) * 10) / 10;
});

const cur = rows[rows.length - 1];
const prev = rows[rows.length - 2];
const yoy = prev && prev.talent ? ((cur.talent / prev.talent - 1) * 100) : null;
const peak = rows.reduce((a, r) => (r.talent > a.talent ? r : a), rows[0]);

/* 结构占比（最新一年） */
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
  base: { years: BASE_YEARS, talent: Math.round(baseAvg), method: 'index = 当年人才获批合计 / 2016–2019 均值 × 100' },
  heatAnchor: {
    mid: Math.round(HEAT_MID), midScore: 50,
    k: Math.round(HEAT_K * 1000) / 1000,
    method: 'heat = 100 / (1 + (23072 / 当年获批)^1.573)，logistic，永不触顶触底',
    note: '15 万≈95 分，30 万≈98.3，100 万≈99.7；5000 宗≈8 分。两端越走越密，不会卡在 0 或 100',
  },


  current: {
    year: cur.year,
    index: cur.index,
    heat: cur.heat,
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
    asmtp: r.asmtp,
    qmas: r.qmas,
    iang: r.iang,
    ttps: r.ttps,
    talent: r.talent,
    dependant: r.dependant,
    student: r.student || 0,
    totalInbound: r.totalInbound,
    index: r.index,
    heat: r.heat,
  })),
};

fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n', 'utf8');
console.log('[inbound] ' + cur.year + ' 人才获批 ' + cur.talent + ' 宗｜指数 ' + cur.index +
  '（基期 ' + Math.round(baseAvg) + '）｜受养人 ' + cur.dependant + '｜峰值 ' + peak.year + ' ' + peak.talent);
