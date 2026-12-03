#!/usr/bin/env node
/**
 * 入境处身份证预约配额 —— 每日快照累积器（2026-12-03）
 * ============================================================
 * 背景：预约系统只提供「此刻各办事处最近可约日期」，没有历史接口。
 *       要用它做趋势，唯一办法是从今天起每天存一份快照。
 *
 * 用法（在有网络权限的机器上，建议每个工作日 09:00 / 15:00 各跑一次）：
 *   IMMD_QUOTA_ENDPOINT="https://<接口地址>" node tools/immd-quota-snapshot.js
 *
 * 说明：
 *   - 接口地址由技术部脚本 immd_quota_to_excel.py 里的 ENDPOINT 提供（本机被 403 拦，需在能访问的环境跑）。
 *   - 每次运行写两个文件：
 *       data/immigration/quota/YYYY-MM-DD.json   当日原始响应（完整留档）
 *       data/immigration/quota-index.json        逐日摘要（各办事处最近可约日期 → 等待天数）
 *   - 同一天重复运行会覆盖当日文件，不会重复计数。
 *   - 失败静默退出（退出码 0），不阻断 daily.sh。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'data', 'immigration', 'quota');
const IDX = path.join(ROOT, 'data', 'immigration', 'quota-index.json');
const ENDPOINT = process.env.IMMD_QUOTA_ENDPOINT || '';
const SVC = process.env.IMMD_QUOTA_SVC || '579';

function hkToday() {
  const d = new Date(Date.now() + 8 * 3600e3);
  return d.toISOString().slice(0, 10);
}

function get(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      res.setEncoding('utf8');
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
        try { resolve(JSON.parse(s)); } catch (e) { reject(new Error('非 JSON 响应')); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}

/* 不同版本接口字段名不一致，这里做宽容解析：抽出 {日期, 办事处, 一般/延长 状态} */
function normalize(payload) {
  const rows = [];
  const walk = (node, ctx) => {
    if (!node) return;
    if (Array.isArray(node)) return node.forEach((x) => walk(x, ctx));
    if (typeof node !== 'object') return;
    const day = node.date || node.quotaDate || node.apptDate || node.day || ctx.day;
    const office = node.officeName || node.office || node.centreName || ctx.office;
    const regular = node.quotaG ?? node.regularQuota ?? node.quotaStatusG;
    const extended = node.quotaY ?? node.extendedQuota ?? node.quotaStatusY;
    if (day && (regular != null || extended != null)) {
      rows.push({ day: String(day).slice(0, 10), office: office || '—', regular: regular, extended: extended });
    }
    Object.keys(node).forEach((k) => {
      if (node[k] && typeof node[k] === 'object') walk(node[k], { day: day, office: office || ctx.office });
    });
  };
  walk(payload, {});
  return rows;
}

(async () => {
  if (!ENDPOINT) {
    console.error('[quota] 未设置 IMMD_QUOTA_ENDPOINT，跳过。');
    process.exit(0);
  }
  const day = hkToday();
  const url = ENDPOINT + (ENDPOINT.indexOf('?') >= 0 ? '&' : '?') + 'svcId=' + SVC + '&t=' + Date.now() + '&_=' + Date.now();

  let payload;
  try {
    payload = await get(url);
  } catch (e) {
    console.error('[quota] 抓取失败（不阻断）：' + e.message);
    process.exit(0);
  }

  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, day + '.json'), JSON.stringify(payload, null, 1), 'utf8');

  const rows = normalize(payload);
  const earliest = {};
  rows.forEach((r) => {
    if (r.day < day) return;
    if (r.regular == null && r.extended == null) return;
    if (!earliest[r.office] || r.day < earliest[r.office]) earliest[r.office] = r.day;
  });
  const waits = Object.keys(earliest).map((o) => ({
    office: o,
    earliest: earliest[o],
    days: Math.round((Date.parse(earliest[o]) - Date.parse(day)) / 86400000),
  }));

  let idx = { updatedAt: day, days: [] };
  try { idx = JSON.parse(fs.readFileSync(IDX, 'utf8')); } catch (e) {}
  idx.updatedAt = day;
  idx.days = (idx.days || []).filter((d) => d.date !== day);
  idx.days.push({
    date: day,
    records: rows.length,
    minWait: waits.length ? Math.min.apply(null, waits.map((w) => w.days)) : null,
    maxWait: waits.length ? Math.max.apply(null, waits.map((w) => w.days)) : null,
    offices: waits,
  });
  idx.days.sort((a, b) => (a.date < b.date ? -1 : 1));
  fs.writeFileSync(IDX, JSON.stringify(idx, null, 1) + '\n', 'utf8');

  console.log('[quota] ' + day + '｜记录 ' + rows.length + ' 条｜办事处 ' + waits.length +
    '｜最短等待 ' + (idx.days[idx.days.length - 1].minWait) + ' 天｜累计 ' + idx.days.length + ' 天');
})();
