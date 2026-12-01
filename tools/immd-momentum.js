#!/usr/bin/env node
/* 移民动量分量 A · 生成器（2026-12-01，9.1）
 * ====================================================================
 * 数据源（真实可下载，无需浏览器、无 WAF）：
 *   入境处开放数据「Statistics on Daily Passenger Traffic」
 *   https://www.immd.gov.hk/opendata/eng/transport/immigration_clearance/statistics_on_daily_passenger_traffic.csv
 *   字段：Date, Control Point, Arrival/Departure, Hong Kong Residents, Mainland Visitors,
 *        Other Visitors, Total；日更，覆盖 2021-01-01 起，全量约 3.4MB / 6.4 万行。
 *
 * 为什么不用身份证预约配额：该接口（smartics2-services）前置 Incapsula JS 质询，
 *   curl / curl_cffi 一律 403，headless 也拿不到 XHR —— 无法在本机稳定获取。
 *   日度客流是官方开放数据，口径透明、可复核，更适合做长期自动更新的动量分量。
 *
 * 口径：
 *   metric = 机场「香港居民 · 出境」人次（Airport / Departure / Hong Kong Residents）
 *   A_raw(t)  = 该序列的 28 日移动平均（消除周内与假期波动）
 *   A_yoy(t)  = A_raw(t) / A_raw(t-364) - 1，即 28 日 MA 的同比
 *   A_index   = 50 + 50 × clamp(A_yoy / 15%, -1, +1)
 *               （同比 ±15% 视为「显著升温/降温」；0% = 50 中性）
 *
 * ⚠ 口径边界（必须在 UI 如实标注）：机场出境包含移民、留学、长期外派，也包含旅游与商务，
 *   不等于移民人数；它的价值在于「高频、方向一致」——离港活动抬升往往先于离港提取数据体现。
 *
 * 用法：node tools/immd-momentum.js [--offline]
 *   --offline 时不下载，用 data/immigration/immd-daily.csv 缓存
 * 输出：data/immigration/immd-momentum.json
 */
const fs = require('fs');
const path = require('path');

const CSV_URL = 'https://www.immd.gov.hk/opendata/eng/transport/immigration_clearance/statistics_on_daily_passenger_traffic.csv';
const DIR = path.join(__dirname, '..', 'data', 'immigration');
const CSV_PATH = path.join(DIR, 'immd-daily.csv');
const OUT = path.join(DIR, 'immd-momentum.json');
const OFFLINE = process.argv.includes('--offline');

const WIN = 28;            /* 移动平均窗口（天） */
const LAG = 364;           /* 同比滞后（52 周，消除星期效应） */
const SCALE = 15;          /* ±15% 映射到 0/100 */
const MIN_DATE = '2023-01-01';   /* 通关后才纳入（2021-2022 疫情期基数失真） */
const MIN_VALID_Q = '2024Q3';    /* 同比基数进入常态后才算有效：2023-2024H1 的同比是 +900%~+24%，属疫情恢复，非真实动量 */

function ymd(s) { return s; }

async function fetchCsv() {
  if (OFFLINE) {
    if (!fs.existsSync(CSV_PATH)) throw new Error('offline 模式但缺缓存 ' + CSV_PATH);
    return fs.readFileSync(CSV_PATH, 'utf8');
  }
  const res = await fetch(CSV_URL, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; mpf-data/9.1)' },
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error('下载失败 HTTP ' + res.status);
  const txt = await res.text();
  if (txt.length < 100000) throw new Error('下载内容异常（' + txt.length + ' 字节）');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(CSV_PATH, txt);
  return txt;
}

function parseCsv(txt) {
  const lines = txt.replace(/^\uFEFF/, '').split(/\r?\n/);
  const head = lines[0].split(',');
  const iDate = head.indexOf('Date');
  const iCp = head.indexOf('Control Point');
  const iAd = head.indexOf('Arrival / Departure');
  const iHkr = head.indexOf('Hong Kong Residents');
  if (iDate < 0 || iCp < 0 || iAd < 0 || iHkr < 0) throw new Error('CSV 表头不符：' + lines[0].slice(0, 120));

  const byDate = new Map();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const c = line.split(',');
    if (c[iAd] !== 'Departure') continue;
    if (c[iCp] !== 'Airport') continue;
    const dd = c[iDate];
    if (!dd) continue;
    const parts = dd.split('-');            /* dd-mm-yyyy */
    if (parts.length !== 3) continue;
    const iso = parts[2] + '-' + parts[1] + '-' + parts[0];
    const n = parseInt(c[iHkr] || '0', 10);
    if (!isFinite(n)) continue;
    byDate.set(iso, (byDate.get(iso) || 0) + n);
  }
  return byDate;
}

function isoMinusDays(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function main() {
  return fetchCsv().then((txt) => {
    const byDate = parseCsv(txt);
    const dates = Array.from(byDate.keys()).sort();
    if (dates.length < 400) throw new Error('样本不足（' + dates.length + ' 天）');

    /* 28 日 MA（按日历连续累加，缺日按 0 计不插值；官方数据基本无缺日） */
    const ma28 = new Map();
    for (let i = WIN - 1; i < dates.length; i++) {
      let sum = 0;
      for (let k = i - WIN + 1; k <= i; k++) sum += byDate.get(dates[k]) || 0;
      ma28.set(dates[i], sum / WIN);
    }

    /* 同比：364 天前的同日 MA */
    const idxOf = new Map(dates.map((d, i) => [d, i]));
    const dayIdx = new Map();
    dates.forEach((d) => dayIdx.set(d, ma28.get(d)));

    function yoyAt(iso) {
      const v = ma28.get(iso);
      if (!v) return null;
      const prevIso = isoMinusDays(iso, LAG);
      const v0 = ma28.get(prevIso);
      if (!v0 || v0 < 500) return null;
      return (v / v0 - 1) * 100;
    }
    function indexAt(iso) {
      const y = yoyAt(iso);
      if (y == null) return null;
      const c = Math.max(-1, Math.min(1, y / SCALE));
      return Math.round((50 + 50 * c) * 10) / 10;
    }

    const usable = dates.filter((d) => d >= MIN_DATE);
    const last = usable[usable.length - 1];

    /* 季度末收盘：每个季度最后一个有数据的日子 */
    const quarterEnds = {};
    usable.forEach((d) => {
      const y = d.slice(0, 4), m = +d.slice(5, 7);
      const q = Math.floor((m - 1) / 3) + 1;
      quarterEnds[y + 'Q' + q] = d;
    });
    const qIndex = {};
    Object.keys(quarterEnds).sort().forEach((q) => {
      const d = quarterEnds[q];
      const v = indexAt(d);
      if (v == null) return;
      qIndex[q] = {
        date: d, index: v,
        yoyPct: Math.round(yoyAt(d) * 10) / 10,
        ma28: Math.round(ma28.get(d)),
        valid: q >= MIN_VALID_Q,
      };
    });
    const validCount = Object.keys(qIndex).filter((q) => qIndex[q].valid).length;

    /* 最近 30 天的序列，供模块展示日度趋势 */
    const recent = usable.slice(-30).map((d) => ({
      date: d,
      ma28: Math.round(ma28.get(d)),
      yoyPct: yoyAt(d) == null ? null : Math.round(yoyAt(d) * 10) / 10,
      index: indexAt(d),
    })).filter((x) => x.index != null);

    const curYoy = yoyAt(last);
    const doc = {
      updatedAt: Date.now(),
      generatedBy: 'tools/immd-momentum.js',
      source: {
        name: '入境处「Statistics on Daily Passenger Traffic」开放数据',
        url: CSV_URL,
        freq: '日更',
        rows: byDate.size,
      },
      caliber: {
        metric: '机场・香港居民・出境人次（28 日移动平均同比）',
        window: WIN,
        lagDays: LAG,
        scalePct: SCALE,
        map: 'index = 50 + 50 × clamp(yoy / 15%, -1, 1)',
        validFrom: MIN_VALID_Q,
        validNote: '2024Q3 之前的同比对比疫情期基数（+900%~+24%），标记 valid:false，不参与指数合成',
        caveat: '机场出境含移民、留学、长期外派，也含旅游与商务，不等于移民人数；仅作高频方向指标',
      },
      latest: {
        date: last,
        ma28: Math.round(ma28.get(last)),
        yoyPct: curYoy == null ? null : Math.round(curYoy * 10) / 10,
        index: indexAt(last),
      },
      quarterEnds: qIndex,
      recent,
    };

    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(doc, null, 1));
    console.log('[immd] ' + last + ' 机场香港居民出境 MA28=' + doc.latest.ma28 +
      '，同比 ' + (doc.latest.yoyPct == null ? 'n.a.' : doc.latest.yoyPct + '%') +
      '，动量分 ' + doc.latest.index + '｜季度末 ' + Object.keys(qIndex).length + ' 个（有效 ' + validCount + '）→ ' + OUT);
    return doc;
  });
}

main().catch((e) => {
  console.error('[immd] 失败：' + e.message);
  process.exit(1);
});
