#!/usr/bin/env node
/* 移民基本面冷热指数 · 生成器（2026-12-01，9.0）
 * ====================================================================
 * 口径（v1）：
 *   分量 B（已接入）=「以永久離港為由提早提取強積金」季度金额（积金局统计摘要，
 *   data/immigration/mpfa-quarterly.json 人工核对录入，来源逐条标注）。
 *   对已知历史窗做 min-max 归一到 0–100：高 = 离港提取压力高（移民离港热度上升）。
 *   分量 A（预约动量，入境处 24 天配额余量降幅）= 待接入：入境处接口对本机 WAF 封锁
 *   （Incapsula），报文契约未逆向（博文方称涉及解密）。接口契约明确后在此挂入，
 *   届时权重改为 A 60% + B 40%。当前 A 缺位时 B 权重 100%，模块如实标注「日度动量待接入」。
 * 纪律：不插值、不前填；季度序列只在官方公布新摘要时新增一行（ quarterly-due 类提醒
 *   由 run-issues 检查 index.json 的 updatedAt 龄期）。
 * 用法：node tools/immigration-index.js   （幂等，daily.sh / deploy.yml 均可安全重跑）
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'data', 'immigration', 'mpfa-quarterly.json');
const OUT = path.join(__dirname, '..', 'data', 'immigration', 'index.json');

function levelOf(v) {
  if (v == null) return '';
  if (v <= 20) return 'cold';
  if (v <= 40) return 'cool';
  if (v <= 60) return 'neutral';
  if (v <= 80) return 'warm';
  return 'hot';
}

(function main() {
  const src = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  const qs = (src.quarters || []).filter((q) => q.amount != null).slice().sort((a, b) => a.quarter.localeCompare(b.quarter));
  if (qs.length < 2) { console.error('[immigration] 样本不足，放弃写入'); process.exit(1); }

  const lo = Math.min(...qs.map((q) => q.amount));
  const hi = Math.max(...qs.map((q) => q.amount));
  const history = qs.map((q) => ({
    quarter: q.quarter,
    index: Math.round(((q.amount - lo) / (hi - lo)) * 1000) / 10,
    amount: q.amount,
    claims: q.claims == null ? null : q.claims,
  }));
  const cur = history[history.length - 1];
  const prev = history[history.length - 2];
  /* 去年同季（按季度序号匹配；缺失则 null，不硬造） */
  const qn = cur.quarter.slice(-1);
  const yoyRec = history.find((h) => h.quarter.slice(0, 4) === String(+cur.quarter.slice(0, 4) - 1) && h.quarter.slice(-1) === qn) || null;

  const doc = {
    updatedAt: Date.now(),
    generatedBy: 'tools/immigration-index.js',
    caliber: {
      v: 1,
      desc: '离港基本面分（积金局「永久離港」季度提取金额，历史窗 min-max 归一 0–100）',
      bookingMomentum: 'pending',   /* 入境处 24 天配额动量：接口契约未逆向，接入后权重 A60/B40 */
      weights: { departure: 1.0, booking: 0.0 },
      levelBands: { cold: '0–20', cool: '20–40', neutral: '40–60', warm: '60–80', hot: '80–100' },
    },
    current: {
      quarter: cur.quarter,
      index: cur.index,
      level: levelOf(cur.index),
      amount: cur.amount,
      claims: cur.claims,
      prevIndex: prev ? prev.index : null,
      prevQuarter: prev ? prev.quarter : null,
      yoyIndex: yoyRec ? yoyRec.index : null,
      yoyQuarter: yoyRec ? yoyRec.quarter : null,
      yoyAmountPct: (() => { const y = history.find((h) => h.quarter.slice(0, 4) === String(+cur.quarter.slice(0, 4) - 1) && h.quarter.slice(-1) === qn); return y ? Math.round(((cur.amount / y.amount - 1) * 100) * 10) / 10 : null; })(),
    },
    history,
    sources: src.sources || [],
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1));
  console.log('[immigration] 指数已生成：' + cur.quarter + ' = ' + cur.index + '（' + levelOf(cur.index) + '）｜历史 ' + history.length + ' 个季度 → ' + OUT);
}) ();
