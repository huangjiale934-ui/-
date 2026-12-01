const fs = require('fs');
const path = require('path');

const imm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'immigration', 'index.json'), 'utf8'));
const idx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'index.json'), 'utf8'));
const hsi = idx.items.HSI.series || [];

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
  const iso = new Date(Date.UTC(y, q * 3, 0)).toISOString().slice(0, 10);
  return { quarter: h.quarter, b: h.bIndex, a: h.aIndex, pt: pointAt(iso) };
});

const q = [];
for (let i = 1; i < rows.length; i++) {
  if (!rows[i].pt || !rows[i - 1].pt) continue;
  q.push({
    quarter: rows[i].quarter,
    b: rows[i].b,
    db: +(rows[i].b - rows[i - 1].b).toFixed(1),
    ret: +(((rows[i].pt.v / rows[i - 1].pt.v) - 1) * 100).toFixed(2),
    lvl: rows[i].pt.v,
  });
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 4) return NaN;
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

function fwd(n) {
  const xs = [], ys = [];
  for (let i = 0; i + n < q.length; i++) {
    xs.push(q[i].b);
    let cum = 1;
    for (let k = 1; k <= n; k++) cum *= 1 + q[i + k].ret / 100;
    ys.push((cum - 1) * 100);
  }
  return { xs, ys };
}

/* 波动率：季度内恒指周收益的标准差 */
function volOf(i) {
  const start = q[i - 1] ? q[i - 1].quarter : null;
  return null;
}

console.log('检验 1：移民 B 水平 vs 当季回报      r =', pearson(q.map(r => r.b), q.map(r => r.ret)).toFixed(3), '(n=' + q.length + ')');
console.log('检验 2：移民 B 季环比 ΔB vs 当季回报 r =', pearson(q.map(r => r.db), q.map(r => r.ret)).toFixed(3), '(n=' + q.length + ')');
[1, 2, 3].forEach((n) => {
  const f = fwd(n);
  console.log('检验 3：移民 B vs 未来 ' + n + ' 季累计回报  r =', pearson(f.xs, f.ys).toFixed(3), '(n=' + f.xs.length + ')');
});

/* 检验 4：移民 B 与「当季恒指振幅」（最高-最低）/最低 */
const qHiLo = [];
for (let i = 1; i < rows.length; i++) {
  if (!rows[i].pt || !rows[i - 1].pt) continue;
  const from = rows[i - 1].pt.d, to = rows[i].pt.d;
  const seg = hsi.filter(([d]) => d >= from && d <= to).map(([, v]) => v);
  if (seg.length < 5) continue;
  const hi = Math.max.apply(null, seg), lo = Math.min.apply(null, seg);
  qHiLo.push({ b: rows[i].b, amp: ((hi - lo) / lo) * 100 });
}
console.log('检验 4：移民 B vs 当季恒指振幅    r =', pearson(qHiLo.map(r => r.b), qHiLo.map(r => r.amp)).toFixed(3), '(n=' + qHiLo.length + ')');

/* 检验 5：分量 A（出境动量）vs 当季回报（样本含 valid 季） */
const withA = q.filter((r, i) => rows[i + 1] && rows[i + 1].a != null);
console.log('检验 5：分量 A vs 当季回报        r =',
  withA.length >= 4 ? pearson(withA.map(r => rows[q.indexOf(r) + 1].a), withA.map(r => r.ret)).toFixed(3) : 'n/a',
  '(n=' + withA.length + ')');
