const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9995 + Math.floor(Math.random() * 4);
const profile = path.join(os.tmpdir(), 'audit5-' + Date.now());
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

  const state = () => ev(`(function(){
    var bar = document.getElementById('cmp');
    return {
      cmpx: window.CMPX ? window.CMPX.ids().length : -1,
      ids: window.CMPX ? window.CMPX.ids().slice(0, 4) : [],
      checked: document.querySelectorAll('#tbody input[data-cmp]:checked').length,
      barShown: bar ? bar.classList.contains('show') : false,
      barItems: document.querySelectorAll('#cmpList .cmp-item').length,
      barN: (document.getElementById('cmpN') || {}).textContent || null
    };
  })()`);

  out.before = await state();

  /* 第一次勾选：点当前第 0 个未勾选 */
  await ev(`(function(){
    var c = document.querySelector('#tbody input[data-cmp]:not(:checked)');
    if (c) c.click();
    return !!c;
  })()`);
  await sleep(700);
  out.after1 = await state();

  /* 第二次勾选：重新查询（首次勾选可能触发重渲染） */
  await ev(`(function(){
    var c = document.querySelector('#tbody input[data-cmp]:not(:checked)');
    if (c) c.click();
    return !!c;
  })()`);
  await sleep(1200);
  out.after2 = await state();
  await shot('idx-cmp-2');

  /* 清空（走站点的统一清空入口） */
  await ev('window.clearCmp ? window.clearCmp() : 0');
  await sleep(800);
  out.cleared = await state();

  console.log(JSON.stringify(out, null, 1));
  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
