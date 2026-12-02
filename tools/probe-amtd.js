/**
 * AMTD（oOo Group）价格接口探查（tools/probe-amtd.js）—— 2026-12-02
 * 目的：该站是 SPA（/locales/hk/mpf_price），页面只显示「最新基金價格」一天，
 * 要找历史必须拿到它背后的数据接口。本脚本拦截所有 XHR/fetch，打印真实端点。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9908;
const profile = path.join(os.tmpdir(), 'amtd-' + Date.now());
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
  const reqs = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); return; }
    if (m.method === 'Network.requestWillBeSent') {
      const u = m.params.request.url;
      const t = m.params.request.method;
      if (!/\.(png|jpg|jpeg|gif|svg|woff2?|css)(\?|$)/i.test(u)) {
        reqs.push({ m: t, u: u.slice(0, 150), type: m.params.type });
      }
    }
  });
  const send = (method, params) => new Promise((res) => {
    const i = ++id; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  const ev = async (expr, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.text || '') };
    return r.result && r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: 'http://www.ooogroup.xyz/mpf_price.html' });
  await sleep(9000);

  console.log('=== 网络请求（非静态资源）===');
  reqs.forEach((r) => console.log('  [' + r.type + '] ' + r.m + ' ' + r.u));

  /* 页面里的表格结构：确认能否直接解析出来 */
  const table = await ev(`(function(){
    var t = document.querySelector('table');
    if (!t) return { tables: 0 };
    var rows = [].slice.call(t.querySelectorAll('tr')).slice(0, 6).map(function(tr){
      return [].slice.call(tr.querySelectorAll('td,th')).map(function(c){ return (c.textContent||'').trim().slice(0, 26); });
    });
    return { tables: document.querySelectorAll('table').length, rows: rows };
  })()`);
  console.log('');
  console.log('=== 表格结构 ===');
  console.log(JSON.stringify(table, null, 1));

  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
