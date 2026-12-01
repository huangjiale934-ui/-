const fs = require('fs');
const path = require('path');

const imm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'immigration', 'index.json'), 'utf8'));
const idx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'index.json'), 'utf8'));

const hsi = (idx.items.HSI.series || []);
/* 找每个季度末（或之前最近一个交易日）的点位 */
function pointAt(iso) {
  let best = null;
  for (const [d, v] of hsi) {
    if (d <= iso) best = { d, v };
    else break;
  }
  return best;
}

const rows = imm.history.map((h) => {
  const y = +h.quarter.slice(0, 4), q = +h.quarter.slice(-1);
  const endMonth = q * 3;
  const d = new Date(Date.UTC(y, endMonth, 0));
  const iso = d.toISOString().slice(0, 10);
  return { quarter: h.quarter, b: h.bIndex, a: h.aIndex, endIso: iso, pt: pointAt(iso) };
});

const out = [];
for (let i = 1; i < rows.length; i++) {
  const cur = rows[i], prev = rows[i - 1];
  if (!cur.pt || !prev.pt) continue;
  const ret = (cur.pt.v / prev.pt.v - 1) * 100;
  out.push({ quarter: cur.quarter, b: cur.b, ret: Math.round(ret * 100) / 100, hsi: Math.round(cur.pt.v) });
}

function pearson(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return num / Math.sqrt(dx * dy);
}

const xs = out.map((r) => r.b);
const ys = out.map((r) => r.ret);

console.log('季度  移民B  恒指回报%  恒指点位');
out.forEach((r) => console.log(
  r.quarter + '  ' + String(r.b).padStart(5) + '  ' + String(r.ret).padStart(8) + '  ' + r.hsi));

console.log('');
console.log('样本数:', out.length);
console.log('相关系数 r =', pearson(xs, ys).toFixed(3));

/* 同时算：移民 B 与「下一季」恒指回报（领先性检验） */
const xs2 = out.slice(0, -1).map((r) => r.b);
const ys2 = out.slice(1).map((r) => r.ret);
console.log('移民B vs 下一季回报 r =', pearson(xs2, ys2).toFixed(3), '（样本', xs2.length, '）');
