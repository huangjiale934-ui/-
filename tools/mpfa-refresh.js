#!/usr/bin/env node
/**
 * 積金局「基金資訊表」刷新 —— 广州精研数据有限公司 · 香港强积金数据平台
 * ================================================================
 * 背景（2026-11-11 自查发现）：
 *   data/funds.json 里的「规模 / 年率化回報 / 風險級別 / 開支比率」等字段来自
 *   積金局基金資訊表，但每日/每夜鏈路从来没有调用过 build.js，于是这些字段
 *   长期停在上一次手工跑 build.js 的月份（实测 2026-09-30，而官网已到 10-31）。
 *
 * 做法：只做「外科式合并」——
 *   · 按 cfid 对齐（積金局自己的 id，稳定）；
 *   · 只覆盖積金局口径字段；
 *   · 保护 nav / navAsOf / navSource / navStale 等由 navbuild、merge-nav 维护的字段；
 *   · dataAsOf 倒退时直接跳过，避免把旧月份写回去。
 *
 * 用法：
 *   node tools/mpfa-refresh.js            # 有变化才写盘
 *   node tools/mpfa-refresh.js --dry      # 只看差异，不写
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FUNDS = path.join(ROOT, 'data', 'funds.json');
const { scrape } = require(path.join(ROOT, 'scraper.js'));

/* 这些字段由净值链路维护，積金局快照里虽然也有，但不能拿它覆盖 */
const PROTECT = new Set([
  'id', 'nav', 'navAsOf', 'navSource', 'navStatus', 'navPriceUrl', 'navSourceUrl', 'navStale',
  'groupSize', 'groupUnits',
]);

const dry = process.argv.includes('--dry');

/* 2026-12-10（接手复核）：夜间班偶发「零输出 + 退出码 0」。实测同一命令 4 次里 1 次
   输出 0 字节、rc=0，耗时 46s —— 说明抓取已发出但 promise 未 settle、事件循环先空，
   Node 便静默退出 0，流水线当作成功。此时任何 console.error/exit(1) 都不会被执行。
   对策：① 抓取加硬超时（Promise.race），超时即失败；② 常驻看门狗定时器让事件循环
   不会提前空转；③ 退出前先把 stdout 冲刷掉，避免管道/日志重定向下丢日志。 */
const SCRAPE_TIMEOUT_MS = Number(process.env.MPFA_SCRAPE_TIMEOUT_MS || 180000);

function withDeadline(p, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label + ' 超时 ' + Math.round(ms / 1000) + 's（抓取未返回）')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/* 退出前冲刷 stdout：process.exit() 在重定向到文件/管道时会截断缓冲 */
function finish(rc) {
  try {
    process.stdout.write('', () => process.exit(rc));
  } catch (e) { process.exit(rc); }
  setTimeout(() => process.exit(rc), 1500).unref();
}

function main() {
  const watchdog = setTimeout(() => {
    console.error('[mpfa] ✘ 看门狗触发：整轮超过 ' + Math.round((SCRAPE_TIMEOUT_MS * 2 + 30000) / 1000) + 's 未完成，判定失败');
    finish(1);
  }, SCRAPE_TIMEOUT_MS * 2 + 30000);
  /* 刻意不 unref：这个定时器要让事件循环保持活着，否则 promise 卡住时 Node 会静默退出 0 */

  return withDeadline(scrape(), SCRAPE_TIMEOUT_MS, '积金局基金资讯表').then((r) => {
    if (!r.funds || !r.funds.length) {
      /* 2026-11-23：抓空不能静默。B 站 11-23 全量班就是这里抓空 → 22 只 cal 保持旧 null，
         日志里看不出任何异常。现在明确报错，deploy.yml 的 `|| echo` 会亮出来，run-issues 也会记。 */
      console.error('[mpfa] ✘ 抓取结果为空，保留现有 funds.json（本次积金局字段未刷新）');
      return -1;
    }
    const old = JSON.parse(fs.readFileSync(FUNDS, 'utf8'));
    const oldFunds = old.funds || [];
    const byId = new Map(oldFunds.map((x) => [String(x.id), x]));

    if (old.dataAsOf && r.dataAsOf && r.dataAsOf < old.dataAsOf) {
      console.log('[mpfa] 官网日期 ' + r.dataAsOf + ' 早于现有 ' + old.dataAsOf + '，跳过（避免倒退）');
      return 0;
    }

    let changed = 0, added = 0;
    const merged = r.funds.map((n) => {
      const o = byId.get(String(n.id));
      if (!o) { added++; return n; }
      const out = Object.assign({}, n);
      /* 保护净值相关字段 + 保留旧对象里独有的键（如 navStale） */
      PROTECT.forEach((k) => { if (k in o) out[k] = o[k]; });
      Object.keys(o).forEach((k) => { if (!(k in out)) out[k] = o[k]; });
      const keys = new Set([...Object.keys(o), ...Object.keys(out)]);
      for (const k of keys) {
        if (PROTECT.has(k)) continue;
        if (JSON.stringify(o[k]) !== JSON.stringify(out[k])) { changed++; break; }
      }
      return out;
    });

    /* 官网已下架的条目：保留旧记录，避免历史/持仓出现孤儿引用 */
    const newIds = new Set(r.funds.map((x) => String(x.id)));
    const dropped = oldFunds.filter((x) => !newIds.has(String(x.id)));
    dropped.forEach((x) => {
      console.log('[mpfa] 官网已无此条目，保留旧记录：' + x.id + ' ' + (x.fund || ''));
      merged.push(x);
    });

    /* 2026-11-13（第三方核验 P3/用户要求）：编码守卫。
       GitHub 站曾出现「萬全強制性公積金計劃」被写成 3 个 U+FFFD（本机抓取正常），
       属传输/解码偶发。这里双向兜底：
         ① 新抓到的字符串含 U+FFFD、旧值不含 → 用旧值（不让坏值落盘）；
         ② 旧值含 U+FFFD、新抓的干净 → 用新值（把已有的坏值治好）。 */
    const HASFFFD = /\uFFFD/;
    let fffdFixed = 0, fffdKept = 0;
    const strKeys = ['scheme', 'fund', 'trustee', 'type', 'subtype', 'fundBase', 'unit'];
    merged.forEach((n) => {
      const o = byId.get(String(n.id));
      strKeys.forEach((k) => {
        const nv = n[k];
        if (typeof nv !== 'string') return;
        const ov = o && typeof o[k] === 'string' ? o[k] : null;
        if (HASFFFD.test(nv) && ov && !HASFFFD.test(ov)) { n[k] = ov; fffdKept++; }
        else if (ov && HASFFFD.test(ov) && !HASFFFD.test(nv)) { fffdFixed++; }
      });
    });
    if (fffdFixed) console.log('[mpfa] 修复历史乱码字段 ' + fffdFixed + ' 处（旧值含 U+FFFD，已用官方新值覆盖）');
    if (fffdKept) console.log('[mpfa] 拦下本轮乱码取值 ' + fffdKept + ' 处（沿用上次正常值）');
    const stillBad = merged.filter((x) => strKeys.some((k) => typeof x[k] === 'string' && HASFFFD.test(x[k])));
    if (stillBad.length) console.log('[mpfa] ⚠ 仍有 ' + stillBad.length + ' 条含 U+FFFD（新旧值都坏，需人工看）：' + stillBad.slice(0, 5).map((x) => x.id).join(' '));

    const next = Object.assign({}, old, {
      updatedAt: Date.now(),
      dataAsOf: r.dataAsOf || old.dataAsOf || '',
      years: r.years || old.years,
      count: merged.length,
      unitRows: (r.units || []).length || old.unitRows,
      declaredTotal: r.declaredTotal || old.declaredTotal || null,
      /* navStat 由 navbuild 维护（含 sources 的 n/verified/cadence，首页友情链接要用），
         不能用 scrape() 里 attachNav 的简化版覆盖——形状不同会让友链显示 undefined。 */
      navStat: old.navStat || r.navStat || null,
      funds: merged,
    });

    console.log('[mpfa] 官网日期 ' + (r.dataAsOf || '-') + '（原 ' + (old.dataAsOf || '-') + '）'
      + '｜行数 ' + merged.length + '｜字段有变化 ' + changed + ' 只｜新增 ' + added + ' 只');

    if (changed === 0 && added === 0 && next.dataAsOf === old.dataAsOf) {
      console.log('[mpfa] 无变化，不写盘');
      return 0;
    }
    if (dry) { console.log('[mpfa] --dry：不写盘'); return 0; }

    /* 2026-11-13（第三方核验 P3-1）：把本轮抓到的官方资讯表**原样存档**。
       以前只有合并结果，没有可比快照，外部审计无法确认「规模/年化/风险」是否照抄官网。
       只在月份变化时存一份（data/mpfa-snapshot-YYYY-MM.json），不每天堆文件。 */
    try {
      const stamp = r.dataAsOf || old.dataAsOf || '';
      const snapPath = path.join(ROOT, 'data', 'mpfa-snapshot' + (stamp ? '-' + stamp.slice(0, 7) : '') + '.json');
      if (stamp && !fs.existsSync(snapPath)) {
        fs.writeFileSync(snapPath, JSON.stringify({
          fetchedAt: new Date().toISOString(),
          dataAsOf: stamp,
          source: 'https://mfp.mpfa.org.hk/tch/mpp_list.jsp',
          declaredTotal: r.declaredTotal || null,
          rows: r.funds,
        }));
        console.log('[mpfa] 已存档官方快照 ' + path.basename(snapPath) + '（' + r.funds.length + ' 行）');
      }
    } catch (e) { console.log('[mpfa] 快照存档失败（不影响主流程）：' + e.message); }

    fs.writeFileSync(FUNDS, JSON.stringify(next));
    console.log('[mpfa] 已写入 data/funds.json');
    return 0;   /* 成功（变化数已在上面的日志里） */
  }).finally(() => clearTimeout(watchdog));
}

main().then((rc) => finish(rc === -1 ? 1 : 0)).catch((e) => {
  console.error('[mpfa] 失败：' + e.message);
  finish(1);
});
