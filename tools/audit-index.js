const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9970 + Math.floor(Math.random() * 15);
const profile = path.join(os.tmpdir(), 'audit3-' + Date.now());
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
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.text || '') };
    return r.result && r.result.value;
  };
  const clickAt = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const boxOf = async (sel, idx) => evaluate(
    '(function(){ var els = document.querySelectorAll(' + JSON.stringify(sel) + ');'
    + ' var e = els[' + (idx || 0) + ']; if (!e) return null;'
    + ' var r = e.getBoundingClientRect();'
    + ' return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), w: Math.round(r.width) }; })()'
  );
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:3999/index.html' });
  await sleep(5500);

  const report = {};

  /* --- 1. 初始行数 --- */
  report.rows0 = await evaluate('document.querySelectorAll("#dbBody tr").length || document.querySelectorAll("tbody tr").length');
  report.first0 = await evaluate('(function(){var t=document.querySelector("#dbBody tr")||document.querySelector("tbody tr");return t?(t.textContent||"").replace(/\\s+/g," ").trim().slice(0,100):null})()');

  /* --- 2. 搜索 --- */
  const kw = await boxOf('#kw');
  if (kw) {
    await clickAt(kw.x, kw.y);
    await send('Input.insertText', { text: '海通' });
    await sleep(1100);
    report.searchRows = await evaluate('document.querySelectorAll("#dbBody tr").length || document.querySelectorAll("tbody tr").length');
    report.searchFirst = await evaluate('(function(){var t=document.querySelector("#dbBody tr")||document.querySelector("tbody tr");return t?(t.textContent||"").replace(/\\s+/g," ").trim().slice(0,90):null})()');
    await shot('idx-search');
    /* 清空：全选删除 */
    await evaluate('(function(){var k=document.getElementById("kw");k.value="";k.dispatchEvent(new Event("input",{bubbles:true}));return 1})()');
    await sleep(900);
    report.rowsAfterClear = await evaluate('document.querySelectorAll("#dbBody tr").length || document.querySelectorAll("tbody tr").length');
  }

  /* --- 3. 排序三态：点「单位资产净值」表头 --- */
  const thBox = await evaluate(
    '(function(){ var ths = [].slice.call(document.querySelectorAll("th"));'
    + ' var t = ths.filter(function(x){ return /单位资产净值/.test(x.textContent||""); })[0];'
    + ' if (!t) return null; t.scrollIntoView({block:"center"});'
    + ' var r = t.getBoundingClientRect();'
    + ' return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }; })()'
  );
  report.sortStates = [];
  if (thBox) {
    for (let k = 0; k < 4; k++) {
      await clickAt(thBox.x, thBox.y);
      await sleep(800);
      const s = await evaluate(
        '(function(){ var t = document.querySelector("#dbBody tr")||document.querySelector("tbody tr");'
        + ' var th = [].slice.call(document.querySelectorAll("th")).filter(function(x){return /单位资产净值/.test(x.textContent||"")})[0];'
        + ' return { cls: th ? th.className : null, arrow: th ? (th.getAttribute("aria-sort")||"") : "",'
        + ' first: t ? (t.textContent||"").replace(/\\s+/g," ").trim().slice(0,70) : null }; })()'
      );
      report.sortStates.push(s);
      if (k === 0) await shot('idx-sort-desc');
    }
  }

  /* --- 4. 勾选对比 --- */
  const chk = await evaluate(
    '(function(){ var cbs = [].slice.call(document.querySelectorAll("input[type=checkbox]"));'
    + ' var vis = cbs.filter(function(c){ var r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top > 0 && r.top < 900; });'
    + ' if (vis.length < 2) return null;'
    + ' return vis.slice(0,2).map(function(c){ var r = c.getBoundingClientRect();'
    + ' return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2) }; }); })()'
  );
  if (chk && chk.length >= 2) {
    for (const c of chk) { await clickAt(c.x, c.y); await sleep(500); }
    await sleep(1200);
    report.cmp = await evaluate(
      '(function(){ var bar = document.querySelector("#cmpBar, .cmp-bar, .cmpbar");'
      + ' var svgs = document.querySelectorAll("#dbChart svg, .db-chart svg");'
      + ' return { checked: document.querySelectorAll("input[type=checkbox]:checked").length,'
      + ' barVisible: bar ? (bar.offsetHeight > 0) : false,'
      + ' barText: bar ? (bar.textContent||"").replace(/\\s+/g," ").trim().slice(0,90) : null,'
      + ' charts: svgs.length }; })()'
    );
    await shot('idx-compare');
    /* 清理：取消勾选 */
    for (const c of chk) { await clickAt(c.x, c.y); await sleep(300); }
  }

  console.log(JSON.stringify(report, null, 1));
  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
