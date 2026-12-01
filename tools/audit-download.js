const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9965;
const profile = path.join(os.tmpdir(), 'dl-' + Date.now());
const DL = path.join(__dirname, '..', 'tmp', 'dl');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(DL, { recursive: true, force: true });
fs.mkdirSync(DL, { recursive: true });

const proc = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu',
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
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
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

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });

  await send('Page.navigate', { url: 'http://127.0.0.1:3999/index.html' });
  await sleep(5500);

  const btn = await ev(`(function(){
    var b = document.getElementById('idxExport');
    if (!b) return null;
    b.scrollIntoView({ block: 'center' });
    var r = b.getBoundingClientRect();
    return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), text: b.textContent.trim() };
  })()`);
  if (!btn) { console.log(JSON.stringify({ error: 'EXPORT_BTN_MISSING' })); proc.kill(); process.exit(1); }

  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });

  /* 等文件落地（最多 25s） */
  let files = [];
  for (let i = 0; i < 50; i++) {
    await sleep(500);
    files = fs.readdirSync(DL).filter((f) => !f.endsWith('.crdownload'));
    if (files.length) break;
  }

  const info = files.map((f) => {
    const st = fs.statSync(path.join(DL, f));
    return { name: f, bytes: st.size };
  });

  console.log(JSON.stringify({ buttonText: btn.text, downloads: info }, null, 1));
  proc.kill();
  process.exit(info.length ? 0 : 1);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
