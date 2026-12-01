const fs = require('fs');
const path = require('path');

const imm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'immigration', 'index.json'), 'utf8'));
const idx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'index.json'), 'utf8'));

function pointAt(code, iso) {
  const s = (idx.items[code] || {}).series || [];
  let best = null;
  for (const [d, v] of s) {
    if (d <= iso) best = v;
    else break;
  }
  return best;
}

const rows = imm.history.map((h) => {
  const y = +h.quarter.slice(0, 4), q = +h.quarter.slice(-1);
  const iso = new Date(Date.UTC(y, q * 3, 0)).toISOString().slice(0, 10);
  return { quarter: h.quarter, b: h.bIndex, a: h.aIndex, iso };
});

function ret(code, isoFrom, isoTo) {
  const a = pointAt(code, isoFrom), b = pointAt(code, isoTo);
  if (!a || !b) return null;
  return (b / a - 1) * 100;
}

const out = [];
for (let i = 1; i < rows.length; i++) {
  const from = rows[i - 1].iso, to = rows[i].iso;
  const hsi = ret('HSI', from, to);
  const tech = ret('HSTECH', from, to);
  const soe = ret('HSCEI', from, to);
  if (hsi == null || tech == null) continue;
  out.push({
    quarter: rows[i].quarter,
    b: rows[i].b,
    hsi: +hsi.toFixed(2),
    tech: +tech.toFixed(2),
    spread: +(hsi - tech).toFixed(2),      /* >0 表示本地股跑赢科技 */
    soeSpread: soe == null ? null : +(hsi - soe).toFixed(2),
  });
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

console.log('季度     移民B   HSI%     HSTECH%  价差(HSI-科技)');
out.forEach((r) => console.log(
  r.quarter + '  ' + String(r.b).padStart(5) + '  ' + String(r.hsi).padStart(7) + '  ' +
  String(r.tech).padStart(8) + '  ' + String(r.spread).padStart(8)));

console.log('');
console.log('n =', out.length);
console.log('移民B vs HSI 回报          r =', pearson(out.map(r => r.b), out.map(r => r.hsi)).toFixed(3));
console.log('移民B vs (HSI - 恒生科技)  r =', pearson(out.map(r => r.b), out.map(r => r.spread)).toFixed(3));

/* 用 A 分量（出境动量）也有样本更少，先看 B */
