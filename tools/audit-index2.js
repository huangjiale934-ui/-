const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9990 + Math.floor(Math.random() * 9);
const profile = path.join(os.tmpdir(), 'audit4-' + Date.now());
const OUT = path.join(__dirname, '..', 'tmp', 'audit');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const proc = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
  '--window-size=1440,950', 'about:blank',
], { stdio: 'ignore' });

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
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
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
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:3999/index.html' });
  await sleep(5500);

  const out = {};

  /* 1) 主表行数（#tbody）+ 总行数 */
  out.mainRows0 = await ev('document.querySelectorAll("#tbody tr").length');
  out.allRows0 = await ev('document.querySelectorAll("tbody tr").length');
  out.pageLabel0 = await ev('(function(){var e=document.querySelector(".pager,.pagination,.pg");return e?(e.textContent||"").replace(/\\s+/g," ").trim().slice(0,60):null})()');

  /* 2) 搜索：DOM 派发 input + Enter（debounce 后取值） */
  out.search = await ev(`(function(){
    var k = document.getElementById('kw');
    if (!k) return 'NO_KW';
    k.focus();
    k.value = '海通';
    k.dispatchEvent(new Event('input', { bubbles: true }));
    return 'dispatched';
  })()`);
  await sleep(1400);
  out.mainRowsSearch = await ev('document.querySelectorAll("#tbody tr").length');
  out.searchFirst = await ev('(function(){var t=document.querySelector("#tbody tr");return t?(t.textContent||"").replace(/\\s+/g," ").trim().slice(0,80):null})()');
  out.searchAllHit = await ev(`(function(){
    var rows = [].slice.call(document.querySelectorAll('#tbody tr'));
    var hit = rows.filter(function(r){ return /海通/.test(r.textContent||''); }).length;
    return { rows: rows.length, hit: hit };
  })()`);
  await shot('idx-search2');

  /* 3) 清空搜索 */
  await ev(`(function(){ var k=document.getElementById('kw'); k.value=''; k.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()`);
  await sleep(1400);
  out.mainRowsClear = await ev('document.querySelectorAll("#tbody tr").length');

  /* 4) 对比：勾 #tbody 前两只（data-cmp） */
  out.cmpBefore = await ev('(function(){ return { cmpx: (window.CMPX||[]).length, checked: document.querySelectorAll("#tbody input[data-cmp]:checked").length }; })()');
  out.cmpClick = await ev(`(function(){
    var cbs = [].slice.call(document.querySelectorAll('#tbody input[data-cmp]'));
    if (cbs.length < 2) return 'LESS_THAN_2';
    cbs[0].click(); cbs[1].click();
    return cbs.length;
  })()`);
  await sleep(1600);
  out.cmpAfter = await ev(`(function(){
    var bar = document.querySelector('#cmpBar, .cmp-bar, .cmpbar, #cmpbar');
    return {
      cmpx: (window.CMPX || []).length,
      checked: document.querySelectorAll('#tbody input[data-cmp]:checked').length,
      barText: bar ? (bar.textContent||'').replace(/\\s+/g,' ').trim().slice(0,100) : null,
      chartSvgs: document.querySelectorAll('#dbChart svg, .db-chart svg, #cmpChart svg').length
    };
  })()`);
  await shot('idx-compare2');

  /* 5) 清理 */
  await ev(`(function(){
    var cbs = [].slice.call(document.querySelectorAll('#tbody input[data-cmp]:checked'));
    cbs.forEach(function(c){ c.click(); });
    return cbs.length;
  })()`);
  await sleep(600);
  out.cmpCleared = await ev('(window.CMPX||[]).length');

  console.log(JSON.stringify(out, null, 1));
  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
