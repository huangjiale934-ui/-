const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9960 + Math.floor(Math.random() * 20);
const profile = path.join(os.tmpdir(), 'audit2-' + Date.now());
const OUT = path.join(__dirname, '..', 'tmp', 'audit');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  ['home', 'http://127.0.0.1:3999/home.html'],
  ['index', 'http://127.0.0.1:3999/index.html'],
  ['analysis', 'http://127.0.0.1:3999/analysis.html'],
  ['ranking', 'http://127.0.0.1:3999/ranking.html'],
];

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
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(String((m.params.exceptionDetails || {}).text || '').slice(0, 200));
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('console: ' + (m.params.args || []).map((a) => a.value || '').join(' ').slice(0, 160));
    }
  });
  const send = (method, params) => new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: String(r.exceptionDetails.text || '') };
    return r.result && r.result.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
  };

  await send('Page.enable');
  await send('Runtime.enable');

  for (const [tag, url] of PAGES) {
    errors.length = 0;
    await send('Page.navigate', { url });
    await sleep(5200);

    const scan = await evaluate([
      '(function(){',
      '  var body = document.body;',
      '  var txt = (body.textContent || "");',
      '  function count(re){ var m = txt.match(re); return m ? m.length : 0; }',
      '  var bad = [];',
      '  ["NaN","undefined","Infinity","null"].forEach(function(k){',
      '    var n = count(new RegExp("\\\\b" + k + "\\\\b", "g"));',
      '    if (n) bad.push(k + "×" + n);',
      '  });',
      '  return { badTokens: bad, textLen: txt.length,',
      '           rows: document.querySelectorAll("#dbBody tr, tbody tr").length,',
      '           tables: document.querySelectorAll("table").length };',
      '})()',
    ].join('\n'));
    console.log('=== ' + tag + ' ===');
    console.log(JSON.stringify(scan));
    console.log('errors: ' + JSON.stringify(errors.slice(0, 5)));
    await shot('scan-' + tag);
  }

  proc.kill();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); try { proc.kill(); } catch (x) {} process.exit(1); });
