/**
 * 入境处预约系统探查（tools/probe-immd-booking.js）—— 2026-12-02
 * 目的：验证「有头浏览器能通过 Incapsula JS 挑战、从而同源调用配额接口」这一假设。
 *
 * 背景：无头模式打开 SPA 后主体空白；curl / curl_cffi 直连接口 403。
 * 本脚本用**有头** Chromium（不加 --headless），等挑战执行完，再在页面上下文里
 * 用 fetch 调同源接口（浏览器会自动带上挑战生成的 cookie）。
 *
 * 若成功：说明数据可正常获取（只是需要真实浏览器），即可写成日常抓取。
 * 若仍 403：说明是 IP/行为级封禁，非前端伪装可解，应转开放数据申请。
 *
 * 用法：node tools/probe-immd-booking.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9911;
const profile = path.join(os.tmpdir(), 'immd-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const proc = spawn(CHROME, [
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--window-size=900,700',
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank',
], { stdio: 'ignore', detached: false });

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
  if (!wsUrl) { console.log('CDP 连接失败（可能无桌面会话）'); proc.kill(); return; }

  const ws = new WebSocket(wsUrl);
  await new Promise((res) => ws.addEventListener('open', res, { once: true }));
  let id = 0;
  const pend = new Map();
  const netLog = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); return; }
    if (m.method === 'Network.responseReceived') {
      const u = m.params.response.url;
      if (/smartics2-services|ropbooking/i.test(u)) {
        netLog.push({ status: m.params.response.status, url: u.slice(0, 110) });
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

  const target = 'https://webapp.es2.immd.gov.hk/smartics2-client/ropbooking/zh-HK/menuPage';
  await send('Page.navigate', { url: target });
  await sleep(12000);   /* 给 Incapsula 挑战留时间 */

  const pageState = await ev(`(function(){
    return {
      title: document.title,
      cookies: document.cookie.slice(0, 200),
      bodyLen: (document.body.innerText || '').replace(/\\s+/g, ' ').trim().length,
      snippet: (document.body.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160)
    };
  })()`);

  console.log('=== 页面状态 ===');
  console.log(JSON.stringify(pageState, null, 1));
  console.log('');
  console.log('=== 网络请求（smartics2-services）===');
  if (!netLog.length) console.log('  无（SPA 可能未发起请求）');
  netLog.slice(0, 8).forEach((n) => console.log('  ', n.status, n.url));

  /* 同源调用接口：路径从 main bundle 反查得到（注意末尾斜杠），逐个试前缀组合 */
  const apiProbe = await ev(`(async function(){
    const paths = [
      '/smartics2-services/rop/requestAvailDate/',
      '/smartics2-services/ropbooking/rop/requestAvailDate/',
      '/smartics2-services/common-services/rop/requestAvailDate/'
    ];
    const out = [];
    for (const p of paths) {
      try {
        const r = await fetch(p, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lang: 'zh-HK' }),
          credentials: 'include'
        });
        const t = await r.text();
        out.push({ path: p, status: r.status, len: t.length, head: t.slice(0, 120).replace(/\s+/g, ' ') });
      } catch (e) {
        out.push({ path: p, error: String(e).slice(0, 80) });
      }
    }
    return out;
  })()`, true);

  console.log('');
  console.log('=== 同源接口调用 ===');
  console.log(JSON.stringify(apiProbe, null, 1));

  /* 截图留证 */
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot && shot.data) {
    fs.writeFileSync(path.join(__dirname, '..', 'tmp', 'immd-headed.png'), Buffer.from(shot.data, 'base64'));
    console.log('');
    console.log('截图已存 tmp/immd-headed.png');
  }

  try { proc.kill(); } catch (e) {}
  process.exit(0);
})().catch((e) => {
  console.error('FAIL', e.message);
  try { proc.kill(); } catch (x) {}
  process.exit(1);
});
