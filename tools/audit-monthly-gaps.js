/**
 * 月度缺口扫描（tools/audit-monthly-gaps.js）—— 2026-12-02
 * 背景：新地计划 10 只基金 2026-10 整月缺失（HKET 未抓到），由官方 PDF 补回后零差异。
 * 推断可能存在同类整月缺口，故对全库逐只按月统计，找出「某月天数异常少」的。
 * 判定：某月在工作日数 >=15 的情况下，实际点数 < 该月工作日数 * 0.6 → 记为缺口。
 */
const fs = require('fs');
const path = require('path');

const HIST = path.join(__dirname, '..', 'data', 'hist');
const files = fs.readdirSync(HIST).filter((f) => /^\d+\.json$/.test(f));

function workdays(y, m) {
  /* m: 1-12 */
  let n = 0;
  const d = new Date(Date.UTC(y, m - 1, 1));
  while (d.getUTCMonth() === m - 1) {
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
}

const gaps = [];
let checked = 0;
files.forEach((f) => {
  let j;
  try { j = JSON.parse(fs.readFileSync(path.join(HIST, f), 'utf8')); } catch (e) { return; }
  const s = j.series || j.points || [];
  if (!Array.isArray(s) || s.length < 5) return;
  checked++;
  const byMonth = {};
  s.forEach((p) => { const k = String(p[0]).slice(0, 7); byMonth[k] = (byMonth[k] || 0) + 1; });
  const first = String(s[0][0]).slice(0, 7);
  const last = String(s[s.length - 1][0]).slice(0, 7);
  /* 只检查首末之间的月份，避免把「尚未推出」算成缺口 */
  Object.entries(byMonth).forEach(([k, n]) => {
    if (k < '2024-01') return;
    if (k <= first || k >= last) return;
    const y = +k.slice(0, 4), m = +k.slice(5, 7);
    const wd = workdays(y, m);
    if (wd >= 15 && n < wd * 0.6) {
      gaps.push({ id: j.id || f.replace('.json', ''), month: k, got: n, expect: wd });
    }
  });
});

const byMonth = {};
gaps.forEach((g) => { byMonth[g.month] = (byMonth[g.month] || 0) + 1; });
const byFund = {};
gaps.forEach((g) => { byFund[g.id] = (byFund[g.id] || 0) + 1; });

console.log('扫描 ' + checked + ' 只基金（2024-01 起、首末之间的月份）');
console.log('缺口条目 ' + gaps.length + ' 条，涉及 ' + Object.keys(byFund).length + ' 只基金');
console.log('');
console.log('按月份汇总（影响基金数）：');
Object.entries(byMonth).sort().forEach(([k, v]) => console.log('  ' + k + '  ' + v + ' 只'));
console.log('');
console.log('缺口最多的基金（前 10）：');
Object.entries(byFund).sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([k, v]) => {
  const months = gaps.filter((g) => g.id === k).map((g) => g.month + '(' + g.got + '/' + g.expect + ')').join(' ');
  console.log('  #' + k + '  ' + v + ' 个月：' + months);
});
