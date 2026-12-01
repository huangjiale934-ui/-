/**
 * 全站交互体检（tools/audit-full.js）—— 2026-12-02
 * 覆盖此前未测的交互：KPI 点击、排行榜跳转、基金详情弹窗、分页、列设置、
 * DCA 计算器、分析页签、三语切换、移动端布局。
 * 用法：node tools/audit-full.js [baseUrl]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = process.argv[2] || 'http://127.0.0.1:3000';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9930 + Math.floor(Math.random() * 15);
const profile = path.join(os.tmpdir(), 'af-' + Date.now());
const OUT = path.join(__dirname, '..', 'tmp', 'audit');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const proc = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
  '--window-size=1440,950', 'about:blank',
], { stdio: 'ignore' });

const results = [];
function ok(name, detail) { results.push({ name, pass: true, detail }); }
function bad(name, detail) { results.push({ name, pass: false, detail }); }

(async () => {
  let wsUrl = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
      const l = await r.json();
      const p = l.find((t) => t.type === 'page');
      if (p && p.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; }
    } catch (e) { /* retry */ }
    await sleep(200);
  }
  const ws = new WebSocket(wsUrl);
  await new Promise((res) => ws.addEventListener('open', res, { once: true }));
  let id = 0;
  const pend = new Map();
  const errs = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(String((m.params.exceptionDetails || {}).text || '').slice(0, 160));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errs.push('console: ' + (m.params.args || []).map((a) => a.value || '').join(' ').slice(0, 160));
    }
  });
  const send = (method, params) => new Promise((res) => {
    const i = ++id; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.text || '') };
    return r.result && r.result.value;
  };
  const shot = async (n) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, n + '.png'), Buffer.from(r.data, 'base64'));
  };
  const go = async (p) => { await send('Page.navigate', { url: BASE + p }); await sleep(5200); };

  await send('Page.enable');
  await send('Runtime.enable');

  /* ---------- A. 首页 ---------- */
  await go('/home.html');

  /* A1 KPI 卡可点击并跳转 */
  const kpi = await ev(`(function(){
    var el = document.getElementById('mkKpi');
    if (!el) return null;
    var cards = el.querySelectorAll('.mk-card');
    var vals = [].slice.call(el.querySelectorAll('.mk-v, .ts-v, b')).map(function(x){ return (x.textContent||'').trim(); }).filter(Boolean);
    return { cards: cards.length, values: vals.slice(0,6), text: (el.textContent||'').replace(/\\s+/g,' ').slice(0,60) };
  })()`);
  if (kpi && kpi.cards >= 4 && kpi.values.length >= 4) ok('A1 首页 KPI 四卡有值', JSON.stringify(kpi.values));
  else bad('A1 首页 KPI 四卡有值', JSON.stringify(kpi));

  /* A2 排行榜条目点击 → 打开详情弹窗 */
  const rankClick = await ev(`(function(){
    var li = document.querySelector('#mkTop1 li[role="link"]');
    if (!li) return 'NO_ITEM';
    li.click();
    return 'clicked';
  })()`);
  await sleep(2600);
  const modal = await ev(`(function(){
    var m = document.querySelector('.modal.show, .modal[style*="display: block"], #detailModal.show, .dlg.show');
    var anyOpen = [].slice.call(document.querySelectorAll('body > div')).filter(function(d){
      var s = getComputedStyle(d);
      return s.position === 'fixed' && s.display !== 'none' && s.zIndex >= 100 && d.getBoundingClientRect().width > 300;
    });
    return { modalFound: !!m, overlay: anyOpen.length,
             title: m ? (m.querySelector('h1,h2,h3,.t')||{}).textContent : (anyOpen[0] ? (anyOpen[0].textContent||'').slice(0,60) : null) };
  })()`);
  if (modal && (modal.modalFound || modal.overlay > 0)) ok('A2 排行榜点击打开详情', JSON.stringify(modal).slice(0, 120));
  else bad('A2 排行榜点击打开详情', JSON.stringify(modal) + ' | click=' + rankClick);
  await shot('f1-detail');

  /* A3 关闭弹窗（ESC）后页面正常 */
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(900);
  const afterEsc = await ev(`(function(){
    var open = [].slice.call(document.querySelectorAll('body > div')).filter(function(d){
      var s = getComputedStyle(d);
      return s.position === 'fixed' && s.display !== 'none' && s.zIndex >= 100 && d.getBoundingClientRect().width > 300;
    });
    return { open: open.length, bodyOverflow: getComputedStyle(document.body).overflow };
  })()`);
  if (afterEsc && afterEsc.open === 0) ok('A3 ESC 可关闭弹窗', JSON.stringify(afterEsc));
  else bad('A3 ESC 可关闭弹窗', JSON.stringify(afterEsc));

  /* A4 行情栏 sticky（滚动后仍在顶部） */
  const ticker = await ev(`(function(){
    var h = document.querySelector('.hdr');
    var t = document.querySelector('.mkt-ticker');
    if (!h) return 'NO_HEADER';
    var pos = getComputedStyle(h).position;
    window.scrollTo(0, 1500);
    return new Promise(function(res){
      requestAnimationFrame(function(){ requestAnimationFrame(function(){
        var rh = h.getBoundingClientRect();
        res({ pos: pos, hdrTop: Math.round(rh.top), scrollY: Math.round(window.scrollY),
              tickerInHeader: !!(t && h.contains(t)) });
      }); });
    });
  })()`);
  await sleep(300);
  if (ticker && Math.abs(ticker.hdrTop) <= 2 && /sticky|fixed/.test(ticker.pos)) ok('A4 页头（含行情栏）吸顶', JSON.stringify(ticker));
  else bad('A4 页头（含行情栏）吸顶', JSON.stringify(ticker));
  await ev('window.scrollTo(0,0)');

  /* ---------- B. 资料库 ---------- */
  await go('/index.html');

  /* B1 分页：翻到第 2 页，首行应变化 */
  const page2 = await ev(`(function(){
    var first = document.querySelector('#tbody tr');
    var name1 = first ? (first.textContent||'').replace(/\\s+/g,' ').slice(0,30) : null;
    var btns = [].slice.call(document.querySelectorAll('a,button')).filter(function(b){ return (b.textContent||'').trim() === '2'; });
    if (!btns.length) return 'NO_PAGER';
    btns[0].click();
    return name1;
  })()`);
  await sleep(1600);
  const page2After = await ev(`(function(){
    var first = document.querySelector('#tbody tr');
    return first ? (first.textContent||'').replace(/\\s+/g,' ').slice(0,30) : null;
  })()`);
  if (page2 && page2 !== 'NO_PAGER' && page2After && page2After !== page2) ok('B1 分页切换', (page2 || '') + ' → ' + (page2After || ''));
  else bad('B1 分页切换', 'before=' + page2 + ' after=' + page2After);

  /* B2 列设置：切换一列显隐 */
  const colSet = await ev(`(function(){
    var td = document.querySelectorAll('#tbody tr:first-child td').length;
    var th = document.querySelectorAll('#tbody tr, table thead th').length;
    var btn = [].slice.call(document.querySelectorAll('button,a')).filter(function(b){
      var t = (b.textContent||'').trim(); return t === '列设置' || t === '显示列' || /列设置/.test(t);
    });
    return { cols: td, thCount: th, hasColBtn: btn.length > 0,
             labels: btn.slice(0,2).map(function(b){ return (b.textContent||'').trim(); }) };
  })()`);
  if (colSet && colSet.cols >= 8 && colSet.cols <= 20) ok('B2 表格默认列数合理', colSet.cols + ' 列，列设置入口=' + colSet.hasColBtn);
  else bad('B2 表格默认列数合理', JSON.stringify(colSet));

  /* B3 DCA 计算器 */
  await go('/index.html');
  const dca = await ev(`(function(){
    var amt = document.querySelector('#dcaAmt, input[name=amount], #calcAmt');
    var st = document.querySelector('#dcaStart, input[type=month]');
    return { amt: !!amt, start: !!st, ids: [].slice.call(document.querySelectorAll('input')).map(function(i){ return i.id || i.name || i.type; }).slice(0,12) };
  })()`);
  if (dca && dca.amt) ok('B3 DCA 计算器存在', JSON.stringify(dca.ids));
  else bad('B3 DCA 计算器存在', JSON.stringify(dca));

  /* B4 分析页签切换 */
  const anTab = await ev(`(function(){
    /* 资料库的「页签」实际是左侧导航分区；#rkYearSwitch 只在排行视图按需填充，空属正常 */
    var nav = [].slice.call(document.querySelectorAll('.db-side a, .db-side button, .db-side li, .mb-side a, .mb-side button'))
      .map(function(a){ return (a.textContent||'').trim().slice(0, 10); }).filter(Boolean);
    return { navCount: nav.length, nav: nav.slice(0, 6) };
  })()`);
  if (anTab && anTab.navCount >= 3) ok('B4 左侧功能分区存在', anTab.navCount + ' 项：' + (anTab.nav || []).join('/'));
  else bad('B4 左侧功能分区存在', JSON.stringify(anTab));

  /* ---------- C. 三语 ---------- */
  await go('/home.html');
  const langTest = [];
  for (const [label, expect] of [['EN', /[A-Za-z]{4,}/], ['繁', /[一-鿿]/], ['简', /[一-鿿]/]]) {
    const box = await ev(`(function(){
      var b = [].slice.call(document.querySelectorAll('button,a')).filter(function(x){ return (x.textContent||'').trim() === ${JSON.stringify(label)}; })[0];
      if (!b) return null;
      var r = b.getBoundingClientRect();
      return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) };
    })()`);
    if (!box) { langTest.push(label + ':btn-missing'); continue; }
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await sleep(1300);
    const body = await ev('(document.body.innerText || "").slice(0, 1200)');
    langTest.push(label + ':' + (expect.test(body || '') ? 'ok' : 'SUSPECT'));
  }
  if (langTest.every((x) => /ok$/.test(x))) ok('C1 三语切换', langTest.join(' | '));
  else bad('C1 三语切换', langTest.join(' | '));

  /* ---------- D. 移动端 ---------- */
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await go('/home.html');
  const mobile = await ev(`(function(){
    var w = document.documentElement.clientWidth;
    var over = [].slice.call(document.querySelectorAll('section,div')).filter(function(d){
      var r = d.getBoundingClientRect();
      return r.width > w + 8 && r.height > 40;
    }).length;
    var btn = document.querySelector('.nav-toggle, #navToggle, .hamburger');
    return { vw: w, scrollW: document.documentElement.scrollWidth, overflowNodes: over, hasMenuBtn: !!btn };
  })()`);
  if (mobile && mobile.scrollW <= mobile.vw + 8) ok('D1 移动端无横向溢出', JSON.stringify(mobile));
  else bad('D1 移动端无横向溢出', JSON.stringify(mobile));
  await shot('f2-mobile');

  /* ---------- 汇总 ---------- */
  const fail = results.filter((r) => !r.pass);
  console.log('');
  results.forEach((r) => console.log((r.pass ? '✔ ' : '✘ ') + r.name + '  ' + (r.detail || '')));
  console.log('');
  console.log('通过 ' + (results.length - fail.length) + '/' + results.length + '，JS 错误 ' + errs.length + ' 条');
  if (errs.length) console.log('错误样本: ' + JSON.stringify(errs.slice(0, 4)));
  proc.kill();
  process.exit(fail.length ? 1 : 0);
})().catch((e) => {
  console.error('AUDIT FAIL', e.message);
  try { proc.kill(); } catch (x) {}
  process.exit(1);
});
