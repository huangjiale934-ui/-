/* 首页：香港强积金市场概览 + 市场排行榜
 * 数据来自 /api/market（服务端按积金局官方数值直接汇总，只做求和与算术平均）
 * 图表全部为原生 SVG —— 涨红跌绿（中国惯例），不引入任何第三方图表库。
 */
(function () {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  /* 多语言取值（统一用 TT，避免与循环变量同名冲突） */
  const TT = (k, f) => (typeof window.t === 'function' ? window.t(k, f) : (f != null ? f : k));
  /* 带占位符的长句翻译：{x} 由调用处替换，避免把一句话拆成十几个碎片键 */
  const TQ = (k, map) => {
    let out = TT(k);
    Object.keys(map || {}).forEach((key) => { out = out.split('{' + key + '}').join(String(map[key])); });
    return out;
  };

  /** 规模入参单位为「百万港元」，按量级转成易读的亿 / 万亿 */
  function fmtSize(m) {
    if (m == null || Number.isNaN(m)) return '—';
    const en = (typeof window.getLang === 'function' && window.getLang() === 'en');
    if (Math.abs(m) >= 1e6) return en ? 'HK$' + (m / 1e6).toFixed(2) + 'tn' : (m / 1e6).toFixed(2) + ' ' + TT('万亿');
    if (Math.abs(m) >= 100) {
      return en ? 'HK$' + (m / 1000).toFixed(1) + 'bn'
        : Math.round(m / 100).toLocaleString('zh-CN') + ' ' + TT('亿');
    }
    return en ? 'HK$' + m.toFixed(0) + 'm' : m.toFixed(0) + ' ' + TT('百万');
  }
  const num = (v, d) => (v == null ? '—' : Number(v).toLocaleString('zh-CN', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }));
  const pctv = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%');
  const sgn = (v) => (v == null ? 'flat' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

  /* ---------------- 配色 ---------------- */
  /* 2026-10-22（领导定）：全站图表配色改为「蓝 + 浅绿」双色，风险级别用蓝色由浅至深。
     保留 ?pal=old 可回看旧六色板；?pal=mono 为单色蓝备选。 */
  const PAL_MODE = (function () {
    try { return String(new URLSearchParams(location.search).get('pal') || '').toLowerCase(); }
    catch (e) { return ''; }
  })();
  const PAL_OLD = PAL_MODE === 'old';
  const PAL_MONO = PAL_MODE === 'mono';
  const PAL_BG = !PAL_OLD && !PAL_MONO;      /* 默认：蓝 + 浅绿 */
  /* 蓝绿交替，绿色一律取浅调（#7ed3b2 起），避免与「下跌绿」抢注意力 */
  const PALETTE = PAL_MONO
    ? ['#dbeaf9', '#c3daf2', '#a9cbea', '#8fbce3', '#76acdc', '#5d9cd4']
    : PAL_OLD
      ? ['#1f5fa8', '#2f9e8f', '#e0a13e', '#7b6bb0', '#d4695f', '#6b7f99']
      /* 2026-10-29（5.0）：整体加深一档——深蓝 / logo 绿 / 中蓝 / 浅绿 / 亮蓝 / 淡绿 */
      : ['#0b5fa5', '#8cc63f', '#2e86c8', '#b5d96b', '#7bbef4', '#d7e9b8'];
  const PALETTE_TR = PAL_MONO
    ? ['#dbeaf9', '#c3daf2', '#a9cbea', '#8fbce3', '#76acdc', '#eef6fd']
    : PAL_OLD
      ? ['#1f5fa8', '#2f9e8f', '#e0a13e', '#7b6bb0', '#d4695f', '#b9c2cf']
      : ['#0b5fa5', '#8cc63f', '#2e86c8', '#b5d96b', '#7bbef4', '#d7e9b8'];
  const C_UP = '#d93025';   // 涨 · 红
  const C_DOWN = '#12996b'; // 跌 · 绿
  const C_FLAT = '#7a8699';
  /* 2026-10-29（5.0，用户指定）：市场温度计单独用「品牌蓝 + logo 绿」——
     高回报深蓝、中段亮蓝、低回报绿；仅此组件生效，站内其他涨跌仍为红涨绿跌 */
  const T_HI = '#084e8c';
  const T_MID = '#7bbef4';
  const T_LO = '#5f9e2f';

  /* 风险级别：统一走 common.js 的 MPF_RISK（已改为蓝色由浅至深），与详情页/资料库一致 */
  const riskColor = (lv) => MPF_RISK.color(lv);
  const RISK_LABEL = MPF_RISK.labels;

  /* 图表列名缩写（面板较窄，避免折行） */
  function shortType(n) {
    return String(n)
      /* 2026-11-04（第三十五轮）：图例只有 ~7 字宽，「貨幣市場（非保守）」会被截成
         「货币市场（非保…」，两个货币类分不清 → 统一缩为 貨幣（保守）/ 貨幣（非保守） */
      .replace('貨幣市場基金 — 強積金保守基金', '貨幣（保守）')
      .replace('貨幣市場基金 — 不包括強積金保守基金', '貨幣（非保守）')
      .replace('貨幣市場基金 — ', '貨幣（');
  }
  function axisType(n) {
    return String(n)
      .replace('貨幣市場基金 — 強積金保守基金', '貨幣保守')
      .replace('貨幣市場基金 — 不包括強積金保守基金', '貨幣非保守')
      .replace('混合資產基金', '混合資產')
      .replace('股票基金', '股票')
      .replace('保證基金', '保證')
      .replace('債券基金', '債券');
  }

  /* ---------------- SVG 基础工具 ---------------- */
  const TAU = Math.PI * 2;
  const polar = (cx, cy, r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const fx = (n) => Math.round(n * 100) / 100;

  function arc(cx, cy, r, r0, a0, a1) {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p0 = polar(cx, cy, r, a0);
    const p1 = polar(cx, cy, r, a1);
    if (r0 <= 0) {
      return 'M' + cx + ' ' + cy + 'L' + fx(p0[0]) + ' ' + fx(p0[1])
        + 'A' + r + ' ' + r + ' 0 ' + large + ' 1 ' + fx(p1[0]) + ' ' + fx(p1[1]) + 'Z';
    }
    const p2 = polar(cx, cy, r0, a1);
    const p3 = polar(cx, cy, r0, a0);
    return 'M' + fx(p0[0]) + ' ' + fx(p0[1])
      + 'A' + r + ' ' + r + ' 0 ' + large + ' 1 ' + fx(p1[0]) + ' ' + fx(p1[1])
      + 'L' + fx(p2[0]) + ' ' + fx(p2[1])
      + 'A' + r0 + ' ' + r0 + ' 0 ' + large + ' 0 ' + fx(p3[0]) + ' ' + fx(p3[1]) + 'Z';
  }

  /** 环形图 / 扇形图（inner=0 时即扇形图） */
  function pieSVG(items, opt) {
    opt = opt || {};
    const S = opt.size || 132;
    const cx = S / 2;
    const cy = S / 2;
    const r = S / 2 - 1;
    const r0 = r * (opt.inner == null ? 0.6 : opt.inner);
    const total = items.reduce((a, b) => a + b.value, 0);
    if (!total) return '<div class="chart-empty">' + TT('暂无可统计数据') + '</div>';
    let a = -Math.PI / 2;
    let paths = '';
    items.forEach((it) => {
      if (it.value <= 0) return;
      const ang = (it.value / total) * TAU;
      const segs = ang >= TAU - 1e-6 ? [ang / 2, ang / 2] : [ang];
      segs.forEach((seg) => {
        paths += '<path d="' + arc(cx, cy, r, r0, a, a + seg) + '" fill="' + it.color + '">'
          + '<title>' + esc(it.name) + '：' + (it.lt ? '<' : '') + num(it.value)
          + '（' + (it.lt ? '<' : '') + ((it.value / total) * 100).toFixed(1) + '%）</title></path>';
        a += seg;
      });
    });
    const c = opt.center || {};
    return '<svg class="chart-svg pie" viewBox="0 0 ' + S + ' ' + S + '" width="' + S + '" height="' + S + '" role="img">'
      + paths
      + (c.top || c.bottom
        ? '<text class="pie-c1" x="' + cx + '" y="' + (cy - (c.bottom ? 0 : 4)) + '" text-anchor="middle">' + esc(c.top || '') + '</text>'
          + (c.bottom ? '<text class="pie-c2" x="' + cx + '" y="' + (cy + 16) + '" text-anchor="middle">' + esc(c.bottom) + '</text>' : '')
        : '')
      + '</svg>';
  }

  function legendHTML(items, total, vfmt) {
    return '<ul class="pie-legend">'
      + items.map((it) => '<li>'
        + '<i style="background:' + it.color + '"></i>'
        + '<span class="lg-n" title="' + esc(it.name) + '">' + esc(it.label || it.name) + '</span>'
        + '<span class="lg-v">' + String(vfmt(it, total)).replace(/ {2,}/g, ' ') + '</span>'
        + '</li>').join('')
      + '</ul>';
  }

  /** 计算「好看」的纵轴刻度 */
  function niceScale(minV, maxV, target) {
    const tg = target || 5;
    let lo = Math.min(0, minV == null ? 0 : minV);
    let hi = Math.max(0, maxV == null ? 0 : maxV);
    if (hi - lo < 1e-6) hi = lo + 1;
    const raw = (hi - lo) / tg;
    const cands = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200];
    const step = cands.find((c) => c >= raw) || 200;
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 1000; v += step) ticks.push(Math.round(v * 1000) / 1000);
    return { lo: lo, hi: hi, ticks: ticks, step: step };
  }

  /* ---------------- 1. 市场涨跌温度计 ---------------- */
  function thermometer(m) {
    /* 2026-10-22（用户要求）：温度计改用「自算净值口径」的日度数据（最新净值日），
       积金局季频口径（含费含息）作为对照单列一行，两套口径分开标注、不混用。 */
    const sf = (m.self && m.self.base) ? m.self : null;
    /* 2026-10-31（用户要求）：平均回报改规模加权 */
    const v = sf ? (sf.wavg != null ? sf.wavg : sf.avg) : m.avgAnn1;
    if (v == null) return '<div class="chart-empty">' + TT('暂无回报数据') + '</div>';
    const lo = Math.min(-10, Math.floor((v - 12) / 5) * 5);
    const hi = Math.max(10, Math.ceil((v + 12) / 5) * 5);
    const W = 178, H = 344;   /* 2026-10-31 四版（用户要求）：温度计整体加大 */
    const tubeX = 54, tubeW = 43, tubeTop = 16, tubeH = 262;
    const tubeBot = tubeTop + tubeH;
    const bulbCx = tubeX + tubeW / 2, bulbCy = tubeBot + 30, bulbR = 30;
    const pos = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
    const markY = tubeTop + tubeH * (1 - pos);
    const col = v > 0 ? T_HI : v < 0 ? T_LO : C_FLAT;

    const tick = (val) => {
      const p = (val - lo) / (hi - lo);
      const y = tubeTop + tubeH * (1 - p);
      return '<line class="tick-line" x1="' + (tubeX + tubeW + 6) + '" y1="' + fx(y) + '" x2="' + (tubeX + tubeW + 16) + '" y2="' + fx(y) + '"/>'
        + '<text class="tick-txt" x="' + (tubeX - 6) + '" y="' + fx(y + 3.5) + '" text-anchor="end">' + (val > 0 ? '+' : '') + val + '%</text>'
        + '<line class="tick-grid" x1="' + tubeX + '" y1="' + fx(y) + '" x2="' + (tubeX + tubeW) + '" y2="' + fx(y) + '"/>';
    };

    const svg = '<svg class="thermo-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(TT('市场涨跌温度计')) + '">'
      + '<defs>'
      + '<linearGradient id="tgrad" gradientUnits="userSpaceOnUse" x1="0" y1="' + tubeTop + '" x2="0" y2="' + tubeBot + '">'
      + '<stop offset="0" stop-color="' + T_HI + '"/><stop offset="0.52" stop-color="' + T_MID + '"/><stop offset="1" stop-color="' + T_LO + '"/>'
      + '</linearGradient>'
      + '<clipPath id="tclip"><rect x="' + tubeX + '" y="' + tubeTop + '" width="' + tubeW + '" height="' + tubeH + '" rx="' + tubeW / 2 + '"/></clipPath>'
      + '</defs>'
      + '<rect class="thermo-track" x="' + tubeX + '" y="' + tubeTop + '" width="' + tubeW + '" height="' + tubeH + '" rx="' + tubeW / 2 + '"/>'
      + '<g clip-path="url(#tclip)"><rect x="' + tubeX + '" y="' + fx(markY) + '" width="' + tubeW + '" height="' + fx(tubeBot - markY) + '" fill="url(#tgrad)"/></g>'
      + '<circle class="thermo-bulb" cx="' + bulbCx + '" cy="' + bulbCy + '" r="' + bulbR + '" fill="' + T_LO + '"/>'
      + tick(hi) + tick(0) + tick(lo)
      + '<line class="mark-line" x1="' + (tubeX - 2) + '" y1="' + fx(markY) + '" x2="' + (tubeX + tubeW + 34) + '" y2="' + fx(markY) + '" stroke="' + col + '"/>'
      + '<circle class="mark-dot" cx="' + bulbCx + '" cy="' + fx(markY) + '" r="7" fill="' + col + '"/>'
      + '<g transform="translate(' + (tubeX + tubeW + 12) + ',' + fx(Math.max(tubeTop, Math.min(tubeBot - 12, markY - 11))) + ')">'
      + '<rect class="mark-pill" width="62" height="22" rx="11" fill="' + col + '"/>'
      + '<text class="mark-val" x="31" y="15.5" text-anchor="middle">' + pctv(v) + '</text>'
      + '</g>'
      + '</svg>';

    const base = sf ? sf.base : (m.upBase || 0);
    const up = sf ? sf.up : (m.upCount || 0);
    const flat = sf ? sf.flat : (m.flatCount || 0);
    const down = sf ? sf.down : (m.downCount || 0);
    const med = sf ? sf.median : m.medianAnn1;
    const asOfTxt = sf ? sf.asOf : (m.dataAsOf || '');
    const pc = (n) => (base ? ((n / base) * 100).toFixed(1) : '0.0');
    const w = (n) => (base ? Math.max(n ? 3 : 0, (n / base) * 100) : 0);

    const stats = '<div class="thermo-stats">'
      + '<div class="ts-row">'
      + '<div class="ts-box"><span class="ts-k">' + TT('近 1 年平均回报') + '</span>'
      + '<b class="ts-v ' + sgn(v) + '">' + pctv(v) + '</b><span class="ts-s">' + TT('全市场平均') + '</span></div>'
      + '<div class="ts-box"><span class="ts-k">' + TT('近 1 年中位数回报') + '</span>'
      + '<b class="ts-v ' + sgn(med) + '">' + pctv(med) + '</b><span class="ts-s">' + TT('一半基金高于此值') + '</span></div>'
      + '<div class="ts-box"><span class="ts-k">' + TT('正回报基金占比') + '</span>'
      + '<b class="ts-v">' + pc(up) + '%</b><span class="ts-s">' + num(up) + ' / ' + num(base) + '</span></div>'
      + '</div>'
      + '<div class="ts-bar">'
      + '<i class="tb-up" style="width:' + w(up) + '%"></i>'
      + '<i class="tb-flat" style="width:' + w(flat) + '%"></i>'
      + '<i class="tb-down" style="width:' + w(down) + '%"></i>'
      + '</div>'
      + '<ul class="ts-list">'
      + '<li><i class="mk-dot up"></i>' + TT('上涨') + ' <b class="up">' + num(up) + ' ' + TT('条') + '</b><span>（' + pc(up) + '%）</span></li>'
      + '<li><i class="mk-dot flat"></i>' + TT('平盘') + ' <b>' + num(flat) + ' ' + TT('条') + '</b><span>（' + pc(flat) + '%）</span></li>'
      + '<li><i class="mk-dot down"></i>' + TT('下跌') + ' <b class="down">' + num(down) + ' ' + TT('条') + '</b><span>（' + pc(down) + '%）</span></li>'
      + '</ul>'
      + '</div>';

    return '<div class="thermo-wrap">' + svg + stats + '</div>';
  }

  /* ---------------- 2. 各类基金平均回报对比（分组柱状图） ---------------- */
  function groupedBars(types) {
    /* 三期分别用红 / 蓝 / 青三色，红色突出最新一年 */
    const series = [
      { key: 'avgAnn1', name: TT('近 1 年'), color: '#d93025' },
      { key: 'avgAnn5', name: TT('近 5 年'), color: '#0866bb' },
      { key: 'avgAnn10', name: TT('近 10 年'), color: '#2f9e8f' },
    ];
    const cats = types.filter((x) => x.avgAnn1 != null || x.avgAnn5 != null || x.avgAnn10 != null);
    if (!cats.length) return '<div class="chart-empty">' + TT('暂无回报数据') + '</div>';

    const W = 372, H = 214, padL = 30, padR = 10, padT = 30, padB = 40;
    const pw = W - padL - padR, ph = H - padT - padB;
    let minV = 0, maxV = 0;
    cats.forEach((c) => series.forEach((s) => { if (c[s.key] != null) { minV = Math.min(minV, c[s.key]); maxV = Math.max(maxV, c[s.key]); } }));
    const sc = niceScale(minV, maxV, 5);
    const y = (v) => padT + ph * (1 - (v - sc.lo) / (sc.hi - sc.lo));
    const y0 = y(0);
    const gw = pw / cats.length;
    const bw = Math.max(5, Math.min(15, (gw - 10) / series.length));

    let grid = '';
    sc.ticks.forEach((tk) => {
      grid += '<line class="chart-grid" x1="' + padL + '" y1="' + fx(y(tk)) + '" x2="' + (W - padR) + '" y2="' + fx(y(tk)) + '"/>'
        + '<text class="chart-axis" x="' + (padL - 5) + '" y="' + fx(y(tk) + 3.5) + '" text-anchor="end">' + (tk > 0 ? '+' : '') + tk + '</text>';
    });

    let bars = '';
    cats.forEach((c, i) => {
      const gx = padL + gw * i + gw / 2;
      const total = bw * series.length + 3 * (series.length - 1);
      const x0 = gx - total / 2;
      series.forEach((s, j) => {
        const v = c[s.key];
        if (v == null) return;
        const bx = x0 + j * (bw + 3);
        const top = Math.min(y(v), y0);
        const h = Math.max(1.5, Math.abs(y(v) - y0));
        bars += '<rect class="mk-bar" x="' + fx(bx) + '" y="' + fx(top) + '" width="' + fx(bw) + '" height="' + fx(h) + '" rx="2" fill="' + s.color + '">'
          + '<title>' + esc(c.name) + ' · ' + esc(s.name) + '：' + pctv(v) + '</title></rect>';
        if (j === 0) {
          bars += '<text class="bar-val" x="' + fx(bx + bw / 2) + '" y="' + fx(y(v) - 4) + '" text-anchor="middle">' + Number(v).toFixed(1) + '</text>';
        }
      });
      bars += '<text class="chart-xlab" x="' + fx(gx) + '" y="' + (padT + ph + 15) + '" text-anchor="middle">' + esc(typeLabel(axisType(c.name))) + '</text>';
      bars += '<text class="chart-xsub" x="' + fx(gx) + '" y="' + (padT + ph + 26) + '" text-anchor="middle">' + c.count + '</text>';
    });

    const legend = '<ul class="chart-legend">' + series.map((s) =>
      '<li><i style="background:' + s.color + '"></i>' + s.name + '</li>').join('') + '</ul>';

    return '<div class="chart-head">' + legend + '</div>'
      + '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(TT('各类基金平均回报对比')) + '">'
      + grid
      + '<line class="chart-zero" x1="' + padL + '" y1="' + fx(y0) + '" x2="' + (W - padR) + '" y2="' + fx(y0) + '"/>'
      + bars + '</svg>'
      + '<p class="chart-foot">' + TT('单位：% p.a.（年率化）。由积金局各类别内基金算术平均得出；「貨幣保守」＝強積金保守基金，「貨幣非保守」＝不包括強積金保守基金；不足 10 年历史的类别不计算近 10 年值。') + '</p>';
  }

  /* ---------------- 3. 市场整体回报走势（可切换年份探索） ---------------- */
  let lastM = null;
  let yearSel = 'all';

  function yearLine(rows) {
    const rows2 = (rows || []).filter((r) => (r.wavg != null ? r.wavg : r.avg) != null);
    if (rows2.length < 2) return '<div class="chart-empty">' + TT('暂无历年回报数据') + '</div>';
    const W = 372, H = 264, padL = 32, padR = 14, padT = 22, padB = 34;   /* 2026-10-31 三版（用户要求）：图加高 10% */
    const pw = W - padL - padR, ph = H - padT - padB;
    /* 2026-10-31 三版（用户反馈：红点不在线上、阴影不贴合）：折线/圆点/阴影全部改用
       同一个取值函数（wavg 优先、avg 兜底）。此前折线固定用 avg、点与阴影用 wavg，
       两个口径并存时点浮在线外——本 bug 根因。 */
    const VAL = (r) => (r.wavg != null ? r.wavg : r.avg);
    let minV = 0, maxV = 0;
    rows2.forEach((r) => { const A = VAL(r); minV = Math.min(minV, A); maxV = Math.max(maxV, A); });
    const sc = niceScale(minV, maxV, 4);
    const X = (i) => padL + (pw / (rows2.length - 1)) * i;
    const Y = (v) => padT + ph * (1 - (v - sc.lo) / (sc.hi - sc.lo));
    const y0 = Y(0);

    let grid = '';
    sc.ticks.forEach((tk) => {
      grid += '<line class="chart-grid" x1="' + padL + '" y1="' + fx(Y(tk)) + '" x2="' + (W - padR) + '" y2="' + fx(Y(tk)) + '"/>'
        + '<text class="chart-axis" x="' + (padL - 5) + '" y="' + fx(Y(tk) + 3.5) + '" text-anchor="end">' + (tk > 0 ? '+' : '') + tk + '</text>';
    });

    /* 折线：rows2 已经过滤掉空值，直接全部连线（与圆点/阴影同源） */
    const linePts = rows2.map((r, i) => [X(i), Y(VAL(r))]);
    const lineD = linePts.map((p, i) => (i ? 'L' : 'M') + fx(p[0]) + ' ' + fx(p[1])).join('');
    const lineSvg = '<path class="line-path" d="' + lineD + '" fill="none" stroke="#1a6fb5" stroke-width="2"'
      + ' stroke-linejoin="round" stroke-linecap="round"/>';

    const areaPts = linePts;
    const area = 'M' + fx(areaPts[0][0]) + ' ' + fx(y0) + areaPts.map((p) => 'L' + fx(p[0]) + ' ' + fx(p[1])).join('')
      + 'L' + fx(areaPts[areaPts.length - 1][0]) + ' ' + fx(y0) + 'Z';

    let dots = '';
    rows2.forEach((r, i) => {
      const cx = X(i);
      const lx = Math.max(padL + 16, Math.min(W - padR - 16, cx));
      dots += '<text class="chart-xlab" x="' + fx(cx) + '" y="' + (padT + ph + 16) + '" text-anchor="middle">' + esc(r.year) + '</text>';
      /* 2026-10-31 三版（用户要求）：中位数线/点删除（对普通用户意义不大） */
      const A = VAL(r);
      if (A != null) {
        const c = A > 0 ? C_UP : A < 0 ? C_DOWN : C_FLAT;
        const vy = Y(A) - (A >= 0 ? 9 : -16);
        dots += '<circle cx="' + fx(cx) + '" cy="' + fx(Y(A)) + '" r="4.2" fill="' + c + '" stroke="#fff" stroke-width="1.6">'
          + '<title>' + r.year + ' ' + TT('整体平均') + '：' + pctv(A) + '（' + r.up + ' / ' + r.down + '，' + r.n + '）</title></circle>'
          + '<text class="line-val ' + sgn(A) + '" x="' + fx(lx) + '" y="' + fx(vy) + '" text-anchor="middle">' + pctv(A) + '</text>';
      }
    });

    return '<div class="chart-head"><ul class="chart-legend">'
      + '<li><i style="background:' + C_UP + '"></i>' + TT('整体平均') + '</li></ul></div>'
      + '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(TT('市场整体回报走势')) + '">'
      + grid
      + '<path d="' + area + '" fill="#e8f0f9" opacity="0.85"/>'
      + lineSvg
      + '<line class="chart-zero" x1="' + padL + '" y1="' + fx(y0) + '" x2="' + (W - padR) + '" y2="' + fx(y0) + '"/>'
      + dots + '</svg>';
  }

  function yearPanel(m) {
    const rows = m.byYear || [];
    const keys = ['all'].concat(rows.map((r) => r.year));
    const tabs = '<div class="yr-tabs">' + keys.map((yy) =>
      '<button type="button" class="yr-tab' + (String(yearSel) === String(yy) ? ' on' : '') +
      '" data-y="' + yy + '">' + (yy === 'all' ? TT('全部年份') : yy) + '</button>').join('') + '</div>';
    if (String(yearSel) === 'all') return tabs + yearLine(rows);

    const r = rows.filter((x) => String(x.year) === String(yearSel))[0];
    if (!r || r.avg == null) return tabs + '<div class="chart-empty">' + TT('暂无历年回报数据') + '</div>';
    const i = rows.indexOf(r);
    const p = i > 0 ? rows[i - 1] : null;
    const base = r.n || 0;
    const pc = (n) => (base ? ((n / base) * 100).toFixed(1) : '0.0');
    const w = (n) => (base ? Math.max(n ? 3 : 0, (n / base) * 100) : 0);
    const d = p && p.avg != null ? (r.avg - p.avg) : null;
    return tabs + '<div class="yr-detail">' +
      '<div class="ts-row">' +
      '<div class="ts-box"><span class="ts-k">' + r.year + ' ' + TT('年率化回报') + '</span>' +
      '<b class="ts-v ' + sgn(r.wavg != null ? r.wavg : r.avg) + '">' + pctv(r.wavg != null ? r.wavg : r.avg) + '</b>' +
      /* 2026-11-04（第三十四轮，用户要求）：「提升 9.30 个百分点」改「提升 9.30%」，少占一行 */
      '<span class="ts-s">' + (d == null ? TT('无上一年数据可比') :
        TT('较') + ' ' + p.year + ' ' + TT('年') + (d >= 0 ? TT('提升') : TT('回落')) + ' ' + Math.abs(d).toFixed(2) + '%') + '</span></div>' +
      '<div class="ts-box"><span class="ts-k">' + r.year + ' ' + TT('中位数') + '</span>' +
      '<b class="ts-v ' + sgn(r.median) + '">' + pctv(r.median) + '</b>' +
      '<span class="ts-s">' + TT('一半基金高于此值') + '</span></div>' +
      '<div class="ts-box"><span class="ts-k">' + TT('当年正回报占比') + '</span>' +
      '<b class="ts-v">' + pc(r.up) + '%</b><span class="ts-s">' + num(r.up) + ' / ' + num(base) + '</span></div>' +
      '</div>' +
      '<div class="ts-bar">' +
      '<i class="tb-up" style="width:' + w(r.up) + '%"></i><i class="tb-down" style="width:' + w(r.down) + '%"></i></div>' +
      '<ul class="ts-list">' +
      '<li><i class="mk-dot up"></i>' + TT('上涨') + ' <b class="up">' + num(r.up) + '</b><span>（' + pc(r.up) + '%）</span></li>' +
      '<li><i class="mk-dot down"></i>' + TT('下跌') + ' <b class="down">' + num(r.down) + '</b><span>（' + pc(r.down) + '%）</span></li>' +
      '</ul>' +
      /* 2026-11-03（第三十三轮，用户反馈）：原来只到这里，卡片下半截全空 ——
         补「各类平均 / 回报分布 / 当年最好与最差」三块，把版面填满。 */
      yearDetailHTML(m, r) +
      '<p class="ts-note">' + esc(r.year) + ' · ' + TT('参与统计') + ' ' + num(base) + ' ' + TT('条基金') +
      ' · ' + TT('历年回报为积金局口径（含费含息）') + '</p>' +
      '</div>';
  }

  /* 年份视图的补充块：各类平均回报（零线双向条）/ 回报分布（竖柱）/ 最好与最差 */
  function yearDetailHTML(m, r) {
    const d = (m.yearDetail || {})[String(r.year)];
    if (!d) return '';

    const typeAvg = d.typeAvg || [];
    const maxAbs = Math.max.apply(null, typeAvg.map((x) => Math.abs(x.avg)).concat([1]));
    const tBars = typeAvg.map((x) => {
      const half = Math.abs(x.avg) / maxAbs * 50;
      const left = x.avg >= 0 ? 50 : 50 - half;
      const col = x.avg >= 0 ? 'var(--up)' : 'var(--down)';
      return '<li><span class="nm" title="' + esc(x.type) + '">' + esc(axisType(x.type)) + '</span>' +
        '<span class="trk"><i class="z"></i><i class="fl" style="left:' + left.toFixed(1) + '%;width:' + half.toFixed(1) +
        '%;background:' + col + '"></i></span>' +
        '<em class="' + (x.avg >= 0 ? 'up' : 'down') + '">' + pctv(x.avg) + '</em></li>';
    }).join('');

    const dist = d.dist || [];
    const dMax = Math.max.apply(null, dist.map((x) => x.n).concat([1]));
    const dBars = dist.map((x) => {
      const h = Math.max(3, Math.round(x.n / dMax * 100));
      const col = x.label.indexOf('-') === 0 || x.label.indexOf('≤') === 0 ? 'var(--down)' : 'var(--up)';
      return '<li><span class="bv">' + num(x.n) + '</span><i style="height:' + h + '%;background:' + col + '"></i>' +
        '<span class="bl">' + esc(x.label) + '</span></li>';
    }).join('');

    /* 2026-11-04（第三十四轮，用户要求）：「当年表现最好 / 最差」两块已删除 */

    return '<div class="yr-grid">' +
      '<div class="yr-blk"><h4>' + TT('各类基金平均回报') + '</h4><ul class="yr-bars">' + tBars + '</ul></div>' +
      '<div class="yr-blk"><h4>' + TT('当年回报分布') + '</h4><ul class="yr-dist">' + dBars + '</ul></div>' +
      '</div>';
  }

  function renderYearPanel() {
    const host = $('#mkYearLine');
    if (!host || !lastM) return;
    host.innerHTML = yearPanel(lastM);
    host.querySelectorAll('.yr-tab').forEach((b) =>
      b.addEventListener('click', () => { yearSel = b.dataset.y; renderYearPanel(); }));
  }

  /* ---------------- 4. 风险级别图例（1–7 级） ---------------- */
  function renderRiskLegend(byRisk) {
    const ul = document.querySelector('#riskLegend .rl-list');
    if (!ul) return;
    const cnt = {};
    (byRisk || []).forEach((r) => { cnt[r.risk] = r.count; });
    let h = '';
    for (let lv = 1; lv <= 7; lv++) {
      const n = cnt[lv];
      h += '<li><i style="background:' + riskColor(lv) + '"></i>'
        + '<b>' + lv + '</b><span>' + TT(RISK_LABEL[lv - 1]) + '</span>'
        + '<em>' + (n == null ? '—' : n) + '</em></li>';
    }
    ul.innerHTML = h;
  }

  /* ---------------- 积金局最新月度公布（按月更新） ---------------- */

  /* ---------------- 积金局最新月度公布（按月更新） ----------------
   * 官方口径为「過去 12 個月」年率化净回报。左栏为回报横条（零线双向：正条向右、
   * 负条向左，避免负值只靠颜色区分）；右栏为资产占比环形图（顶层 6 类，DIS 含于
   * 混合资产内不重复计入）。数字全部照抄积金局新闻稿表格。 */
  function renderOfficial(mo) {
    const box = $('#mkOfficial');
    if (!box) return;
    if (!mo || !mo.rows || !mo.rows.length) {
      box.innerHTML = '<div class="chart-empty">' + TT('暂无官方月度数据') + '</div>';
      return;
    }
    const srcA = $('#moSrc');
    if (srcA) {
      srcA.href = mo.source || '#';
      /* 2026-11-22（用户反馈「积金局早就到 10-31」）：这里原来只写月报日期，
         而站内「资料截止」用的是基金平台日期，两者容易看混。
         现在同时标出：官方月报（资产类别汇总）与基金平台（逐基金，月更）各自的日期。 */
      const plat = (window.DATA && window.DATA.dataAsOf) || '';
      srcA.textContent = (plat && String(plat) > String(mo.asOf || ''))
        ? TQ('官方月报：截至 {d}（{p} 公布）· 基金平台：{a} ↗', { d: mo.asOf, p: mo.publishedAt, a: plat })
        : TQ('数据截至 {d} · {p} 公布 ↗', { d: mo.asOf, p: mo.publishedAt });
    }

    // —— 左栏：回报横条（零线双向）——
    const vals = mo.rows.map((r) => r.m12).filter((v) => v != null);
    const mn = Math.min(0, Math.min.apply(null, vals));
    const mx = Math.max(0, Math.max.apply(null, vals));
    const span = (mx - mn) || 1;
    const zeroPct = ((0 - mn) / span) * 100;
    // 数值带符号格式化（正数加 +，与主数值风格一致；缺值显示 —）
    const sgnv = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + String(v));
    const list = '<div class="mo-list">' + mo.rows.map((r) => {
      const v = r.m12;
      const w = v == null ? 0 : (Math.abs(v) / span) * 100;
      const left = v >= 0 ? zeroPct : zeroPct - w;
      /* 2026-10-23（领导）：改回标准涨红跌绿，不再用自定义浅色 */
      const col = v >= 0 ? 'var(--up)' : 'var(--down)';
      /* 2026-10-31（用户要求）：悬浮精简——只保留类别内最高/最低 */
      const tip = typeLabel(r.name) + '：' +
        TQ('该类别内个别基金的最高回报为 {a}%、最低为回报为 {b}%', { a: sgnv(r.m12Hi), b: sgnv(r.m12Lo) });
      return '<div class="mo-row' + (r.sub ? ' sub' : '') + '" data-tip="' + esc(tip) + '">' +
        '<div class="mo-name">' + esc(typeLabel(r.name)) + '</div>' +
        '<div class="mo-track"><i class="mo-zero" style="left:' + zeroPct.toFixed(1) + '%"></i>' +
          '<i class="mo-bar" style="left:' + left.toFixed(1) + '%;width:' + w.toFixed(1) + '%;background:' + col + '"></i></div>' +
        '<div class="mo-val ' + (v > 0 ? 'up' : v < 0 ? 'down' : '') + '">' + (v >= 0 ? '+' : '') + Number(v).toFixed(1) + '%' +
          '</div>' +
        '</div>';
    }).join('') + '</div>';

    // —— 右栏：资产占比环形图（顶层 6 类；DIS 两项与「其他」为混合资产内细分，不重复计入）——
    const PIE_KEYS = ['equity', 'mixed', 'cons', 'guar', 'bond', 'mmf'];
    const PIE_COLORS = PALETTE;   // 与全站图表同色板（去掉此前的自定义配色）
    const pieItems = PIE_KEYS.map((k, i) => {
      const r = mo.rows.find((x) => x.key === k);
      return r ? { name: typeLabel(r.name), value: r.share, lt: r.shareLt, color: PIE_COLORS[i % PIE_COLORS.length] } : null;
    }).filter(Boolean);
    const pie = pieItems.length >= 2
      ? '<div class="mo-pietitle">' + TT('全市场资产占比') + '</div>' +
        pieSVG(pieItems, { inner: 0.6, size: 188, title: TT('全市场资产占比'), center: { top: TT('全市场'), bottom: TT('基金资产') } }) +
        legendHTML(pieItems, 100, (it) => (it.lt ? '<' : '') + Number(it.value).toFixed(1) + '%')
      : '';

    box.innerHTML = '<div class="mo-flex">' +
      '<div class="mo-left">' + list + '</div>' +
      (pie ? '<div class="mo-right">' + pie + '</div>' : '') +
      '</div>';
  }

  /* ---------------- 载入与渲染 ---------------- */
  function fetchMarket() {
    if (typeof window.fetchJSON === 'function') return window.fetchJSON('/api/market', 'market');
    return fetch('/api/market').then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))));
  }

  function load() {
    fetchMarket()
      .then(render)
      .catch((e) => {
        console.error('[home] market load failed:', e);
        $$('.mk-slot').forEach((el) => {
          el.innerHTML = '<div class="mk-empty">' + esc(e && e.message ? e.message : e) + '</div>';
        });
      });
  }

  function render(m) {
    lastM = m;
    // 显著显示数据更新时间：让客户一眼判断数据新旧（m.updatedAt 为本站同步时间）
    /* 2026-10-31：走势标题悬浮补数据截止日 */
    const yrTip = document.getElementById('yrTip');
    if (yrTip && m.dataAsOf) yrTip.dataset.tip = TQ('数据取自积金局「曆年回報」列，截止至 {d}', { d: m.dataAsOf });
    $$('.mk-asof').forEach((el) => {
      /* 2026-10-31 二版（用户要求）：恢复「数据更新」卡（左）+ 积金局资料截至（右） */
      el.innerHTML = m.dataAsOf
        ? '<span class="upd-live"><i></i>' + TQ('数据更新 <b>{t}</b>', { t: fmtDT(m.updatedAt || Date.now()) }) + '</span>' +
          '<span class="upd-of">' + TQ('积金局资料截至 <b>{d}</b>', { d: m.dataAsOf }) + '</span>'
        : '';
    });

    /* 2026-10-22：KPI 的「近 1 年平均回报」改用自算净值口径（最新净值日），与温度计一致；
       积金局口径在温度计下方单列对照，避免同屏两个口径混用。 */
    const sf0 = (m.self && m.self.base) ? m.self : null;
    const kpi = [
      [TT('成分基金'), num(m.unitRows) + ' <small>' + TT('条') + '</small>', ''],
      [TT('受托人／发行人'), num(m.trusteeCount) + ' <small>' + TT('家') + '</small>', ''],
      [TT('市场总规模'), fmtSize(m.totalSize) + '<small>' + TT('港元') + '</small>', ''],
      sf0
        ? [TT('近 1 年平均回报'), pctv(sf0.wavg != null ? sf0.wavg : sf0.avg), '']
        : [TT('近 1 年平均回报'), pctv(m.avgAnn1), ''],
    ];
    /* 2026-10-31（用户要求）：KPI 卡不再带小字说明 */
    $('#mkKpi').innerHTML = kpi
      .map((k) => '<div class="mk-card"><div class="mk-k">' + k[0] + '</div>' +
        '<div class="mk-v">' + k[1] + '</div></div>')
      .join('');

    $('#mkThermo').innerHTML = thermometer(m);

    const types = m.byType || [];
    const typeItems = types.map((x, i) => ({ name: typeLabel(x.name), label: typeLabel(shortType(x.name)), value: x.count, color: PALETTE[i % PALETTE.length], size: x.size }));
    $('#mkTypeRing').innerHTML = pieSVG(typeItems, {
      inner: 0.62, size: 132, title: TT('基金种类分布'),
      center: { top: String(m.unitRows), bottom: TT('条基金') },
    }) + legendHTML(typeItems, m.unitRows, (it) => num(it.value) + ' ' + TT('条') + ' · ' + fmtSize(it.size));

    const trs = m.byTrustee || [];
    /* 2026-11-04：受托人名同样走 trusteeDisplay，英文模式下饼图与图例不再残留中文 */
    const top5 = trs.slice(0, 5).map((x, i) => ({ name: (window.trusteeDisplay ? window.trusteeDisplay(x.name) : x.name), value: x.size, color: PALETTE_TR[i] }));
    const restSize = trs.slice(5).reduce((a, x) => a + (x.size || 0), 0);
    if (restSize > 0) top5.push({ name: TQ('其他 {n} 家受托人', { n: trs.length - 5 }), label: TQ('其他 {n} 家', { n: trs.length - 5 }), value: restSize, color: PALETTE_TR[5] });
    const trTotal = trs.reduce((a, x) => a + (x.size || 0), 0);
    $('#mkTrusteePie').innerHTML = pieSVG(top5, { inner: 0, size: 132, title: TT('受托人市场份额') })
      + legendHTML(top5, trTotal, (it) => fmtSize(it.value) + ' · ' + ((it.value / trTotal) * 100).toFixed(1) + '%');

    const risks = (m.byRisk || []).filter((x) => x.risk > 0);
    const naRisk = (m.byRisk || []).filter((x) => x.risk === 0);
    const rMax = Math.max.apply(null, risks.map((x) => x.count).concat([1]));
    $('#mkRisk').innerHTML = risks
      .map((x) => '<div class="col"><div class="cb"><i style="height:' + ((x.count / rMax) * 100).toFixed(1) +
        '%;background:' + riskColor(x.risk) + '"></i></div>' +
        '<span class="cv">' + x.count + '</span><span class="cx">' + x.risk + ' ' + TT('级') + '</span></div>')
      .join('');
    renderRiskLegend(m.byRisk);

    /* 2026-10-20：各类基金平均回报对比图表已下线，该位置改为「MPF 最新资讯」 */
    const barsBox = $('#mkTypeBars');
    if (barsBox) barsBox.innerHTML = groupedBars(types);
    renderYearPanel();

    // —— 积金局最新月度公布 ——
    renderOfficial(m.mpfaMonthly);

    const top1 = types[0];
    // 按基金数目计的类别第一（与按规模计可能不同，两句都写出来避免误读）
    const topCount = types.slice().sort((a, b) => (b.count || 0) - (a.count || 0))[0];
    const dy = m.byYear && m.byYear.length ? m.byYear[m.byYear.length - 1] : null;

    /* 2026-11-03（第三十三轮，领导要求）：积金局口径的「推出至今累积回报 / 规模领先」下线，
       四张榜单全部改为「基金最新数据」口径（发行人官网净值自算、每日更新）。
       2026-11-04：自算榜已就位时不再用积金局数据覆盖一次（切换语言会闪回旧口径）。 */
    if (!__selfTop) {
      renderTop('#mkTop1', m.topReturn, (x) => pctv(x.ann1), (x) => x.ann1);
      renderTop('#mkTop4', m.topReturn5, (x) => pctv(x.ann5), (x) => x.ann5);
    }
    try { renderSelfTop(window.__MPF_FUNDS || (typeof DATA !== 'undefined' ? DATA.funds : null)); } catch (e) {}
  }


  /* 2026-10-19：前两张榜单改用「官网净值自算」口径（比积金局月报新 2–6 周）
     2026-11-03（第三十三轮）：四张全部走自算口径，其中「最抗跌」按最大回撤由小到大。
     2026-11-04（第三十六轮，用户报障）：切换语言时「基金规模」「年化波动率」两张榜仍是英文名 / 上一语言。
     根因：__selfDone 一次性标记让 renderSelfTop 直接 return，四张榜都不再重绘；
     同时 render(m) 又把前两张榜改回积金局数据（口径与数字都变了）。改为缓存数据 + 每次重绘。 */
  let __selfDone = false;
  let __selfTop = null;   /* { t1, t5, tsz, tvol } —— 拿到一次后长期复用，切换语言只重画不重拉 */
  function paintSelfTop() {
    if (!__selfTop) return false;
    const { t1, t5, tsz, tvol } = __selfTop;
    if (t1 && t1.length) renderTop('#mkTop1', t1, (x) => pctv(x.sY1), (x) => x.sY1);
    if (t5 && t5.length) renderTop('#mkTop4', t5, (x) => pctv(x.sY5a), (x) => x.sY5a);
    /* 规模：不做红绿着色（规模大小无好坏）；波动率同理 */
    renderTop('#mkTopSize', tsz, (x) => fmtSize(x.size), null);
    /* 波动率不加正负号（不是涨跌） */
    renderTop('#mkTopVol', tvol, (x) => (x.vol1 == null ? '—' : Number(x.vol1).toFixed(2) + '%'), null);
    return true;
  }
  function renderSelfTop(funds) {
    if (__selfTop) { paintSelfTop(); return; }
    if (__selfDone) return;
    __selfDone = true;
    /* 2026-10-20：改用轻量接口 /api/top（各取前 5），不再下载 508KB 全量基金表 */
    const get = (k) => fetch('/api/top?k=' + k + '&n=5')
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((j) => (j.items || []).map((x) => ({ ...x, sY1: x.y1, sY5a: x.y5a })))
      .catch(() => []);
    /* 2026-11-04（第三十四轮，用户要求）：第 3、4 张改为「基金规模」「年化波动率」 */
    Promise.all([get('y1'), get('y5a'), get('size'), get('vol1')]).then(([t1, t5, tsz, tvol]) => {
      /* 2026-11-02（第二十七轮）：接口超时/为空时不要清掉已经渲染好的积金局榜单
         （线上首屏偶发「近 1 年回报领先 = 暂无数据」就是这个：自算接口慢一步就把列表清空） */
      __selfTop = { t1, t5, tsz, tvol };
      paintSelfTop();
    }).catch(() => {});
  }

  function renderTop(sel, list, fmt, colorVal) {
    const el = $(sel);
    if (!el) return;
    if (!list || !list.length) { el.innerHTML = '<li class="mk-empty">' + TT('暂无数据') + '</li>'; return; }
    el.innerHTML = list
      .map((x, i) => '<li data-fid="' + escA(x.id == null ? '' : x.id) + '" role="link" tabindex="0"' +
        ' title="' + escA(TT('点击查看该基金详情')) + '">' +
        /* 2026-11-02（第二十五轮，用户要求）：改回圆形序号 1-5，蓝色由深到浅递减 */
        '<span class="top-tag t' + (i + 1) + '">' + (i + 1) + '</span>' +
        '<span class="n" title="' + esc(fundFullName(x)) + (x.scheme ? ' · ' + esc(x.scheme) : '') + '">' + esc(fundFullName(x)) + '</span>' +
        '<span class="v ' + (colorVal == null ? '' : (colorVal(x) >= 0 ? 'up' : 'down')) + '">' + fmt(x) + '</span>' +
        '</li>')
      .join('');
    /* 2026-11-03（第二十九轮）：榜单条目直接在本页弹出基金详情（不跳到资料库）。
       首页没有基金表，先按需拉 /api/funds + 自算指标，再调 openDetail。
       用赋值式 onxxx 覆盖，反复渲染不会累积监听。 */
    let busy = false;
    const go = (li) => {
      const id = li && li.getAttribute('data-fid');
      if (!id || busy) return;
      if (!window.openDetail || !window.ensureFunds) { location.href = 'index.html?f=' + encodeURIComponent(id) + '#db'; return; }
      busy = true;
      const fin = () => { busy = false; };
      (window.ensurePerf ? window.ensurePerf().catch(() => null) : Promise.resolve(null))
        .then((j) => { if (j) window.__PERF_JSON = j; return window.ensureFunds(); })
        .then(() => { window.openDetail(id); fin(); })
        .catch(fin);
    };
    el.onclick = (e) => {
      const li = e.target && e.target.closest ? e.target.closest('li[data-fid]') : null;
      if (li) go(li);
    };
    el.onkeydown = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const li = e.target && e.target.closest ? e.target.closest('li[data-fid]') : null;
      if (li) { e.preventDefault(); go(li); }
    };
  }

  /* 2026-10-23（核验报告 #3）：首页支持 ?f=<id> 深链——直接转到资料库并打开该基金详情 */
  try {
    const m = /[?&]f=([0-9]+)/.exec(location.search);
    if (m) {
      location.replace('index.html?f=' + m[1] + '#db');
      return;
    }
  } catch (e) {}

  /* 语言切换后重绘（数据已在内存，无需重新请求） */
  document.addEventListener('mpf:lang', () => {
    if (!lastM) return;
    /* 让出主线程一帧再重绘 5 张 SVG 图表：文字先变、图表随后，点击手感不掉帧 */
    setTimeout(() => render(lastM), 16);
  });
  /* 2026-11-01（6.0）：英文名表异步到达后重绘榜单（否则首页仍是中文名） */
  document.addEventListener('mpf:names', () => {
    if (!lastM) return;
    setTimeout(() => render(lastM), 16);
  });

  /* 页头状态行 + 「更新数据」按钮（与资料库/排名页一致的体验）：
     按钮 = 清缓存 + 重拉首页数据 + 刷新状态行，并给出明确反馈（不触发服务端抓取）。 */
  function initHeaderStatus() {
    if (typeof window.fetchHeaderStatus === 'function') window.fetchHeaderStatus();
    const btn = document.querySelector('.btn-refresh');
    if (btn && !btn.__bound) {
      btn.__bound = 1;
      btn.addEventListener('click', async () => {
        const rt = btn.querySelector('.rt');
        btn.classList.add('spin');
        if (rt) rt.textContent = TT('更新中…');
        try {
          cacheClear();
          load();
          if (typeof window.fetchHeaderStatus === 'function') await window.fetchHeaderStatus();
          mpfToast(TT('已刷新为最新数据'));
        } finally {
          btn.classList.remove('spin');
          if (rt) rt.textContent = TT('更新数据');
        }
      });
    }
  }
  /* ---------------- MPF 最新资讯（积金局新闻稿，标题直达官网） ---------------- */
  function loadNews() {
    const box = document.getElementById('newsList');
    if (!box) return;
    const fetcher = (typeof window.fetchJSON === 'function')
      ? window.fetchJSON('/api/news', 'news')
      : fetch('/api/news').then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))));
    fetcher.then((j) => {
      /* 2026-10-20：展示 15 条（原 10 条），配合字号放大填满右栏空白 */
      /* 2026-10-31（用户要求）：资讯保留 10 条，与右侧走势栏底端对齐 */
      const items = ((j && j.items) || []).slice(0, 10);
      if (!items.length) { box.innerHTML = '<li class="news-item news-empty">' + TT('暂无资讯') + '</li>'; return; }
      box.innerHTML = items.map((x) =>
        '<li class="news-item">' +
          '<span class="news-date">' + esc(x.date) + '</span>' +
          '<a class="news-title" href="' + esc(x.url) + '" target="_blank" rel="noopener noreferrer">' +
            '<span class="nt-text">' + esc(x.title) + '</span>' +
            (window.isEnLang && window.isEnLang()
              ? '<span style="margin-left:6px;font-size:11px;color:#8a94a6;border:1px solid #d8dee9;border-radius:4px;padding:0 4px;white-space:nowrap">' + esc(TT('中文原文')) + '</span>'
              : '') +
            '<i class="news-out">↗</i></a>' +
        '</li>').join('');
    }).catch(() => {
      box.innerHTML = '<li class="news-item news-empty">' + TT('资讯加载失败，可前往积金局官网查看') + '</li>';
    });
  }

  /* 2026-11-24（用户要求）：切语言后重绘资讯列表，英文模式才会出现「中文原文」标注 */
  document.addEventListener('mpf:lang', function () {
    if (document.getElementById('newsList')) loadNews();
  });

  /* ---------------- 首屏市场情绪卡（2026-11-03 第三十三轮，用户选定 B02 圆环） ----------------
     数据源 /api/breadth：nav-perf 的 w1（近一周）算上涨占比；圆环弧长 = 占比。
     配色只用站内蓝（#0866bb），不引入红绿。 */
  (function initHeroSent() {
    const arc = document.getElementById('hsRingArc');
    const pctEl = document.getElementById('hsPct');
    const dEl = document.getElementById('hsDelta');
    if (!arc) return;
    let delta = null;
    /* 2026-11-04（第三十五轮，用户要求）：第二行改「较上周 ±N 个百分点」，给方向感；
       语言切换时用同一份 delta 重绘，避免残留上一语言的文案。
       2026-11-05（第三十八轮）：基准日固定为「上周最后一个交易日」（接口回传 prevAsOf），
       同一周内不再每天变化；悬浮可看两边的具体占比与基准日。 */
    let basis = null;
    function paintDelta() {
      if (!dEl) return;
      if (delta == null) { dEl.textContent = ''; dEl.removeAttribute('title'); return; }
      dEl.textContent = TQ('较上周 {d} 个百分点', { d: (delta > 0 ? '+' : '') + delta });
      if (basis && basis.prev != null) {
        /* 2026-11-13：写明入样只数与剔除原因 —— 451 条里有断档/停更的基金不参与，
           否则用户会问「为什么不是 451 只」。剔除只数由接口回传。 */
        var ex = basis.excluded || 0;
        dEl.title = TQ('上周（截至 {b}）近一周上涨占比 {p}%，本周 {c}%；本行 = 本周 − 上周（百分点）。本次统计 {n} 只基金，另有 {x} 只因净值断档或停更未参与。',
          { b: basis.date || '—', p: basis.prev, c: basis.now, n: basis.total || 0, x: ex });
      }
    }
    document.addEventListener('mpf:lang', paintDelta);
    fetch('/api/breadth').then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j || j.pct == null) return;
      const pct = Math.max(0, Math.min(100, j.pct));
      const C = 2 * Math.PI * 30;   /* r=30，与 SVG 的 r 一致 */
      arc.style.strokeDasharray = (C * pct / 100).toFixed(1) + ' ' + C.toFixed(1);
      if (pctEl) pctEl.textContent = pct + '%';
      if (j.delta != null) {
        delta = j.delta;
        basis = {
          prev: j.pctPrev, now: pct, date: j.prevAsOf || '',
          total: j.total || 0,
          excluded: j.excluded ? Object.keys(j.excluded).reduce(function (a, k) { return a + (j.excluded[k] || 0); }, 0) : 0,
        };
        paintDelta();
      }
      const card = document.getElementById('heroSent');
      if (card) card.setAttribute('aria-label', TQ('近一周有 {p}% 的成分基金上涨，查看是哪些', { p: pct }));
    }).catch(() => {});
  })();

  initHeaderStatus();

  load();
  loadNews();
})();

/* 2026-10-24（核验报告 v3 #8）：首页 5 处「451 条」不再依赖手写数字。
   基金总数以接口返回为准；等于 451 时什么都不做（零风险），一旦增减自动跟着改。 */
(function syncFundCount() {
  fetch('/api/status').then(function (r) { return r.json(); }).then(function (j) {
    var n = j && j.count;
    if (!n || n === 451) return;
    var s = String(n);
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      if (el.textContent && el.textContent.indexOf('451') >= 0) {
        el.textContent = el.textContent.replace(/451/g, s);
      }
    });
    var md = document.querySelector('meta[name="description"]');
    if (md && md.content.indexOf('451') >= 0) md.content = md.content.replace(/451/g, s);
  }).catch(function () {});
})();

/* ================= 积金表现指数（2026-10-31，用户要求；参考 GUM 版式、自有设计语言） =================
   六张卡=四大类规模加权自算指数 + 恒生指数/上证指数的区间累计回报（点卡切换）；
   下方为该指数的面积走势图（基期=区间起点=100）。
   2026-10-31 三版（用户反馈）：主图拉高 20%；纵轴整 10/整 20 等间隔；
   横轴月份不带年份、年份在 1 月位置倾斜标注（参考 GUM）；与顶部行情栏联动跳转。 */
(function () {
  const KEYS = [
    ['MPFAVG', '强积金市场指数'], ['MPF_STOCK', '股票基金指数'], ['MPF_MIX', '混合资产基金指数'],
    ['MPF_BOND', '债券基金指数'], ['HSI', '恒生指数'], ['SPX', '标普 500'],
  ];
  /* 2026-11-03（第三十一轮，用户要求）：顶部行情栏迷你线 = 最近 40 个交易日，
     点行情卡要跳到「同一张图」→ 把「每日涨跌幅柱」换成「近 40 日」的走势线，两者完全同形。 */
  const RANGES = [['40d', '近 40 日'], ['1y', '近 1 年'], ['3y', '近 3 年'], ['5y', '近 5 年'], ['10y', '近 10 年'], ['all', '全部']];
  let DB = null, cur = 'MPFAVG', range = '5y';   /* 2026-10-31 二版（用户要求）：默认近 5 年 */

  function esc2(s) {
    let o = String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    if (window.__t2sActive && window.t2s) o = window.t2s(o);
    return o;
  }
  function TT(s) { return (typeof window.t === 'function' && window.t(s, s)) || s; }

  /* 2026-11-03（第三十三轮）：卡片与主图必须用同一批点 ——
     40 日档要用日线（it.daily），否则卡片算的是 40 个周点（约 9 个月）。 */
  function seriesFor(it, rg) {
    if (rg === '40d' && it.daily && it.daily.length > 5) return it.daily.slice(-40);
    return sliceSeries(it.series, rg);
  }

  function sliceSeries(rows, rg) {
    if (!rows || !rows.length) return [];
    if (rg === 'all') return rows;
    if (rg === '40d') return rows.slice(-40);   /* 与顶部行情栏迷你线完全同一批点 */
    const days = rg === '1y' ? 365 : rg === '3y' ? 365 * 3 : rg === '5y' ? 365 * 5 : 365 * 10;
    const last = new Date(rows[rows.length - 1][0]).getTime();
    const cutoff = last - days * 86400000;
    const out = rows.filter((r) => new Date(r[0]).getTime() >= cutoff);
    return out.length > 1 ? out : rows.slice(-2);
  }
  function cum(series) {
    if (!series || series.length < 2) return null;
    const a = series[0][1], b = series[series.length - 1][1];
    return a ? (b / a - 1) * 100 : null;
  }
  /* 最新一个交易日的涨跌幅（%） */
  function dayChg(series) {
    if (!series || series.length < 2) return null;
    const a = series[series.length - 2][1], b = series[series.length - 1][1];
    return a ? (b / a - 1) * 100 : null;
  }

  function renderRanges() {
    const box = document.getElementById('piRanges');
    if (!box) return;
    box.innerHTML = RANGES.map(([k, label]) =>
      '<button type="button" class="yr-tab' + (k === range ? ' on' : '') + '" data-pr="' + k + '">' + esc2(TT(label)) + '</button>').join('');
    box.querySelectorAll('.yr-tab').forEach((b) =>
      b.addEventListener('click', () => { range = b.dataset.pr; render(); }));
  }

  function renderCards() {
    const box = document.getElementById('piCards');
    if (!box || !DB) return;
    box.innerHTML = KEYS.map(([k, label]) => {
      const it = DB.items[k];
      if (!it) return '';
      const c = cum(seriesFor(it, range));
      const cls = c == null ? 'flat' : (c >= 0 ? 'up' : 'down');
      return '<button type="button" class="pi-card' + (k === cur ? ' on' : '') + '" data-pi="' + k + '">' +
        '<span class="pi-k">' + esc2(TT(label)) + '</span>' +
        '<b class="pi-v ' + cls + '">' + (c == null ? '—' : (c >= 0 ? '+' : '') + c.toFixed(2) + '%') + '</b>' +
        '</button>';   /* 2026-10-31 二版：基期小字删除（基期恒为 2015，口径见标题ⓘ） */
    }).join('');
    box.querySelectorAll('.pi-card').forEach((b) =>
      b.addEventListener('click', () => { cur = b.dataset.pi; render(); }));
  }

  function renderChart() {
    const host = document.getElementById('piChart');
    if (!host || !DB) return;
    const it = DB.items[cur];
    if (!it || !it.series || it.series.length < 2) {
      host.innerHTML = '<div class="chart-empty">' + esc2(TT('暂无指数数据')) + '</div>';
      return;
    }
    const s = seriesFor(it, range);
    /* 2026-11-03（第三十一轮，用户反馈）：顶部行情栏显示 1,823.5，这里却画成 100 出头，
       两处对不上。现在自算指数也直接画真实点位（基期 1000），与行情栏、对比图统一口径。 */
    const RAWV = true;
    const W = 1000, H = 524, padL = 58, padR = 16, padT = 16, padB = 82;   /* 四版：再加高，给倾斜年份标签留足空间 */
    const base = s[0][1] || 1;
    const pts = RAWV ? s.map((r) => [r[0], r[1]]) : s.map((r) => [r[0], (r[1] / base) * 100]);
    let mn = Math.min.apply(null, pts.map((p) => p[1]));
    let mx = Math.max.apply(null, pts.map((p) => p[1]));
    const padv = (mx - mn) * 0.08 || 1; mn -= padv; mx += padv;
    /* 纵轴等间隔整数刻度：自算指数整 10/20；真实点位按量级取 1/2/5 整数步长 */
    const span0 = mx - mn;
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(span0 / 8, 1e-9))));
    let step = [1, 2, 5, 10].map((m) => m * mag).find((v) => span0 / v <= 9) || 10 * mag;
    /* 2026-11-02（第十八轮）：真实点位指数不会为负；8% 留白把下界压到 0 以下时钳到 0，
       否则恒指长历史图会出现 -5,000 这种无意义刻度 */
    let lo = Math.floor(mn / step) * step;
    if (RAWV && lo < 0) lo = 0;
    const hi = Math.ceil(mx / step) * step;
    /* 2026-11-18：指数点位统一 1 位小数（与顶部行情栏一致） */
    const fmtTick = (v) => (Math.round(v * 10) / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    /* 2026-11-01（6.0，用户反馈）：横轴原按「第几个周点」等距，4 周月与 5 周月宽度差 ~25%，
       同一段数据里月份间隔忽大忽小。改成「月份等宽」时间轴：x = 连续月序号（含日/当月天数），
       每个月占完全相同的宽度，月刻度落在每月 1 号边界上。 */
    const miOf = (iso) => {
      const d = new Date(iso + 'T00:00:00');
      const days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      return d.getFullYear() * 12 + d.getMonth() + (d.getDate() - 1) / days;
    };
    const MI = pts.map((p) => miOf(p[0]));
    const mi0 = MI[0], mi1 = MI[MI.length - 1];
    const plotW = W - padL - padR;
    const X = (i) => padL + plotW * ((MI[i] - mi0) / (mi1 - mi0 || 1));
    const Y = (v) => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
    let grid = '', yl = '';
    for (let v = lo; v <= hi + step / 1000; v += step) {
      grid += '<line x1="' + padL + '" y1="' + Y(v).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + Y(v).toFixed(1) + '" stroke="#eef2f7" stroke-width="1"/>';
      yl += '<text x="' + (padL - 8) + '" y="' + (Y(v) + 4).toFixed(1) + '" text-anchor="end" class="pi-yk">' + fmtTick(v) + '</text>';
    }
    /* 横坐标按跨度自适应——≤13 个月每格一个月；≤74 个月标 3/6/9 月 + 年份；更长只标年份。
       2026-11-02（第十七轮，用户要求）：
       · 年份不再带「年」字（简繁英统一显示 2025）；
       · 季度轴上的年份移到「9 月与次年 3 月」正中（= 12 月 1 日），与 3/6/9 月形成等距节奏；
       · 每个年份分界（1 月 1 日）画一条小竖线，直观标出年份切换位置。 */
    const mspan = mi1 - mi0;
    let xt = '';
    const EN = (document.documentElement.lang || '').indexOf('en') === 0;
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthly = mspan <= 13;
    const quarter = mspan > 13 && mspan <= 74;
    const yearTxt = (yy) => String(yy);
    const monthTxt = (mo) => EN ? (MON[mo - 1] || mo) : mo + TT('月');
    const axisY = H - padB;
    /* 2026-11-02（第二十七轮，用户要求）：年份与月份同一基线（不再单独占一行），字号比月份大一号 */
    const yearLab = (x, y, txt, anchor) =>
      '<text x="' + x.toFixed(1) + '" y="' + y + '" text-anchor="' + (anchor || 'middle') + '" class="pi-yk pi-yk-year">' + txt + '</text>';
    /* 2026-11-02（第十八轮，用户要求）：月份刻度标在「月底」——3 月落在 3/31、6 月落在 6/30，
       这样 9 月→年份分界→3 月的间距与 3/6/9 之间完全一致（此前标在月初，导致年份两侧间距不等）；
       12 月并入 1 月 1 日的年份分界，不单独标注。 */
    /* 近 40 日视图：跨月只有 1–2 个，按月标会挤成一坨 → 改按交易日标日期（MM-DD） */
    const tiny = pts.length <= 62 && mspan <= 2.6;
    if (tiny) {
      const stepI = Math.max(1, Math.ceil(pts.length / 7));
      for (let i = 0; i < pts.length; i += stepI) {
        const x = X(i);
        if (x < padL + 14 || x > W - padR - 14) continue;
        xt += '<text x="' + x.toFixed(1) + '" y="' + (axisY + 16) + '" text-anchor="middle" class="pi-yk">' + pts[i][0].slice(5) + '</text>';
      }
    }
    if (!tiny && (monthly || quarter)) {
      for (let m = Math.ceil(mi0 - 0.02); m <= Math.floor(mi1 + 0.001); m++) {
        const mo = ((m % 12) + 12) % 12 + 1;
        if (mo === 12) continue;
        if (!monthly && mo !== 3 && mo !== 6 && mo !== 9) continue;
        const mEnd = Math.min(m + 1, mi1) - 0.02;
        const x = padL + plotW * ((mEnd - mi0) / (mi1 - mi0 || 1));
        if (x < padL + 6 || x > W - padR - 4) continue;
        xt += '<text x="' + x.toFixed(1) + '" y="' + (axisY + 16) + '" text-anchor="middle" class="pi-yk">' + monthTxt(mo) + '</text>';
      }
    }
    /* 年份标签：单独一行放在月份下方（2026-11-03 用户要求：不再左右平移——那会和相邻月份粘住，
       改为居中挂在「换年竖线」正下方，往下让出一行即可完全分开） */
    const y0 = Math.ceil(mi0 / 12), y1 = Math.floor(mi1 / 12);
    if (!tiny) {
    /* 长区间（如恒指全部 37 年）按宽度稀疏年份标签，避免 24px 一个挤成一片 */
    const yStep = Math.max(1, Math.ceil(58 / Math.max(1, plotW / Math.max(1, y1 - y0 + 1))));
    /* 从「最后一年」往前推，保证最新年份一定有标签（否则长区间会停在 2024） */
    for (let yy = y1; yy >= y0; yy -= yStep) {
      const xt0 = padL + plotW * ((yy * 12 - mi0) / (mi1 - mi0 || 1));
      if (xt0 < padL - 2 || xt0 > W - padR - 10) continue;
      /* 居中为主；贴左右边时改贴边对齐，避免文字被裁 */
      let lx = xt0, anchor = 'middle';
      if (lx < padL + 16) { lx = padL; anchor = 'start'; }
      else if (lx > W - padR - 16) { lx = W - padR; anchor = 'end'; }
      xt += yearLab(lx, axisY + 32, yearTxt(yy), anchor);
    }
    /* 年份分界小竖线（1 月 1 日）：让「哪里换年」一眼可见 */
    }
    let ytick = '';
    if (!tiny) for (let yy = Math.ceil(mi0 / 12); yy <= Math.floor(mi1 / 12); yy++) {
      const x = padL + plotW * ((yy * 12 - mi0) / (mi1 - mi0 || 1));
      if (x < padL + 1 || x > W - padR - 1) continue;
      ytick += '<line x1="' + x.toFixed(1) + '" y1="' + axisY + '" x2="' + x.toFixed(1) + '" y2="' + (axisY + 8) + '" stroke="#7fa8cc" stroke-width="1.8"/>';
    }
    const lineD = pts.map((p, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join(' ');
    const areaD = lineD + ' L' + X(pts.length - 1).toFixed(1) + ' ' + (H - padB) + ' L' + padL + ' ' + (H - padB) + ' Z';
    const last = pts[pts.length - 1];
    host.innerHTML =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="' + esc2(TT('积金表现指数')) + '">' +
      '<defs><linearGradient id="piGrad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#0866bb" stop-opacity="0.26"/><stop offset="1" stop-color="#0866bb" stop-opacity="0.02"/></linearGradient></defs>' +
      grid + yl + ytick + xt +
      '<path d="' + areaD + '" fill="url(#piGrad)"/>' +
      '<path d="' + lineD + '" fill="none" stroke="#0866bb" stroke-width="2.2"/>' +
      '<circle cx="' + X(pts.length - 1).toFixed(1) + '" cy="' + Y(last[1]).toFixed(1) + '" r="3.5" fill="#0866bb"/>' +
      '<line id="piGuide" x1="0" y1="' + padT + '" x2="0" y2="' + (H - padB) + '" stroke="#9db8d4" stroke-dasharray="3 3" opacity="0"/>' +
      '<circle id="piDot" r="4" fill="#fff" stroke="#0866bb" stroke-width="2" opacity="0"/>' +
      '<rect id="piHit" x="' + padL + '" y="0" width="' + (W - padL - padR) + '" height="' + H + '" fill="transparent"/></svg>' +
      '<div class="pi-bubble" id="piBubble" hidden></div>';
    const svg = host.querySelector('svg'), hit = host.querySelector('#piHit'),
      guide = host.querySelector('#piGuide'), dot = host.querySelector('#piDot'), bub = host.querySelector('#piBubble');
    if (hit) {
      hit.addEventListener('mousemove', (e) => {
        const r = svg.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width * W;
        /* 月等宽轴不是均匀刻度：按 X(i) 二分找最近点 */
        let loI = 0, hiI = pts.length - 1;
        while (loI < hiI) { const mid = (loI + hiI) >> 1; if (X(mid) < x) loI = mid + 1; else hiI = mid; }
        let i = loI;
        if (i > 0 && Math.abs(X(i - 1) - x) < Math.abs(X(i) - x)) i--;
        const gx = X(i).toFixed(1), gy = Y(pts[i][1]).toFixed(1);
        guide.setAttribute('x1', gx); guide.setAttribute('x2', gx); guide.setAttribute('opacity', '1');
        dot.setAttribute('cx', gx); dot.setAttribute('cy', gy); dot.setAttribute('opacity', '1');
        const dpct = base ? (s[i][1] - base) / base * 100 : 0;
        bub.hidden = false;
        bub.textContent = pts[i][0] + ' · ' + (RAWV ? Math.round(pts[i][1]).toLocaleString('en-US') : pts[i][1].toFixed(1)) + TT(' 点') + '（' + (dpct >= 0 ? '+' : '') + dpct.toFixed(1) + '%）';
        bub.style.left = Math.min(Math.max(X(i) / W * 100, 14), 86) + '%';
        bub.style.top = (Y(pts[i][1]) / H * 100) + '%';
      });
      hit.addEventListener('mouseleave', () => {
        guide.setAttribute('opacity', '0'); dot.setAttribute('opacity', '0'); bub.hidden = true;
      });
    }
  }

  function render() { renderRanges(); renderCards(); renderChart(); }

  /* 2026-10-31 三版（用户要求）：顶部行情栏点击 → 跳转到本栏目并切换到对应指数 */
  window.__piSelect = function (key) {
    if (!DB || !DB.items[key]) return;
    /* 2026-11-03（第三十一轮，用户要求）：从顶部行情栏点进来，落到「近 40 日」——
       与大图迷你线同一批点、同一形状，不再出现「点进来看到另一张图」。 */
    cur = key; range = '40d';
    render();
  };

  /* 2026-11-01（6.0）：区间按钮 / 6 张指数卡 / 年月轴标签都是 JS 生成的，
     切繁/英后必须重绘，否则整块仍是简体。 */
  document.addEventListener('mpf:lang', function () { if (DB) render(); });

  fetch('/api/perf-idx').then((r) => (r.ok ? r.json() : null)).then((j) => {
    if (!j || !j.items) return;
    DB = j;
    render();
    /* 2026-10-31 四版：其他页点行情卡 → home.html#perfIdx 落地后选中对应指数并滚动到位 */
    try {
      var jump = sessionStorage.getItem('piJump');
      if (jump && DB.items[jump]) {
        sessionStorage.removeItem('piJump');
        window.__piSelect(jump);
      }
      if ((location.hash || '') === '#perfIdx') {
        var p = document.getElementById('perfIdx');
        if (p && p.scrollIntoView) setTimeout(function () { p.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 250);
      }
    } catch (e) {}
  }).catch(() => {});
})();

/* ================= 移民基本面冷热指数（2026-12-02，9.3 版式重构） =================
   布局（用户 2026-12-01 给的参考图）：左侧仪表盘 + 右侧对比走势图 + 下方解读文字。
   走势图含「与标普 500 对比」与周期切换（近 2 年 / 近 4 年 / 全部）。
   口径：积金局「以永久离港为由提早提取强积金」季度金额的历史百分位（见 tools/immigration-index.js）。
   配色：浅蓝为主（色带、移民线），浅绿为辅（当前值端点、标普对比线用中性灰蓝）。
   ⚠ 事件绑定一律用赋值式（onclick），禁止反复 addEventListener —— 防旧闭包读到上一次数据。 */
(function initImmIndex() {
  const slot = document.getElementById('mkImm');
  if (!slot) return;
  let IMM = null;      /* /api/immigration */
  /* 显示窗口（季度数）：8 = 近 2 年 / 16 = 近 4 年 / 0 = 全部
     2026-12-02 修：原值 8/12/19 是 19 季时代的残留，历史已扩到 31 季，
     「近 4 年」实际只画 3 年、「全部」只画 5 年。 */
  let range = 0;

  const tt = function (k) {
    if (typeof window.t === 'function') {
      const v = window.t(k, k);
      if (v) return v;
    }
    return k;
  };
  const esc = function (s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  const fx = function (n) { return Math.round(n * 10) / 10; };

  const LEVEL = { cold: '极度冷', cool: '偏冷', neutral: '中性', warm: '偏热', hot: '热' };
  const BAND = ['#e8f2fb', '#c9e0f4', '#a3c9e8', '#74a9d6', '#3f7cb0'];

  function arcPath(r, from, to, cx, cy) {
    const a1 = Math.PI * (1 - from / 100), a2 = Math.PI * (1 - to / 100);
    const x1 = cx + Math.cos(a1) * r, y1 = cy - Math.sin(a1) * r;
    const x2 = cx + Math.cos(a2) * r, y2 = cy - Math.sin(a2) * r;
    return 'M ' + fx(x1) + ' ' + fx(y1) + ' A ' + r + ' ' + r + ' 0 0 1 ' + fx(x2) + ' ' + fx(y2);
  }

  /* 仪表：弧形色带 + 指针 + 中心圆底数字（参考恐贪指数） */
  function gaugeSVG(v, level) {
    const W = 280, H = 212, cx = 140, cy = 158, R = 104;
    const val = v == null ? 0 : Math.max(0, Math.min(100, v));
    const a = Math.PI * (1 - val / 100);
    const r0 = 44, r1 = R - 10;
    const x0 = cx + Math.cos(a) * r0, y0 = cy - Math.sin(a) * r0;
    const x1 = cx + Math.cos(a) * r1, y1 = cy - Math.sin(a) * r1;
    let s = '<svg class="imm-gauge" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(tt('移民基本面冷热指数')) + '">';
    s += '<path class="imm-track" d="' + arcPath(R - 12, 0, 100, cx, cy) + '"/>';
    for (let i = 0; i < 5; i++) {
      s += '<path class="imm-band" d="' + arcPath(R - 12, i * 20 + 0.6, (i + 1) * 20 - 0.6, cx, cy) + '" stroke="' + BAND[i] + '"/>';
    }
    [0, 50, 100].forEach(function (t) {
      const ta = Math.PI * (1 - t / 100);
      const xl = cx + Math.cos(ta) * (R + 14), yl = cy - Math.sin(ta) * (R + 14);
      s += '<text class="imm-tick-t" x="' + fx(xl) + '" y="' + fx(yl + 3.5) + '" text-anchor="middle">' + t + '</text>';
    });
    s += '<line class="imm-needle" x1="' + fx(x0) + '" y1="' + fx(y0) + '" x2="' + fx(x1) + '" y2="' + fx(y1) + '"/>'
      + '<circle class="imm-hub" cx="' + cx + '" cy="' + cy + '" r="38"/>'
      + '<text class="imm-val" x="' + cx + '" y="' + (cy + 2) + '" text-anchor="middle">' + (v == null ? '—' : v.toFixed(1)) + '</text>'
      + '<text class="imm-level" x="' + cx + '" y="' + (cy + 24) + '" text-anchor="middle">' + esc(tt(LEVEL[level] || '中性')) + '</text>'
      + '</svg>';
    return s;
  }

  /* 季度起止日期 */
  function qEnd(q) {
    const y = +q.slice(0, 4), n = +q.slice(-1);
    return new Date(Date.UTC(y, n * 3, 0)).toISOString().slice(0, 10);
  }
  function qStart(q) {
    const y = +q.slice(0, 4), n = +q.slice(-1);
    return new Date(Date.UTC(y, (n - 1) * 3, 1)).toISOString().slice(0, 10);
  }
  const toTs = function (iso) { return Date.parse(iso + 'T00:00:00Z'); };

  /* 走势图：时间轴 + 移民阶梯线（季度）+ 对比线（周度，归一化后只比形态）
     为什么用阶梯：积金局只有季度数据，阶梯能诚实表达「该季度内取值不变、季末跳变」，
     同时把 x 轴交还给真实时间，避免「19 个点等距摆放」造成的时间错觉。 */
  /* 走势图：时间轴 + 平滑曲线 + 面积（只画移民指数本身）
     2026-12-02（用户反馈）：撤掉标普/恒指对比线与阶梯状横线。
     数据仍是季度（积金局按季公布），相邻季度之间按图表惯例用平滑曲线连接，
     每个季末实测点在曲线上以圆点标出，不做任何数值插补。 */
  function histSVG(history) {
    const data = range > 0 ? history.slice(-range) : history.slice();
    if (!data.length) return '';
    const W = 640, H = 274, padL = 34, padR = 28, padT = 14, padB = 38;
    const iw = W - padL - padR, ih = H - padT - padB;

    /* x 轴范围贴住首末数据点，两侧只留 1.5% 呼吸位 —— 原实现从「首季季初」起算，
       近 1 年只剩 4 个点时左侧会空掉一大块。 */
    const rawT0 = toTs(qEnd(data[0].quarter));
    const rawT1 = toTs(qEnd(data[data.length - 1].quarter));
    const pad2 = Math.max(86400000, (rawT1 - rawT0) * 0.015);
    const t0 = rawT0 - pad2;
    const t1 = rawT1 + pad2;
    const span = Math.max(1, t1 - t0);
    const X = function (iso) { return padL + ((toTs(iso) - t0) / span) * iw; };
    const Xt = function (ts) { return padL + ((ts - t0) / span) * iw; };
    const Y = function (v) { return padT + ih * (1 - Math.max(0, Math.min(100, v)) / 100); };
    const clampY = function (y) { return Math.max(padT, Math.min(padT + ih, y)); };

    /* Catmull-Rom → 三次贝塞尔（张力 0.2；控制点夹紧到绘图区，避免过冲出 0/100） */
    function smooth(pts) {
      if (!pts.length) return '';
      let d = 'M ' + fx(pts[0][0]) + ' ' + fx(pts[0][1]);
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
        const T = 0.2;
        d += ' C ' + fx(p1[0] + (p2[0] - p0[0]) * T) + ' ' + fx(clampY(p1[1] + (p2[1] - p0[1]) * T))
          + ' ' + fx(p2[0] - (p3[0] - p1[0]) * T) + ' ' + fx(clampY(p2[1] - (p3[1] - p1[1]) * T))
          + ' ' + fx(p2[0]) + ' ' + fx(p2[1]);
      }
      return d;
    }

    let s = '<svg class="imm-hist" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(tt('季度历史')) + '">';
    [0, 25, 50, 75, 100].forEach(function (g) {
      s += '<line class="imm-grid' + (g === 50 ? ' imm-grid-mid' : '') + '" x1="' + padL + '" y1="' + fx(Y(g))
        + '" x2="' + (W - padR) + '" y2="' + fx(Y(g)) + '"/>';
      if (g === 0 || g === 50 || g === 100) {
        s += '<text class="imm-grid-t" x="' + (padL - 5) + '" y="' + fx(Y(g) + 3) + '" text-anchor="end">' + g + '</text>';
      }
    });

    const pts = data.map(function (h) { return [fx(X(qEnd(h.quarter))), fx(Y(h.index))]; });

    const line = smooth(pts);
    const base = fx(Y(0));
    s += '<path class="imm-area" d="' + line + ' L ' + pts[pts.length - 1][0] + ' ' + base
      + ' L ' + pts[0][0] + ' ' + base + ' Z"/>';
    s += '<path class="imm-line" d="' + line + '"/>';

    /* x 轴：参照「积金表现指数」——年份一行、季度一行。
       跨度 ≤3 年显示 3/6/9 月；≤6 年只显示 6 月；更长只显示年份。 */
    const y0 = new Date(t0).getUTCFullYear();
    const y1 = new Date(t1).getUTCFullYear();
    const yearsSpan = y1 - y0 + 1;
    const showMonth = yearsSpan <= 3 ? 3 : (yearsSpan <= 6 ? 2 : 0);
    if (showMonth) {
      data.forEach(function (h) {
        const q4 = +h.quarter.slice(-1);
        if (q4 === 4) return;                    /* 12 月让位给年份标签 */
        if (showMonth === 2 && q4 !== 2) return;  /* 长跨度只留 6 月 */
        const ts = toTs(qEnd(h.quarter));
        s += '<text class="imm-q" x="' + fx(Xt(ts)) + '" y="' + (H - 20) + '" text-anchor="middle">'
          + esc(tt((q4 * 3) + '月')) + '</text>';
      });
    }
    /* 年份标签：首年若只剩不到 44 个单位（≈ 一个标签宽），直接跳过，
       避免「2022」被推到 2023 的位置、再把 2023 挤掉，出现「2022 2024」这种跳号。 */
    let lastX = -1e9;
    for (let y = y0; y <= y1; y++) {
      const jan = Date.UTC(y, 0, 1);
      if (jan >= t1) continue;
      let px;
      if (jan <= t0) {
        const nextJan = Xt(Date.UTC(y + 1, 0, 1));
        if (nextJan - (padL + 6) < 44) continue;
        px = padL + 6;
      } else {
        px = Xt(jan);
      }
      if (px - lastX < 30) continue;
      lastX = px;
      s += '<text class="imm-year" x="' + fx(px) + '" y="' + (H - 5) + '" text-anchor="middle">' + y + '</text>';
    }

    /* 季末实测点 + 末端高亮 */
    data.forEach(function (h, i) {
      if (i === data.length - 1) return;
      s += '<circle class="imm-pt" cx="' + pts[i][0] + '" cy="' + pts[i][1] + '" r="2.3">'
        + '<title>' + esc(h.quarter + ' · ' + h.index.toFixed(1) + ' · ' + h.amount + ' ' + tt('亿港元')) + '</title></circle>';
    });
    const last = data[data.length - 1];
    const lp = pts[pts.length - 1];
    s += '<circle class="imm-pt-cur" cx="' + lp[0] + '" cy="' + lp[1] + '" r="4.5"/>'
      + '<text class="imm-q-cur" x="' + lp[0] + '" y="' + fx(Y(last.index) - 10) + '" text-anchor="middle">'
      + last.index.toFixed(1) + '</text></svg>';
    return s;
  }

  /* 解读文字：只讲事实（提取多少、指数多少、同比与季调环比）。
     构成与权重不写在这里 —— 放到标题旁 ⓘ 悬浮说明，避免正文像公式。 */
  function descText(c) {
    const lv = tt(LEVEL[c.level] || '中性');
    const parts = [];
    parts.push(tt('本季以永久离港为由提取') + ' ' + (c.amount == null ? '—' : c.amount.toFixed(2)) + ' ' + tt('亿港元')
      + (c.adjAmount == null ? '' : '（' + tt('季调后') + ' ' + c.adjAmount.toFixed(2) + ' ' + tt('亿') + '）'));
    if (c.index != null) parts.push(tt('冷热指数') + ' ' + c.index.toFixed(1) + '「' + lv + '」');
    const yoy = c.yoyAmountPct, aq = c.adjQoQPct;
    if (yoy != null) parts.push(tt('提取金额同比') + (yoy >= 0 ? ' +' : ' ') + yoy.toFixed(1) + '%');
    if (aq != null) parts.push(tt('季调后环比') + (aq >= 0 ? ' +' : ' ') + aq.toFixed(1) + '%');
    return parts.join('，') + '。';
  }

  /* 对比条：只放在左列（仪表下方），仅「上季 / 去年同季」两个真实观测值。
     版式：标签 + 季度 + 数值/档位 一行，刻度条一行，三角标记在横线下方。 */
  function levelOf(v) {
    if (v == null || !isFinite(v)) return 'neutral';
    if (v < 20) return 'cold';
    if (v < 40) return 'cool';
    if (v < 60) return 'neutral';
    if (v < 80) return 'warm';
    return 'hot';
  }
  function cmpRows(c, hist) {
    const byQ = {};
    hist.forEach(function (h) { byQ[h.quarter] = h; });
    const y = +String(c.quarter).slice(0, 4), n = String(c.quarter).slice(-1);
    const rows = [
      ['上季', c.prevQuarter || (y + 'Q' + (n - 1)), c.prevIndex],
      ['去年同季', c.yoyQuarter || ((y - 1) + 'Q' + n), c.yoyIndex],
    ];
    const out = rows.map(function (r) {
      const v = r[2];
      if (v == null || !isFinite(v)) return '';
      const pos = Math.max(1, Math.min(99, v));
      return '<div class="imm-crow">'
        + '<div class="cr-head"><span class="cr-lb">' + esc(tt(r[0])) + '</span>'
        + '<span class="cr-r"><b>' + v.toFixed(1) + '</b><i>' + esc(tt(LEVEL[levelOf(v)] || '中性')) + '</i></span></div>'
        + '<div class="cr-bar"><span style="left:' + pos.toFixed(1) + '%"></span></div>'
        + '</div>';
    }).join('');
    return out ? '<div class="imm-crows">' + out + '</div>' : '';
  }

  function render() {
    if (!slot || !IMM || !IMM.current) return;
    const c = IMM.current;
    const hist = IMM.history || [];
    const tabs = [[4, '近 1 年'], [8, '近 2 年'], [16, '近 4 年'], [0, '全部']]
      .map(function (t) {
        return '<button type="button" class="imm-tab' + (range === t[0] ? ' on' : '') + '" data-r="' + t[0] + '">' + tt(t[1]) + '</button>';
      }).join('');

    slot.innerHTML = '<div class="imm-wrap">'
      + '<div class="imm-top">'
      + '<div class="imm-gauge-col">' + gaugeSVG(c.index, c.level) + cmpRows(c, hist) + '</div>'
      + '<div class="imm-chart-col">'
      + '<div class="imm-chart-head"><span class="imm-legend"><i class="lg-imm"></i>' + tt('移民指数') + ' · ' + tt('按季') + '</span>'
      + '<span class="imm-tabs">' + tabs + '</span></div>'
      + histSVG(hist)
      + '</div>'
      + '</div>'
      + '<div class="imm-desc">' + esc(descText(c)) + '</div>'
      + '</div>';

    /* 事件：赋值式绑定，点击后只重绘本模块（不重建页面） */
    const tabsEl = slot.querySelector('.imm-tabs');
    if (tabsEl) {
      tabsEl.onclick = function (e) {
        const b = e.target.closest('.imm-tab');
        if (!b) return;
        e.stopPropagation();
        const r = parseInt(b.getAttribute('data-r'), 10);
        if (isNaN(r) || r === range) return;
        range = r;
        render();
      };
    }
  }

  function load() {
    fetch('/api/immigration')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        IMM = j;
        if (!IMM || !IMM.current) return;
        render();
      })
      .catch(function (e) { console.error('[imm] render failed:', e && e.message ? e.message : e); });
  }

  document.addEventListener('mpf:lang', function () { if (IMM) render(); });
  load();
})();

/* ================= 来港人才热度（2026-12-02）=================
   领导口径：想知道「有多少人移居来港」——这批新香港人会开强积金账户，是潜在客户。
   数据：入境处开放数据年度获批宗数（专才/优才/IANG/高才通 + 受养人）。
   0-100 热度：0 = 2020 年疫情低点，100 = 2023 年历史峰值。 */
(function () {
  const slot = document.getElementById('mkInbound');
  if (!slot) return;
  let D = null;

  const tt = function (k) {
    if (typeof window.t === 'function') { const v = window.t(k, k); if (v) return v; }
    return k;
  };
  const esc = function (v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  const fx = function (n) { return Math.round(n * 10) / 10; };

  const SERIES = [
    ['ttps', '高才通', '#3f7cb0'],
    ['asmtp', '专才', '#74a9d6'],
    ['iang', '非本地毕业生', '#a3c9e8'],
    ['qmas', '优才', '#cfe3f4'],
  ];
  const BAND = ['#e8f2fb', '#c9e0f4', '#a3c9e8', '#74a9d6', '#3f7cb0'];
  const LEVEL = { cold: '极度冷', cool: '偏冷', neutral: '中性', warm: '偏热', hot: '热' };

  function fmt(n) { return Number(n).toLocaleString('en-US'); }
  function wan(n) { return (n / 10000).toFixed(1) + '万'; }
  function levelOf(v) {
    if (v < 20) return 'cold';
    if (v < 40) return 'cool';
    if (v < 60) return 'neutral';
    if (v < 80) return 'warm';
    return 'hot';
  }
  function arcPath(r, from, to, cx, cy) {
    const a1 = Math.PI * (1 - from / 100), a2 = Math.PI * (1 - to / 100);
    const x1 = cx + Math.cos(a1) * r, y1 = cy - Math.sin(a1) * r;
    const x2 = cx + Math.cos(a2) * r, y2 = cy - Math.sin(a2) * r;
    return 'M ' + fx(x1) + ' ' + fx(y1) + ' A ' + r + ' ' + r + ' 0 0 1 ' + fx(x2) + ' ' + fx(y2);
  }
  /* 与移民模块同款仪表：五段色带 + 外圈短指针 + 中心圆底数字 */
  function gaugeSVG(v) {
    const W = 268, H = 196, cx = 134, cy = 146, R = 100;
    const val = v == null ? 0 : Math.max(0, Math.min(100, v));
    const a = Math.PI * (1 - val / 100);
    const x0 = cx + Math.cos(a) * 46, y0 = cy - Math.sin(a) * 46;
    const x1 = cx + Math.cos(a) * (R - 12), y1 = cy - Math.sin(a) * (R - 12);
    let out = '<svg class="imm-gauge" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(tt('来港人才热度')) + '">';
    out += '<path class="imm-track" d="' + arcPath(R - 12, 0, 100, cx, cy) + '"/>';
    for (let i = 0; i < 5; i++) {
      out += '<path class="imm-band" d="' + arcPath(R - 12, i * 20 + 0.6, (i + 1) * 20 - 0.6, cx, cy) + '" stroke="' + BAND[i] + '"/>';
    }
    [0, 50, 100].forEach(function (t) {
      const ta = Math.PI * (1 - t / 100);
      out += '<text class="imm-tick-t" x="' + fx(cx + Math.cos(ta) * (R + 13)) + '" y="' + fx(cy - Math.sin(ta) * (R + 13) + 3.5) + '" text-anchor="middle">' + t + '</text>';
    });
    out += '<line class="imm-needle" x1="' + fx(x0) + '" y1="' + fx(y0) + '" x2="' + fx(x1) + '" y2="' + fx(y1) + '"/>'
      + '<circle class="imm-hub" cx="' + cx + '" cy="' + cy + '" r="36"/>'
      + '<text class="imm-val" x="' + cx + '" y="' + (cy + 2) + '" text-anchor="middle">' + (v == null ? '—' : v.toFixed(1)) + '</text>'
      + '<text class="imm-level" x="' + cx + '" y="' + (cy + 23) + '" text-anchor="middle">' + esc(tt(LEVEL[levelOf(val)])) + '</text>'
      + '</svg>';
    return out;
  }

  function barsSVG(years) {
    const W = 640, H = 246, padL = 40, padR = 10, padT = 26, padB = 30;
    const iw = W - padL - padR, ih = H - padT - padB;
    const max = Math.max.apply(null, years.map(function (y) { return y.talent; })) || 1;
    const top = Math.ceil(max / 50000) * 50000;
    const Y = function (v) { return padT + ih * (1 - v / top); };
    const bw = (iw / years.length) * 0.56;

    let s2 = '<svg class="inb-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(tt('来港人才热度')) + '">';
    [0, 0.5, 1].forEach(function (p) {
      const v = top * p;
      s2 += '<line class="inb-grid" x1="' + padL + '" y1="' + fx(Y(v)) + '" x2="' + (W - padR) + '" y2="' + fx(Y(v)) + '"/>';
      s2 += '<text class="inb-yt" x="' + (padL - 5) + '" y="' + fx(Y(v) + 3.5) + '" text-anchor="end">' + (v / 10000) + '万</text>';
    });

    years.forEach(function (y, i) {
      const cx = padL + (iw / years.length) * (i + 0.5);
      let acc = 0;
      SERIES.forEach(function (se) {
        const v = y[se[0]] || 0;
        if (!v) return;
        const y0 = Y(acc), y1 = Y(acc + v);
        s2 += '<rect class="inb-bar" x="' + fx(cx - bw / 2) + '" y="' + fx(y1) + '" width="' + fx(bw)
          + '" height="' + fx(Math.max(0.6, y0 - y1)) + '" fill="' + se[2] + '">'
          + '<title>' + esc(y.year + ' ' + tt(se[1]) + ' ' + fmt(v) + ' ' + tt('宗')) + '</title></rect>';
        acc += v;
      });
      s2 += '<text class="inb-vt" x="' + fx(cx) + '" y="' + fx(Y(y.talent) - 5) + '" text-anchor="middle">' + wan(y.talent) + '</text>';
      s2 += '<text class="inb-x" x="' + fx(cx) + '" y="' + (H - 9) + '" text-anchor="middle">' + y.year + '</text>';
    });
    s2 += '</svg>';
    return s2;
  }

  function render() {
    if (!slot || !D || !D.current) return;
    const c = D.current;
    const legend = SERIES.map(function (se) {
      return '<span class="inb-lg"><i style="background:' + se[2] + '"></i>' + tt(se[1]) + '</span>';
    }).join('');

    slot.innerHTML = '<div class="inb-wrap">'
      + '<div class="inb-left">'
      + gaugeSVG(c.heat)
      + '<div class="inb-rows">'
      + '<div class="inb-row"><span>' + c.year + ' ' + tt('人才获批') + '</span><b>' + fmt(c.talent) + ' ' + tt('宗') + '</b></div>'
      + '<div class="inb-row"><span>' + tt('受养人') + '</span><b>' + fmt(c.dependant) + ' ' + tt('宗') + '</b></div>'
      + '<div class="inb-row"><span>' + tt('同比') + '</span><b class="' + (c.yoyPct >= 0 ? 'up' : 'down') + '">'
      + (c.yoyPct >= 0 ? '+' : '') + c.yoyPct.toFixed(1) + '%</b></div>'
      + '</div></div>'
      + '<div class="inb-right"><div class="inb-legend">' + legend + '</div>' + barsSVG(D.years) + '</div>'
      + '</div>'
      + '<div class="inb-desc">' + esc(tt('10 分 = ') + D.heatAnchor.lowYear + ' ' + tt('年最低') + '（' + wan(D.heatAnchor.low) + ' ' + tt('宗') + '），'
        + '90 = ' + D.heatAnchor.highYear + ' ' + tt('年最高') + '（' + wan(D.heatAnchor.high) + ' ' + tt('宗') + '），'
        + tt('对数刻度，超出只逼近 0 或 100。') + tt('这批人是强积金新增账户的主要来源。')) + '</div>';
  }

  fetch('/api/inbound').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    D = j;
    if (!D || !D.current) return;
    render();
  }).catch(function (e) { console.error('[inbound] render failed:', e && e.message ? e.message : e); });

  document.addEventListener('mpf:lang', function () { if (D) render(); });
})();
