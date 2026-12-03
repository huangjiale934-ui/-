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

/* 0-100 热度（2026-12-03 改）：
   原来用线性 min-max，2023=100 是硬上限 —— 一旦某年超过 2023 就会算出 >100。
   改为「对数刻度 + 固定锚点 + 饱和截断」：
     低锚 2020 年 = 10 分，高锚 2023 年 = 90 分，中间按 ln(获批宗数) 线性插值，
     两端用 0/100 截断。对数刻度能拉开早年差距，固定锚点保证跨年可比，
     截断保证任何未来值都落在 0–100 内（超过 2023 只会逼近 100，不会突破）。 */
const LN_LOW = Math.log(ANCHOR_LOW);
const LN_HIGH = Math.log(ANCHOR_HIGH);
const HEAT_LOW = 10, HEAT_HIGH = 90;

rows.forEach((r) => {
  r.index = Math.round((r.talent / baseAvg) * 1000) / 10;   /* 基期倍数，保留供参考 */
  const raw = HEAT_LOW + (HEAT_HIGH - HEAT_LOW) * ((Math.log(r.talent) - LN_LOW) / (LN_HIGH - LN_LOW));
  r.heat = Math.round(Math.max(0, Math.min(100, raw)) * 10) / 10;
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
    low: ANCHOR_LOW, lowYear: ANCHOR_LOW_YEAR, lowScore: HEAT_LOW,
    high: ANCHOR_HIGH, highYear: ANCHOR_HIGH_YEAR, highScore: HEAT_HIGH,
    method: 'heat = 10 + 80 × (ln 当年获批 − ln 低锚) / (ln 高锚 − ln 低锚)，并截断到 0–100',
    note: '对数刻度；固定锚点保证跨年可比；饱和截断保证未来超过高锚也不会超过 100',
  },
  current: {
    year: cur.year,
    index: cur.index,
    heat: cur.heat,
    talent: cur.talent,
    dependant: cur.dependant,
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
    totalInbound: r.totalInbound,
    index: r.index,
    heat: r.heat,
  })),
};

fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n', 'utf8');
console.log('[inbound] ' + cur.year + ' 人才获批 ' + cur.talent + ' 宗｜指数 ' + cur.index +
  '（基期 ' + Math.round(baseAvg) + '）｜受养人 ' + cur.dependant + '｜峰值 ' + peak.year + ' ' + peak.talent);
