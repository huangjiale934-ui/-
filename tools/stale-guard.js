#!/usr/bin/env node
/**
 * 数据陈旧闸门（2026-12-10）
 * ============================================================
 * 为什么要有它：积金局月度表停在 2026-09-30 挂了两个月，基金列表停在 11-26，
 * 两次都是脚本静默退出、流水线当作成功，没有任何人收到提示。
 * 这条闸门不修数据源，只做一件事——把「停了多久」变成可见的数字并退出非零，
 * 让 daily.sh / deploy.yml 的 `|| echo` 和告警邮件真正响起来。
 *
 * 阈值可用环境变量覆盖：STALE_LIST_DAYS / STALE_MONTHLY_DAYS
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const now = Date.now();
const day = 86400000;

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

const checks = [];

/* 1) 積金局基金列表（mpfa-ffs.json → updatedAt） */
(function () {
  const j = readJson(path.join(DATA, 'mpfa-ffs.json'));
  const limit = Number(process.env.STALE_LIST_DAYS || 7);
  if (!j || !j.updatedAt) { checks.push({ name: '積金局基金列表', age: null, limit, bad: true, note: '文件缺失或无 updatedAt' }); return; }
  const t = Date.parse(j.updatedAt);
  const age = Math.round((now - t) / day);
  checks.push({ name: '積金局基金列表', age, limit, bad: age > limit, note: j.updatedAt });
})();

/* 2) 積金局月度統計（mpfa-monthly.json → asOf） */
(function () {
  const j = readJson(path.join(DATA, 'mpfa-monthly.json'));
  const limit = Number(process.env.STALE_MONTHLY_DAYS || 45);
  if (!j || !j.asOf) { checks.push({ name: '積金局月度統計', age: null, limit, bad: true, note: '文件缺失或无 asOf' }); return; }
  const t = Date.parse(j.asOf);
  const age = Math.round((now - t) / day);
  checks.push({ name: '積金局月度統計', age, limit, bad: age > limit, note: 'asOf ' + j.asOf });
})();

/* 3) 持倉最舊一期（holdings.json 的 asOf 众数不查，只查有没有停在 6 个月前的条目） */
(function () {
  const j = readJson(path.join(DATA, 'holdings.json'));
  if (!j || !j.funds) return;
  const cutoff = new Date(now - 210 * day).toISOString().slice(0, 10);
  let old = 0;
  Object.keys(j.funds).forEach((k) => {
    const a = j.funds[k].asOf || '';
    if (a && a < cutoff) old++;
  });
  checks.push({ name: '持倉超過 210 天未更新', age: old, limit: 0, bad: old > 0, note: old ? old + ' 只' : '无' });
})();

let bad = 0;
checks.forEach((c) => {
  const flag = c.bad ? '✘' : '✔';
  if (c.bad) bad++;
  console.log(' ' + flag + ' ' + c.name + '｜' + (c.age == null ? '无数据' : c.age + (c.name.indexOf('持倉') >= 0 ? ' 只' : ' 天')) +
    '｜阈值 ' + c.limit + '｜' + c.note);
});

if (bad) {
  console.log('[stale] ' + bad + ' 项超期：数据管线可能静默停摆，请查看对应脚本日志');
}
process.exit(bad ? 1 : 0);
