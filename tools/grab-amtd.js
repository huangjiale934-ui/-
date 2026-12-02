/**
 * AMTD API 响应抓取（tools/grab-amtd.js）—— 2026-12-02
 * 命令行直连 workers.dev 超时（DNS/网络差异），但浏览器内可达。
 * 本脚本用 CDP 监听 Network，取 /api/price 的响应体并落盘。
 * 用法：node tools/grab-amtd.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9907;
const profile = path.join(os.tmpdir(), 'amtd2-' + Date.now());
const OUT = path.join(__dirname, '..', 'tmp', 'amtd-price.json');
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
  const hits = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); return; }
    if (m.method === 'Network.responseReceived') {
      const u = m.params.response.url;
      if (/api\/price|\.json(\?|$)/i.test(u)) {
        hits.push({ rid: m.params.requestId, url: u, status: m.params.response.status });
      }
    }
  });
  const send = (method, params) => new Promise((res) => {
    const i = ++id; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });

  await send('Page.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: 'http://www.ooogroup.xyz/mpf_price.html' });
  await sleep(10000);

  console.log('命中 ' + hits.length + ' 个数据请求');
  for (const h of hits) {
    const r = await send('Network.getResponseBody', { requestId: h.rid });
    const body = (r && r.body) || '';
    console.log('  ' + h.status + ' ' + h.url.slice(0, 80) + ' → ' + body.length + ' 字节');
    if (body.length > 200) {
      fs.writeFileSync(OUT, body);
      console.log('    已存 ' + OUT);
      console.log('    前 300 字：' + body.slice(0, 300).replace(/\s+/g, ' '));
    }
  }

  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
