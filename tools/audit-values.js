/**
 * 值正确性体检（tools/audit-values.js）—— 2026-12-02
 * 与 audit-data.js（齐全度）互补：这里查「值对不对」，不查「有没有」。
 *   1. 必填字段缺失分布
 *   2. market 汇总 vs 基金明细重算
 *   3. nav-perf 极端值
 *   4. holdings 加总
 *   5. 净值小数位（应 <=4）
 */
const fs = require('fs');
const path = require('path');

const D = (p) => path.join(__dirname, '..', 'data', p);
const read = (p) => JSON.parse(fs.readFileSync(D(p), 'utf8'));

const out = [];
const note = (level, msg) => out.push({ level, msg });

/* 1. funds 字段完整性 */
const funds = read('funds.json');
const F = funds.funds || [];
['id', 'fundBase', 'trustee', 'type', 'risk', 'nav'].forEach((k) => {
  const missing = F.filter((f) => f[k] == null || f[k] === '').length;
  if (missing) note(missing > 20 ? 'warn' : 'info', 'funds.' + k + ' 缺失 ' + missing + '/' + F.length);
});
const noNav = F.filter((f) => !(f.nav > 0)).length;
if (noNav) note('info', '无明显净值（nav<=0 或空）' + noNav + ' 只');

const tooPrecise = F.filter((f) => {
  const m = String(f.nav == null ? '' : f.nav).match(/\.(\d+)/);
  return m && m[1].length > 4;
});
if (tooPrecise.length) note('critical', '净值小数位 >4 的有 ' + tooPrecise.length + ' 只（应统一 4 位）');

/* 2. market 汇总 vs 明细 */
try {
  const m = read('market.json');
  const tf = m.totalFunds || (m.kpi && m.kpi.totalFunds);
  if (tf && tf !== F.length) note('critical', 'market.totalFunds=' + tf + ' 与 funds 条数 ' + F.length + ' 不一致');
  if (Array.isArray(m.byType)) {
    const sumN = m.byType.reduce((a, b) => a + (+b.count || 0), 0);
    if (sumN && sumN !== F.length) note('warn', 'byType 基金数合计 ' + sumN + ' ≠ ' + F.length);
  }
  if (Array.isArray(m.byTrustee)) {
    const sum = m.byTrustee.reduce((a, b) => a + (+b.size || 0), 0);
    const total = m.totalSize || (m.kpi && m.kpi.totalSize);
    if (total && Math.abs(sum / total - 1) > 0.02) {
      note('warn', 'byTrustee 规模合计 ' + sum.toFixed(0) + ' 与 totalSize ' + total + ' 偏差 ' + ((sum / total - 1) * 100).toFixed(1) + '%');
    }
  }
} catch (e) { note('warn', 'market.json 读取失败：' + e.message); }

/* 3. nav-perf 极端值 */
try {
  const np = read('nav-perf.json');
  const rows = np.funds || [];
  ['y1', 'm1', 'd1', 'ytd'].forEach((k) => {
    const vals = rows.map((r) => r[k]).filter((v) => typeof v === 'number' && isFinite(v));
    if (!vals.length) return;
    const bad = vals.filter((v) => Math.abs(v) > 300);
    if (bad.length) note('critical', 'nav-perf.' + k + ' 有 ' + bad.length + ' 个 |值|>300%：' + bad.slice(0, 5).join(', '));
  });
  const asOf = np.meta && np.meta.asOf;
  if (asOf && funds.navAsOf && asOf !== funds.navAsOf) {
    note('warn', 'nav-perf.asOf=' + asOf + ' 与 funds.navAsOf=' + funds.navAsOf + ' 不一致');
  }
} catch (e) { note('warn', 'nav-perf.json 读取失败：' + e.message); }

/* 4. holdings 加总 */
try {
  const h = read('holdings.json');
  const hf = h.funds || {};
  let allocBad = 0, topBad = 0, emptyTop = 0;
  Object.entries(hf).forEach(([, x]) => {
    const a = x.alloc || [];
    if (a.length) {
      const s = a.reduce((p, c) => p + (+c.weight || 0), 0);
      if (Math.abs(s - 100) > 1) allocBad++;
    }
    const t = x.top10 || [];
    if (!t.length) emptyTop++;
    else if (t.reduce((p, c) => p + (+c.weight || 0), 0) > 101) topBad++;
  });
  note(allocBad ? 'warn' : 'info', '持仓分布合计偏离 100% 超 1 点：' + allocBad + ' 只');
  note(topBad ? 'warn' : 'info', 'top10 合计 >101%：' + topBad + ' 只');
  note('info', '有持仓但无 top10：' + emptyTop + ' 只');
} catch (e) { note('warn', 'holdings.json 读取失败：' + e.message); }

/* 5. 移民指数自洽 */
try {
  const imm = read('immigration/index.json');
  const hs = imm.history || [];
  const okPct = hs.every((h) => h.index >= 0 && h.index <= 100);
  if (!okPct) note('critical', '移民指数有超出 0-100 的值');
  const last = hs[hs.length - 1];
  if (last && imm.current && Math.abs(last.index - imm.current.index) > 0.05) {
    note('critical', '移民指数 current=' + imm.current.index + ' 与历史末点 ' + last.index + ' 不一致（仪表与折线会对不上）');
  } else note('info', '移民指数仪表与历史末点一致：' + (last ? last.index : 'n/a'));
} catch (e) { note('warn', 'immigration/index.json 读取失败：' + e.message); }

const order = { critical: 0, warn: 1, info: 2 };
out.sort((a, b) => order[a.level] - order[b.level]);
out.forEach((o) => console.log('[' + o.level + '] ' + o.msg));
const c = out.filter((o) => o.level === 'critical').length;
const w = out.filter((o) => o.level === 'warn').length;
console.log('');
console.log('值体检：critical ' + c + ' / warn ' + w + ' / info ' + (out.length - c - w));
process.exit(c ? 1 : 0);
