#!/usr/bin/env node
/**
 * 页面体检取证（tools/audit-shots.js）—— 2026-12-01
 * ------------------------------------------------------------------
 * 用途：用真实 Chrome（CDP）打开页面，滚动到指定模块、派发真实鼠标/键盘事件，
 *      截图落盘到 tmp/audit/，并回传模块几何与文本，供人工核对。
 * 用法：node tools/audit-shots.js <url> [--mobile]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const URL0 = process.argv[2] || 'http://127.0.0.1:3999/home.html';
const MOBILE = process.argv.includes('--mobile');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9800 + Math.floor(Math.random() * 150);
const profile = path.join(os.tmpdir(), 'audit-' + Date.now());
const OUT = path.join(__dirname, '..', 'tmp', 'audit');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(OUT, { recursive: true });

const W = MOBILE ? 390 : 1440;
const H = MOBILE ? 844 : 950;

const proc = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
  '--window-size=' + W + ',' + H,
  'about:blank',
], { stdio: 'ignore' });

async function getWs() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
      const list = await r.json();
      const pg = list.find((t) => t.type === 'page');
      if (pg && pg.webSocketDebuggerUrl) return pg.webSocketDebuggerUrl;
    } catch (e) { /* not ready */ }
    await sleep(200);
  }
  throw new Error('chrome not ready');
}

(async () => {
  const ws = new WebSocket(await getWs());
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('ws error')), { once: true });
  });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) rej(new Error(JSON.stringify(m.error)));
      else res(m.result);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      events.push('console.error: ' + (m.params.args || []).map((a) => a.value || a.description || '').join(' ').slice(0, 200));
    } else if (m.method === 'Runtime.exceptionThrown') {
      events.push('pageerror: ' + String((m.params.exceptionDetails || {}).text || '').slice(0, 300));
    }
  });
  const send = (method, params) => new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('timeout ' + method)); } }, 30000);
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: W, height: H, deviceScaleFactor: 1, mobile: MOBILE,
  });

  await send('Page.navigate', { url: URL0 });
  await sleep(4500);

  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.text || '') };
    return r.result && r.result.value;
  };

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
    return name + '.png';
  };

  const report = {};
  const scrollTo = async (sel) => evaluate(`(function(){
    var el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    var r = el.getBoundingClientRect();
    window.scrollBy(0, r.top - 150);
    return { top: Math.round(r.top + window.scrollY), h: Math.round(r.height), w: Math.round(r.width) };
  })()`);

  /* ---------- 1. 首页顶部 ---------- */
  await evaluate('window.scrollTo(0,0)');
  await sleep(400);
  await shot('01-home-top');

  /* ---------- 2. 温度计 / 移民模块几何 ---------- */
  report.thermo = await scrollTo('#mkThermo');
  await sleep(700);
  report.thermoBox = await evaluate(`(function(){
    var p = document.querySelector('#mkThermo').closest('.mk-panel');
    var r = p.getBoundingClientRect();
    return { h: Math.round(r.height), w: Math.round(r.width), x: Math.round(r.left), y: Math.round(r.top) };
  })()`);
  await shot('02-thermo');

  report.imm = await scrollTo('#mkImm');
  await sleep(700);
  report.immBox = await evaluate(`(function(){
    var p = document.querySelector('#mkImm').closest('.mk-panel');
    var r = p.getBoundingClientRect();
    return { h: Math.round(r.height), w: Math.round(r.width), x: Math.round(r.left), y: Math.round(r.top) };
  })()`);
  report.immText = await evaluate(`(function(){
    var el = document.getElementById('mkImm');
    return el ? el.innerText.replace(/\\s+/g,' ').slice(0,600) : 'MISSING';
  })()`);
  report.immSvg = await evaluate(`(function(){
    var el = document.getElementById('mkImm');
    if (!el) return 'MISSING';
    return { gauge: el.querySelectorAll('svg.imm-gauge').length,
             bands: el.querySelectorAll('.imm-band').length,
             ticks: el.querySelectorAll('.imm-tick-t').length,
             hist: el.querySelectorAll('svg.imm-hist').length,
             pts: el.querySelectorAll('.imm-pt').length,
             cur: el.querySelectorAll('.imm-pt-cur').length,
             rows: el.querySelectorAll('.imm-row').length,
             val: (el.querySelector('.imm-val')||{}).textContent,
             level: (el.querySelector('.imm-level')||{}).textContent };
  })()`);
  await shot('03-immigration');

  /* ---------- 3. ⓘ 悬浮（真实 hover） ---------- */
  report.immTip = await evaluate(`(function(){
    var h3 = document.querySelector('.mk-imm-panel h3 .h3-tip');
    if (!h3) return 'NO_TIP';
    var r = h3.getBoundingClientRect();
    return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), tip: h3.getAttribute('data-tip') };
  })()`);
  if (report.immTip && report.immTip.x) {
    /* 先落到空白处，再移入目标——CDP 只在指针跨元素时派发 mouseover */
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 12, y: 300, buttons: 0 });
    await sleep(120);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: report.immTip.x, y: report.immTip.y, buttons: 0 });
    await sleep(700);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: report.immTip.x + 1, y: report.immTip.y + 1, buttons: 0 });
    await sleep(600);
    report.immTipVisible = await evaluate(`(function(){
      var tip = document.querySelector('.mpf-tip.show');
      return { shown: !!tip, text: tip ? (tip.textContent||'').slice(0,120) : null,
               w: tip ? Math.round(tip.getBoundingClientRect().width) : 0,
               h: tip ? Math.round(tip.getBoundingClientRect().height) : 0 };
    })()`);
    await shot('04-imm-tooltip');
  }

  /* ---------- 6. 空值/占位符扫描 ---------- */
  report.emptySlots = await evaluate(`(function(){
    var out = [];
    [].slice.call(document.querySelectorAll('.mk-slot')).forEach(function(s){
      if (!s.id) return;
      var t = (s.textContent || '').trim();   /* content-visibility:auto 会让屏外 innerText 为空 */
      if (s.querySelector('.sk') || t === '' || t === '—') out.push(s.id + ':' + (s.querySelector('.sk') ? 'skeleton' : (t || 'empty')));
    });
    return out;
  })()`);

  /* ---------- 4. 语言切换（真实点击） ---------- */
  report.langBefore = await evaluate(`(document.querySelector('.mk-imm-panel h3 span[data-i18n]')||{}).textContent`);
  const enBox = await evaluate(`(function(){
    var b = [].slice.call(document.querySelectorAll('button, a')).filter(function(x){ return x.textContent.trim() === 'EN'; })[0];
    if (!b) return null;
    var r = b.getBoundingClientRect(); return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2) };
  })()`);
  if (enBox) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: enBox.x, y: enBox.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: enBox.x, y: enBox.y, button: 'left', clickCount: 1 });
    await sleep(1200);
    report.langAfterEN = await evaluate(`(function(){
      var el = document.getElementById('mkImm');
      var h = document.querySelector('.mk-imm-panel h3 span[data-i18n]');
      return { title: h ? h.textContent : null, body: el ? el.innerText.replace(/\\s+/g,' ').slice(0,240) : null };
    })()`);
    await scrollTo('#mkImm');
    await sleep(500);
    await shot('05-imm-en');
    /* 切回简 */
    const cnBox = await evaluate(`(function(){
      var b = [].slice.call(document.querySelectorAll('button, a')).filter(function(x){ return x.textContent.trim() === '简'; })[0];
      if (!b) return null;
      var r = b.getBoundingClientRect(); return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2) };
    })()`);
    if (cnBox) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cnBox.x, y: cnBox.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cnBox.x, y: cnBox.y, button: 'left', clickCount: 1 });
      await sleep(900);
    }
  }

  /* ---------- 5. 全页模块清单与顺序 ---------- */
  report.modules = await evaluate(`(function(){
    return [].slice.call(document.querySelectorAll('.mk-panel')).map(function(p){
      var h = p.querySelector('h3 span[data-i18n]');
      var r = p.getBoundingClientRect();
      return { title: h ? h.textContent : (p.className||'').slice(0,30), y: Math.round(r.top + window.scrollY), h: Math.round(r.height) };
    });
  })()`);

  report.events = events.slice(0, 20);
  console.log(JSON.stringify(report, null, 1));

  await send('Browser.close').catch(() => {});
  try { proc.kill(); } catch (e) { /* ignore */ }
  process.exit(0);
})().catch((e) => {
  console.error('AUDIT FAIL', e.message);
  try { proc.kill(); } catch (x) { /* ignore */ }
  process.exit(1);
});
