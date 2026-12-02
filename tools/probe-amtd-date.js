/**
 * 测试 AMTD API 是否支持按日期回溯（tools/probe-amtd-date.js）
 * 背景：/api/price 只返回当日（date=26-11-26）。若支持 ?date= 参数即可批量补历史。
 * 用浏览器上下文 fetch（命令行直连 workers.dev 超时）。
 */
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9906;
const profile = path.join(os.tmpdir(), 'amtd3-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const proc = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
  '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' });

(async () => {
  let wsUrl = null;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
      const l = await r.json();
      const p = l.find((t) => t.type === 'page');
      if (p && p.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; }
    } catch (e) { /* retry */ }
    await sleep(250);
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
  const ev = async (expr, ap) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: !!ap });
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.text || '') };
    return r.result && r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://www.ooogroup.xyz/mpf_price.html' });
  await sleep(7000);

  const res = await ev(`(async function(){
    const base = 'https://oogroup-mpf-price-updater.ooogroupltd.workers.dev/api/price';
    const tries = [
      base + '?date=2025-10-14',
      base + '?date=20251014',
      base + '?d=2025-10-14',
      base + '?from=2025-10-01&to=2025-10-31',
      base + '/2025-10-14',
      base + '?history=1',
      base + '?all=1'
    ];
    const out = [];
    for (const u of tries) {
      try {
        const r = await fetch(u, { headers: { 'Accept': 'application/json' } });
        const t = await r.text();
        let date = null, n = null;
        try { const j = JSON.parse(t); date = j.date; n = (j.list||[]).length; } catch(e) {}
        out.push({ u: u.replace(base, ''), status: r.status, len: t.length, date: date, n: n });
      } catch (e) {
        out.push({ u: u.replace(base, ''), error: String(e).slice(0, 60) });
      }
    }
    return out;
  })()`, true);

  console.log('=== 参数探测 ===');
  (res || []).forEach((r) => console.log('  ' + JSON.stringify(r)));

  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
