/* 公共数据层与工具函数 —— 广州精研数据有限公司 */

const API = '/api/funds';
const REFRESH_API = '/api/refresh?force=1';

let DATA = { funds: [], years: [], updatedAt: 0, source: '', count: 0 };

/* ======================= 多语言助手（i18n.js 先于本文件加载） =======================
 * key 为简体原文；缺 key 自动回退原文，绝不空白。
 * 含 {x} 占位符的长句用 TQ()，避免把一句话拆成十几个碎片键。
 */
const TT = (k, f) => (typeof window.t === 'function' ? window.t(k, f) : (f != null ? f : k));
const TQ = (k, map) => {
  let out = TT(k);
  Object.keys(map || {}).forEach((x) => { out = out.split('{' + x + '}').join(String(map[x])); });
  return out;
};

/* ======================= 刷新钩子（2026-11-04，第三十六轮） =======================
 * 背景：资料库 / 榜单 / 对比三个板块各有自己的重绘入口，以前共用一个 window.__onRefresh，
 * 谁后赋值谁生效；后赋值者又在初始化时就把「上一个」捕获成局部变量，若此时前者尚未赋值，
 * 整条链就断了 —— 直接后果是英文名表异步到货后基金表不重绘（切到 EN 后表内仍是中文名）。
 * 改为注册表：所有钩子按注册顺序全部执行，单个模块异常不影响其余模块。 */
window.__refreshHooks = window.__refreshHooks || [];
window.addRefreshHook = function (fn) {
  if (typeof fn === 'function' && window.__refreshHooks.indexOf(fn) < 0) window.__refreshHooks.push(fn);
};
window.__onRefresh = function () {
  window.__refreshHooks.forEach(function (f) { try { f(); } catch (e) { console.warn('[refresh]', e); } });
};

/* ======================= 风险级别配色（全站统一） =======================
 * 1 级（最低风险）→ 7 级（最高风险），7 个色相区分明显的固定色，
 * 不再用相邻级别过于接近的渐变，确保小屏与色弱用户也能分辨。
 * 仅为风险示意，与涨跌红绿无关。
 */
const MPF_RISK = {
  labels: ['低风险', '低至中风险', '中低风险', '中风险', '中高风险', '高风险', '最高风险'],
  /* 2026-10-22（领导定）：7 级风险改用「蓝色由浅至深」，不再用绿→黄色相；
     风险不是涨跌，避免与「涨红跌绿」混淆，也让全站少两种颜色。 */
  /* 2026-10-29（5.0）：再加深一档，并与 style.css 的 .risk.rN 保持同一组色值 */
  colors: ['#cfe4f5', '#a9cdec', '#7fb2de', '#559ad1', '#2e7fc0', '#1466ac', '#084e8c'],
  color(lv) {
    const i = Math.max(1, Math.min(7, Math.round(lv || 0)));
    return this.colors[i - 1];
  },
  label(lv) { return TT(this.labels[Math.max(1, Math.min(7, Math.round(lv || 0))) - 1]); },
  /** 风险级别来源提示（表格徽标 / 冠军卡统一使用）：明确由积金局评定，避免被误认为本平台判定 */
  tip(lv) { return TQ('由积金局评定：风险级别 {n} 级（1 级最低、7 级最高）', { n: lv }); },
  /** 2026-10-29：风险级别为 n.a. 时的说明（积金局按近三年价格波幅评定，成立不足三年通常未获评级） */
  naTip() { return TT('积金局按基金近三年价格波幅评定风险级别；该基金成立不足三年，官方尚未提供评级，故显示 n.a.（并非本站缺少数据）。'); },
  /** 7 级风险说明小图例（口径说明区用） */
  legendHTML() {
    let h = '<div class="risk-mini"><b>' + TT('风险级别说明（1–7 级）：') + '</b><ul class="rlm-list">';
    for (let lv = 1; lv <= 7; lv++) {
      h += '<li><i style="background:' + this.color(lv) + '"></i>' + lv + ' ' + this.label(lv) + '</li>';
    }
    h += '</ul><p class="rlm-note">' + TT('风险级别由积金局按基金过往波幅评定，1 级最低、7 级最高；色块由浅至深仅表示级别高低，与涨跌无关。') + '</p></div>';
    return h;
  },
};
window.MPF_RISK = MPF_RISK;

/* ======================= 数据缓存层（提升回访与页面切换速度） =======================
 * 策略：stale-while-revalidate
 *   - 命中缓存（10 分钟内）→ 直接返回，零网络等待
 *   - 缓存已过期 → 先立即返回旧数据让页面马上可交互，同时后台静默刷新
 *   - 无缓存 → 正常请求
 * 缓存放在 sessionStorage（关闭标签页即清），不写入用户设备长期存储。
 */
const CACHE_TTL = 10 * 60 * 1000;

/* 数据缓存（2026-10-11 升级）：由 sessionStorage（仅当前标签页有效，新开标签=全量重下）
 * 改为 localStorage（跨标签 / 跨会话）。过期数据仍然「先上屏、后台静默刷新」（见 fetchJSON），
 * 因此回访与新开标签都能秒开，同时数据保持最新。 */
function cacheGet(key) {
  try { return JSON.parse(localStorage.getItem('mpf-cache:' + key) || 'null'); } catch (e) { return null; }
}
function cacheSet(key, data) {
  try {
    localStorage.setItem('mpf-cache:' + key, JSON.stringify({ at: Date.now(), data: data }));
    // 清理陈旧缓存（只保留当前两类 key，避免 localStorage 膨胀）
    Object.keys(localStorage).forEach((k) => {
      if (k.indexOf('mpf-cache:') === 0 && k !== 'mpf-cache:' + key && k.indexOf('mpf-cache:updated:') !== 0) {
        const v = JSON.parse(localStorage.getItem(k) || 'null');
        if (v && v.at && Date.now() - v.at > 30 * 86400000) localStorage.removeItem(k);
      }
    });
  } catch (e) {}
}
function cacheClear() {
  try {
    Object.keys(localStorage).forEach((k) => { if (k.indexOf('mpf-cache:') === 0) localStorage.removeItem(k); });
  } catch (e) {}
}

/* 2026-11-17（外部核验 C2 / P1）：接口挂掉时页面会永远停在骨架 + 「加载中」。
   现在统一加 20 秒超时，并在失败时显示明确提示与「重试」按钮，而不是静默卡死。 */
window.showDataError = function (msg) {
  try {
    document.querySelectorAll('.sk').forEach((e) => { e.style.display = 'none'; });
    ['tbody', 'rkTbody'].forEach((id) => {
      const t = document.getElementById(id);
      if (t && t.querySelector('.sk')) {
        t.innerHTML = '<tr><td colspan="99" class="data-err-row">' + TT('数据暂时无法加载，请稍后重试（点上方「重试」）') + '</td></tr>';
      }
    });
    if (document.getElementById('dataErrBar')) return;
    const b = document.createElement('div');
    b.id = 'dataErrBar';
    b.className = 'data-err';
    b.innerHTML = '<b>' + TT('数据暂时无法加载') + '</b><span>' + String(msg || '') +
      '</span><button type="button" class="btn sm" id="dataErrRetry">' + TT('重试') + '</button>';
    document.body.insertBefore(b, document.body.firstChild);
    const btn = document.getElementById('dataErrRetry');
    if (btn) btn.onclick = () => location.reload();
  } catch (e) {}
};

/* 2026-11-17（用户反馈仍卡）：同一接口在首屏被并发请求多次（实测 /api/funds 3 次、
   /api/navperf 2 次），每次 50KB+。这里做「进行中请求复用」：同 key 的并发调用共享同一个 Promise。 */
const __INFLIGHT = new Map();

function fetchJSON(url, key, force, onFresh) {
  const hit = cacheGet(key);
  if (hit && !force && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit.data);
  /* 2026-10-20：force 刷新时给 URL 加时间戳，绕开 ETag 304（否则「更新数据」仍拿到旧响应体） */
  const reqUrl = force ? url + (url.indexOf('?') >= 0 ? '&' : '?') + '_t=' + Date.now() : url;
  if (!force && __INFLIGHT.has(key)) return __INFLIGHT.get(key);
  const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 20000) : null;
  const opts = ctrl ? { cache: 'default', signal: ctrl.signal } : { cache: 'default' };
  const req = fetch(reqUrl, opts)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
    .then((j) => { if (timer) clearTimeout(timer); cacheSet(key, j); __INFLIGHT.delete(key); return j; })
    .catch((e) => {
      if (timer) clearTimeout(timer);
      __INFLIGHT.delete(key);
      /* 有旧缓存时不打扰（旧数据仍可用）；没有缓存才提示 */
      if (!hit && typeof window.showDataError === 'function') {
        window.showDataError((e && e.name === 'AbortError') ? TT('请求超时（20 秒）') : String((e && e.message) || e));
      }
      throw e;
    });
  /* 2026-11-10（用户反馈）：旧数据先上屏之后，后台拿到的「新版本」必须回灌到页面。
     此前这里只写缓存不通知调用方，于是页面停在上一版数据，用户必须手动刷新才看到新值
     —— 典型表现：早上打开仍是昨天净值，F5 后才变成今天。onFresh 由 loadData 传入。 */
  if (hit && !force) {
    req.then((j) => { try { if (onFresh) onFresh(j, hit.data); } catch (e) {} }).catch(() => {});
    return Promise.resolve(hit.data); // 旧数据先上屏，后台更新
  }
  if (!force) __INFLIGHT.set(key, req);
  return req;
}
window.fetchJSON = fetchJSON;

/* 2026-11-21（用户要求）：发行人显示顺序 = 合作深度排序，全站统一。
   宏利 / 银联信托 / 友邦信托 为深度合作方，其后按侧栏既定顺序；渣打（新地）数据最弱排末位。
   任何筛选器、下拉、多选、侧栏都必须用这个顺序，不得按出现次数或字母排。 */
window.MPF_TRUSTEE_ORDER = {
  '宏利': 0, '銀聯信託': 1, '友邦信託': 2, 'HSBC': 3, '東亞': 4,
  '中銀保誠': 5, '永明': 6, '交通': 7, '萬通': 8, '中國人壽': 9, '渣打信託': 10, '渣打信托': 10,
};
window.mpfTrusteeRank = function (t) {
  const m = window.MPF_TRUSTEE_ORDER;
  return m[t] == null ? 99 : m[t];
};
window.mpfSortTrustees = function (arr) {
  return (arr || []).slice().sort(function (a, b) {
    return window.mpfTrusteeRank(a) - window.mpfTrusteeRank(b) || String(a).localeCompare(String(b), 'zh-Hans-CN');
  });
};
/* 计划排序：宏利、银联的计划排最前，其余按名称 */
window.mpfSortSchemes = function (arr) {
  const rank = function (s) {
    const t = String(s || '');
    if (t.indexOf('宏利') >= 0) return 0;
    /* 2026-12-09（用户要求）：BCT積金之選合作最深，紧随宏利之后 */
    if (t.indexOf('積金之選') >= 0 || t.indexOf('积金之选') >= 0) return 1;
    if (t.indexOf('銀聯') >= 0 || t.indexOf('银联') >= 0) return 2;
    return 3;
  };
  return (arr || []).slice().sort(function (a, b) {
    return rank(a) - rank(b) || String(a).localeCompare(String(b), 'zh-Hans-CN');
  });
};

/* 2026-11-19：日期输入统一容错——接受 2026-1-5 / 2026/1/5 / 2026.1.5 / 20260105 / 2026年1月5日 */
window.mpfNormDate = function (v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  s = s.replace(/年|月/g, '-').replace(/日/g, '').replace(/[./]/g, '-').replace(/\s+/g, '');
  if (/^\d{8}$/.test(s)) return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return '';
  var y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
};
/* 输入框失焦时把日期规范成 YYYY-MM-DD（不在本地/测试环境上报） */
document.addEventListener('blur', function (e) {
  var t = e.target;
  if (!t || !t.matches || !t.matches('input[data-date]')) return;
  var v = window.mpfNormDate(t.value);
  if (v) t.value = v;
}, true);

/* 2026-11-19（用户建议）：前端异常上报——线上不用等用户截图。
   只上报到同源 /api/err，失败静默；本地开发不上报。 */
(function () {
  var host = location.hostname;
  if (host === '127.0.0.1' || host === 'localhost' || host === '') return;
  var sent = 0;
  window.mpfReportErr = function (msg, extra) {
    if (sent++ > 12) return;
    try {
      fetch('/api/err', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ page: location.pathname, msg: String(msg || '').slice(0, 300) }, extra || {})),
      }).catch(function () {});
    } catch (e) {}
  };
  window.addEventListener('error', function (e) {
    window.mpfReportErr(e.message || 'error', { src: String(e.filename || '').slice(0, 160), line: e.lineno || 0 });
  });
  window.addEventListener('unhandledrejection', function (e) {
    window.mpfReportErr('REJ ' + String((e.reason && e.reason.message) || e.reason || ''));
  });
})();

/* ======================= 新版本回灌（2026-11-10） =======================
 * 统一入口：拿到比当前 DATA 更新的 funds 快照时，原地更新内存并重绘全部已注册视图。
 * 与「更新数据」按钮走同一套钩子（window.__onRefresh），因此各板块表现一致；
 * 只有 updatedAt 真的变新时才动作，避免重复渲染与死循环。 */
let __applyingFresh = false;
function applyFreshData(j) {
  if (!j || !j.funds || !j.funds.length || !DATA || !DATA.updatedAt) return false;
  const nv = Number(j.updatedAt) || 0;
  const ov = Number(DATA.updatedAt) || 0;
  if (!nv || nv <= ov) return false;
  if (__applyingFresh) return false;
  __applyingFresh = true;
  try {
    DATA = j;
    if (window.__PERF_JSON) decorateSelfPerf(DATA.funds, window.__PERF_JSON);
    renderUpdateTime();
    try { renderFriends(); } catch (e) {}
    try { renderNavDistCard(); } catch (e) {}
    if (window.__onRefresh) window.__onRefresh();
    try { mpfToast(TQ('数据已自动更新至 {t}', { t: fmtDT(nv) })); } catch (e) {}
  } finally { __applyingFresh = false; }
  return true;
}
window.applyFreshData = applyFreshData;

function setLoadMsg(html) {
  document.querySelectorAll('.loading').forEach((el) => {
    el.style.display = 'block';
    el.innerHTML = '<div class="spinner"></div>' + html;
  });
}

/* 2026-11-01（6.0）：把 /api/navperf 的自算指标挂到基金对象上。
   踩坑：页 2 三个板块（db/rank/cmp）各自调用 loadData，最后一次赋值 DATA=j 会
   把已装饰的数组整体换掉 → 之后任何筛选/排序重绘，selfY1 等全部 undefined，
   表现是「一筛选所有自算列变 —，按自算列排序等于没排」。
   因此：① 任何一次 loadData 赋值后立即补挂；② 缓存 perf，供后加载的模块复用。 */
function decorateSelfPerf(funds, perf) {
  if (!funds || !perf || !perf.funds) return;
  const hy = perf.meta && perf.meta.hsi ? perf.meta.hsi.y1 : null;
  funds.forEach((x) => {
    const p = perf.funds[String(x.id)];
    if (!p) return;
    x.selfD1 = p.d1; x.selfYtd = p.ytd; x.selfY1 = p.y1;
    x.selfW1 = p.w1; x.selfM1 = p.m1;
    x.selfY3a = p.y3a; x.selfY5a = p.y5a;
    x.selfMdd5 = p.mdd5 != null ? p.mdd5 : null;
    x.selfMdd = p.mdd1 != null ? p.mdd1 : p.mdd;
    x.vol1 = p.vol1; x.vol3 = p.vol3; x.sharpe1 = p.sharpe1; x.posM12 = p.posM12;
    /* 2026-11-24（用户要求）：排名维度新增——3/5 年累计、成立以来年化、回撤修复天数 */
    x.selfY3 = p.y3; x.selfY5 = p.y5; x.selfYLaunch = p.yLaunch;
    x.selfRec1 = (p.rec1 == null ? null : p.rec1);
    /* 连续正收益年数：从最近一个完整年度往前数，遇到非正/缺失即停（数据只到 5 年） */
    (function () {
      const yrs = Object.keys(x.cal || {}).filter((y) => x.cal[y] != null).sort().reverse();
      let n = 0;
      for (const y of yrs) { if (x.cal[y] > 0) n++; else break; }
      x.posYears = n;
    })();
    /* 2026-11-17（外部核验 A6/P0）：超额收益由服务端按「该基金自己的估值日」算好并落盘，
       前端不再用全站锚点相减（那会让 asOf 较早的基金系统性高估 1.2–1.5pp）。 */
    x.excess1 = (p.excess1 != null) ? p.excess1
      : ((p.y1 != null && hy != null && p.asOf === (window.__HSI_ASOF || p.asOf))
        ? Math.round((p.y1 - hy) * 100) / 100 : null);
  });
}
window.decorateSelfPerf = decorateSelfPerf;

/* 2026-11-03（第二十九轮）：首页榜单点击要直接弹详情（不跳资料库）。
   首页不跑 loadData，DATA 为空 → 这里给一个按需加载入口，拿到基金表后再开弹窗。 */
window.ensureFunds = function () {
  if (DATA && DATA.funds && DATA.funds.length) return Promise.resolve(DATA);
  return new Promise(function (res) {
    try { loadData(function () { res(DATA); }); } catch (e) { res(DATA); }
  });
};

async function loadData(onDone, attempt, force) {
  attempt = attempt || 0;
  try {
    const j = await fetchJSON(API, 'funds', force, applyFreshData);
    if (!j.funds || !j.funds.length) throw new Error(TT('空数据'));
    DATA = j;
    if (window.__PERF_JSON) decorateSelfPerf(DATA.funds, window.__PERF_JSON);
    renderUpdateTime();
    renderFriends();
    renderNavDistCard();
    /* 2026-11-19（用户反馈 + 本次踩坑）：渲染回调必须单独 try/catch——
       否则任何页面渲染异常都会被外层 catch 当成「数据接口失败」，表现成无限「服务唤醒中」，
       排查成本极高（榜单多选改造就是这样被掩盖的）。 */
    if (onDone) {
      try { onDone(DATA); }
      catch (err) {
        console.error('[loadData] 页面渲染回调异常：', err, (err && err.stack) || String(err));
        if (window.mpfReportErr) window.mpfReportErr('render: ' + (err && err.message), { stack: String(err && err.stack || '').slice(0, 400) });
        const box = document.querySelector('.loading');
        if (box) box.innerHTML = '<div style="color:#a8432a">页面渲染失败：' + String(err && err.message || err) + '</div>';
        return;   /* 渲染错误不再触发「服务唤醒中」重试 */
      }
    }
  } catch (e) {
    // 部署切换 / 冷启动时接口可能短暂 404 / 503，自动重试
    if (attempt < 10) {
      /* 2026-10-29（5.0）：沙箱冷启动偶发 504，首次访问可能要 30–60 秒。
         重试次数 6 → 10、间隔上限 4 秒，并在文案里说明是「唤醒中」，避免用户以为站坏了。 */
      const wait = Math.min(4000, 1200 + attempt * 400);
      setLoadMsg(TQ('服务唤醒中{a}（第 {n}/10 次重试，首次访问约需 30–60 秒）', { a: '.'.repeat((attempt % 3) + 1), n: attempt + 1 }));
      setTimeout(() => loadData(onDone, attempt + 1, force), wait);
    } else {
      document.querySelectorAll('.loading').forEach((el) => {
        el.innerHTML =
          '<div style="color:#a8432a">' + TQ('数据服务暂时无法连接：{m}', { m: e.message }) + '</div>' +
          '<div style="margin-top:8px">' + TT('请点击右上角「更新数据」重试，或稍后刷新页面') + '</div>';
      });
    }
  }
}

/** 「更新数据」按钮：清前端缓存 + 强制重拉「最新已发布数据」，并给出明确反馈。
 *  说明：不再触发服务端抓取——线上服务器无法稳定直连积金局官网，数据更新由本机
 *  同步任务（每晚自动 / 手动「同步数据」）负责推送；此按钮保证每次点击都有反馈。 */
/* 2026-10-28（用户反馈：更新时顶部看不到提示）：统一为「一条」固定在页头下方的强提示条。
   三个触发来源：
     ① /api/status.updateStatus —— 本机每日/上午链路运行时会实时写盘（running/done/error）
     ② /api/status.refreshing   —— 服务端手工刷新
     ③ 静态站（GitHub Pages）无法感知云端任务 → 按北京时间窗口提示：
        每日 22:33–23:30 全量更新；工作日 09:38–10:55 仅净值更新
   位置：插在页头之后 + sticky（top = 页头高度），滚动时始终贴在导航下方，不遮挡也不覆盖内容。 */
function initUpdateBanner() {
  if (window.__updInit) return;
  window.__updInit = 1;
  const header = document.querySelector('header.hdr') || document.querySelector('header');
  const el = document.createElement('div');
  el.id = 'updBar';
  el.className = 'upd-bar';
  el.innerHTML = '<span class="dot"></span><b class="lb"></b><span class="t"></span>' +
    '<span class="meta"></span><button type="button" class="x" aria-label="关闭">×</button>';
  if (header && header.parentNode) header.parentNode.insertBefore(el, header.nextSibling);
  else document.body.insertBefore(el, document.body.firstChild);
  const lbEl = el.querySelector('.lb');
  const tEl = el.querySelector('.t');
  const mEl = el.querySelector('.meta');
  const xEl = el.querySelector('.x');
  let dismissed = 0;
  try { dismissed = +(sessionStorage.getItem('mpf-updbar-x') || 0); } catch (e) {}
  try { dismissedSig = sessionStorage.getItem('mpf-updbar-x-sig') || ''; } catch (e) {}
  xEl.addEventListener('click', () => {
    el.classList.remove('show');
    dismissed = Date.now();
    dismissedSig = curSig;
    try { sessionStorage.setItem('mpf-updbar-x', String(dismissed)); } catch (e) {}
    try { sessionStorage.setItem('mpf-updbar-x-sig', dismissedSig); } catch (e) {}
    syncUpdH();
  });
  const clamp = () => {
    const h = header ? header.offsetHeight : 62;
    el.style.top = (h || 62) + 'px';
  };
  clamp();
  window.addEventListener('resize', clamp);
  const hk = () => new Date(Date.now() + 8 * 3600e3);
  const hm = () => hk().toISOString().slice(11, 16);
  const hmDay = () => hk().getUTCDay();
  let phase = '';
  let doneTimer = 0;
  /* 2026-11-19（8.0）：静态站（GitHub Pages）没有实时状态源，只能按班次时间窗提示。
     用 /api/status.json 区分：动态站该端点回传 mode='live'，静态站是构建产物（无 mode）。
     探针失败按动态站处理，不误报。 */
  let isStatic = false;
  /* 2026-11-23（B 站 404）：这里原来用绝对路径 /api/status.json —— GitHub Pages 是
     项目站点（/-/ 子路径），绝对路径会跑到域名根 → 404，静态站提示条因此判错。
     改成相对路径，两站都正确解析。 */
  fetch('api/status.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { isStatic = !(j && j.mode === 'live'); check(); })
    .catch(() => {});
  /* 2026-12-02（用户反馈）：所有提示条都必须能关，且关掉后不能在下一轮 45 秒轮询里自己弹回来。
     按「类型 + 标题」生成签名：同一条提示被关掉后 30 分钟内不再出现；换了提示才重新显示。
     原实现把 closable 传 false 时不渲染 X，且 dismissed 只在时间窗提示里生效 → 关不掉/关了又回来。 */
  let curSig = '', dismissedSig = '';
  function paint(kind, label, text, meta) {
    curSig = kind + '|' + label;
    if (dismissed && dismissedSig === curSig && Date.now() - dismissed < 30 * 60 * 1000) {
      el.className = 'upd-bar';
      syncUpdH();
      return;
    }
    el.className = 'upd-bar show ' + kind + ' closable';
    lbEl.textContent = label;
    tEl.textContent = text || '';
    mEl.textContent = meta || '';
    xEl.style.display = 'block';
    el.style.top = ((header ? header.offsetHeight : 62) || 62) + 'px';
    syncUpdH();
  }
  function hide() { el.className = 'upd-bar'; syncUpdH(); }
  /* 2026-11-02（第二十七轮）：左侧导航是 fixed 定位，不会被提示条自然推下去 →
     把提示条高度写进 CSS 变量，让侧栏从提示条下方开始，避免标题被盖住。 */
  function syncUpdH() {
    const h = el.classList.contains('show') ? el.offsetHeight : 0;
    document.documentElement.style.setProperty('--upd-h', h + 'px');
  }
  window.addEventListener('resize', syncUpdH);
  /* 静态站（GitHub Pages）没有 /api/status，必须走时间窗口兜底。
     2026-10-28 修：旧代码在拿不到 j 时 `return`，静态站因此永远不显示提示条。 */
  function inWindow() {
    const t = hm();
    const wd = hmDay();
    const full = t >= '22:33' && t <= '23:30';
    const light = wd >= 1 && wd <= 5 && t >= '09:38' && t <= '10:55';
    return light ? 'light' : (full ? 'full' : '');
  }
  function paintWindow(shown) {
    const w = inWindow();
    if (!w) return false;
    phase = 'window';
    /* 2026-11-05（第三十八轮，用户反馈）：原来写「预计 10:20 前完成」，
       实际链路 20–30 分钟、偶尔被源站拖到 11 点，读者会以为更新失败。
       改成「完成后自动消失」，并且这条只在还没有今天的完成状态时才出现（见 check）。 */
    paint('info', TT('数据更新窗口'),
      w === 'light' ? TT('交易日 09:40 起自动更新净值，通常 20–30 分钟，完成后本提示自动消失')
                    : TT('每日 22:40 自动全量更新，完成后本提示自动消失'),
      (shown || '') + ' · ' + TT('更新期间页面可能显示上一次的数据'));
    return true;
  }
  /* 2026-11-10（用户反馈）：服务端数据版本比本页新 → 自动拉取并重绘，不再要求用户手动刷新。
     限频 30 秒一次，避免 status 轮询（45s）与首屏加载互相叠加。 */
  let autoSyncing = false, autoSyncAt = 0;
  function autoSync() {
    if (autoSyncing || Date.now() - autoSyncAt < 30000) return;
    /* 2026-11-11（用户第二次反馈「仍要手动刷新」）：只换 funds 不够——
       近1年/回撤等自算列来自 nav-perf、顶部行情条来自 index、持仓来自 holdings，
       原地重绘必然有一部分还是旧的。这里直接自动刷新整页（先清本地缓存），
       保证「更新完成后页面自己变成最新」，用户不需要按 F5。
       弹窗打开或正在输入时跳过，避免打断操作；下一轮（45 秒后）再试。 */
    if (document.querySelector('.modal.show, .cmp-box.show')) return;
    const ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || '')) return;
    autoSyncing = true; autoSyncAt = Date.now();
    try { cacheClear(); } catch (e) {}
    try { sessionStorage.setItem('mpf-auto-reload', String(Date.now())); } catch (e) {}
    location.reload();
  }
  function check() {
    fetch('/api/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const u = j && j.updateStatus;
        const shown = j && j.navLatest ? TQ('当前展示 {d} 的净值', { d: j.navLatest }) : '';
        /* 2026-11-11：更新进行中（phase=running）不要自动刷新 —— 此时 funds.json 可能只写了一半，
           刷新会看到「部分新、部分旧」。等 done 之后再刷。 */
        if (j && j.updatedAt && DATA && DATA.updatedAt && Number(j.updatedAt) > Number(DATA.updatedAt)
            && (!u || u.phase !== 'running')) autoSync();
        /* 2026-11-17（用户反馈）：云端某次运行中断后 phase 会永远停在 running，
           B 站因此长期挂着一条不可关闭的蓝条。现在：跨天的 running 视为过期，直接不显示；
           当天的 running 也可以手动关闭（X）。 */
        const staleRun = !!(u && u.phase === 'running' && u.day && u.day !== hk().toISOString().slice(0, 10));
        if (u && u.phase === 'running' && !staleRun) {
          phase = 'running'; clearTimeout(doneTimer);
          /* 2026-11-17：不要把内部命令（node tools/...）显示给用户，只保留「第 N/M 步」 */
          const sm = String(u.step || '').match(/^(\d+\/\d+)/);
          const stepTxt = sm ? TQ('正在执行第 {n} 步', { n: sm[1] }) : '';
          paint('run', TT('数据更新进行中'), stepTxt, shown + ' · ' + TT('更新完成后本页提示，无需手动刷新'));
          return;
        }
        if (j && j.refreshing) {
          phase = 'running'; clearTimeout(doneTimer);
          paint('run', TT('数据刷新中'), TT('正在重新读取最新数据…'), '');
          return;
        }
        /* 2026-12-02（用户要求）：季度便览更新不再挂顶端提示条 ——
           季度是后台例行维护，客户无需知道；有问题走看门狗邮件给管理员。 */
        /* 2026-11-19：静态站（B 站）状态文件只在构建时更新，运行期间永远看不到 running →
           按班次时间窗给出「数据更新窗口」提示（可关闭，完成后自动消失）。仅静态站生效。 */
        /* 2026-12-01（核验报告 C9）：已完成/失败还显示「更新窗口」会让客户以为 B 站还在跑另一轮。
           窗口提示只在本班次尚未完成时出现。 */
        if (isStatic && !(u && (u.phase === 'done' || u.phase === 'error')) && paintWindow(shown)) return;
        /* 2026-11-05（第三十八轮，用户反馈）：今天的更新已经跑完，就不该再显示「更新窗口」。
           只有本页亲历过 running 时才给 12 秒绿色完成提示，其余情况直接收起。 */
        /* 2026-11-18（用户要求）：顶部只显示「正在更新」。完成/失败都不再打扰客户；
           失败由看门狗发邮件给管理员。 */
        if (u && u.phase === 'done') {
          phase = '';
          hide();
          return;
        }
        /* 失败不展示（改由看门狗邮件通知）；也不再显示「更新窗口」提示条 */
        if (u && u.phase === 'error') { phase = ''; hide(); return; }
        phase = '';
        hide();
      })
      .catch(() => { paintWindow(''); });
  }
  check();
  setInterval(check, 45000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}
/* 页面一载入就挂载提示栏（数据更新进行中时即使不刷新也能看到） */
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUpdateBanner);
else initUpdateBanner();

async function refreshData(cb) {
  const btn = document.querySelector('.btn-refresh');
  const rt = btn ? btn.querySelector('.rt') : null;
  if (btn) {
    btn.classList.add('spin');
    if (rt) rt.textContent = TT('更新中…');
  }
  try {
    cacheClear();
    await loadData(cb, 0, true);
    mpfToast(TQ('已刷新为最新数据（数据版本 {t}）', { t: fmtDT(DATA.updatedAt || Date.now()) }));
  } catch (e) {
    mpfToast(TT('刷新失败，请稍后重试'));
  } finally {
    if (btn) {
      btn.classList.remove('spin');
      if (rt) rt.textContent = TT('更新数据');
    }
  }
}

/** 时间戳 →「YYYY-MM-DD HH:mm」 */
function fmtDT(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function renderUpdateTime() {
  /* 2026-10-31（用户要求）：页头「数据更新时间 · N 条基金」chip 删除（三页），仅保留数据版本徽标 */
  if (DATA.updatedAt) fillVerChip({ updatedAt: DATA.updatedAt, dataAsOf: DATA.dataAsOf });
  const el = document.querySelector('.upd .t');
  if (!el || !DATA.updatedAt) { renderSrcNote(); return; }   /* 2026-10-31：.upd 移除后仍须渲染口径说明 */
  /* 2026-10-14：页头只显示本站更新时间 */
  el.textContent = TQ('数据更新 {t}', { t: fmtDT(DATA.updatedAt) });
  const dot = document.querySelector('.upd .dot');
  if (dot) {
    dot.classList.toggle('warn', DATA.stale);
    if (DATA.stale) dot.setAttribute('title', TT('数据同步可能存在延迟，稍后将自动重试'));
    else dot.removeAttribute('title');
  }
  const cnt = document.querySelector('.upd .cnt');
  if (cnt) cnt.textContent = TQ('{n} 条基金', { n: DATA.count });
  fillVerChip({ updatedAt: DATA.updatedAt, dataAsOf: DATA.dataAsOf });
  renderSrcNote();
}

/* ---------- 「数据版本」徽标（页头）：来源与日期一眼可查 ----------
 * 徽标本身体积小：显示数据同步日期；悬浮（移动端点击）按行展开各来源与最新日期，
 * 回应「数据来源与日期要充分说明」。/api/status 到货后补上指数行情与回填进度。 */
/* 2026-11-22（用户多次反馈）：空图上残留悬浮提示 / 关闭弹窗后十字线失效。
   ① 全局守卫：只要图表处于「请选择指数或基金开始对比」的空态，任何 .tr-tip 一律隐藏；
   ② __trendWake()：让所有走势图按当前尺寸重绘一次（关弹窗/切视图后调用）。 */
document.addEventListener('pointermove', function () {
  var tips = document.querySelectorAll('.tr-tip');
  for (var i = 0; i < tips.length; i++) {
    var t = tips[i];
    if (t.hidden) continue;
    var box = t.closest ? t.closest('.tr-canvas') : null;
    var svg = box && box.querySelector('.tr-svg');
    if (svg && svg.querySelector('.tr-empty')) t.hidden = true;
  }
}, true);
/* 2026-11-22（用户建议）：全站浮层统一管理 —— 同一时刻只允许一个浮层存在。
   规则：指针移到别处时，关掉不属于当前目标的 .mf 下拉、.tr-tip、data-tip 自绘浮层。 */
document.addEventListener('pointerover', function (e) {
  var t = e.target;
  if (!t || !t.closest) return;
  /* 2026-11-22（用户反馈）：原来指针一离开就关下拉，导致「移到选项上就消失」。
     下拉的关闭交给组件自己的「点空白关闭」，这里不再介入。 */
  document.querySelectorAll('.tr-tip').forEach(function (tip) {
    if (tip.hidden) return;
    var box = tip.closest('.tr-canvas');
    if (!box || !box.contains(t)) tip.hidden = true;
  });
  var dp = document.querySelector('.tip-pop.on');
  if (dp && !dp.contains(t) && !(dp.__anchor && dp.__anchor.contains && dp.__anchor.contains(t))) dp.classList.remove('on');
}, true);

window.__trendWake = function () {
  /* 2026-11-22（用户建议）：改走实例注册表，只重绘真实存在的走势图 */
  try {
    if (window.TREND && window.TREND.redrawAll) { window.TREND.redrawAll(); return; }
    window.dispatchEvent(new Event('resize'));
  } catch (e) {}
};

/* 2026-11-22（用户要求）：?open= 是已删除的「放大视图」深链，老链接会打开空白页。
   统一重定向回首页（保留其余参数，如分享码）。 */
(function () {
  try {
    var u = new URL(location.href);
    if (!u.searchParams.has('open')) return;
    var id = u.searchParams.get('open') || '';
    u.searchParams.delete('open');
    /* 2026-12-01（核验报告 B9/C4）：?open= 是旧版「放大视图」深链，直接丢回首页会让分享链接失效。
       现在按用途分流：#cmp 仍进对比页，其余按详情深链 ?fund= 处理。 */
    var page = /^#?cmp$/i.test(u.hash || '') ? 'cmp' : 'db';
    if (page === 'cmp') {
      u.searchParams.set('cmp', id);
      var q1 = u.searchParams.toString();
      location.replace('index.html?' + q1 + '#cmp');
    } else {
      u.searchParams.set('fund', id);
      var q2 = u.searchParams.toString();
      location.replace('index.html?' + q2 + '#db');
    }
  } catch (e) {}
})();

/* ===== 2026-11-02（第二十六轮）：全站左侧导航 + 数据口径 ⓘ =====
   侧边栏从「资料库页内导航」升级为全站导航：首页 / 基金最新数据 / 可视化对比 /
   MPFA 基金榜单 / 供款计算器；标题改为「强积金数据分析平台」。
   ⓘ 口径说明挂在「基金最新数据」「MPFA 基金榜单」的名字右侧（页头那个已删除）。 */
(function initSidebar() {
  const el = document.getElementById('dbSide');
  if (!el) return;
  const active = el.getAttribute('data-active') || '';
  /* 对比板块已从侧栏下线：进对比页时仍高亮「基金最新数据」 */
  const dbOn = active === 'db' || active === 'cmp';
  const I = {
    home: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>',
    db: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18M9 9v11"/></svg>',
    cmp: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9h-9Z"/><path d="M14 3.2A9 9 0 0 1 20.8 10H14Z"/></svg>',
    rank: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M5 20V10M12 20V4M19 20v-7"/></svg>',
    calc: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><rect x="4" y="2.5" width="16" height="19" rx="2.5"/><path d="M8 7h8M8 12h2M8 16h2M14 12h2M14 16h2"/></svg>',
    /* 2026-11-19（用户要求）：基金数据导出中心入口图标（表格 + 下箭头） */
    export: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 10h18M9 10v10"/><path d="M15 13v5M12.6 15.6 15 18l2.4-2.4"/></svg>',
  };
  /* 口径说明的 ⓘ：照抄首页卡片标题上的 i 按钮（.h3-tip 同款：15px 细描边圆圈 + 11.5px 数字） */
  const info = '<i class="ver-info db-tip" role="button" tabindex="0" data-ver="1" title="' + TT('数据口径说明') + '" aria-label="' + TT('数据口径说明') + '">ⓘ</i>';
  el.innerHTML =
    /* 2026-11-03（第二十九轮体检）：侧栏文案挂 data-i18n —— 切换语言时 i18n 引擎会重新扫描 DOM 并替换，
       原来只在加载时渲染一次，导致英文模式下侧栏仍显示中文。 */
    '<div class="db-side-grp"><span data-i18n="强积金数据分析平台">' + TT('强积金数据分析平台') + '</span></div>' +
    /* 2026-11-03（第二十八轮，用户要求）：简繁英切换从页头搬进侧栏，页头把宽度让给行情 */
    '<div class="db-side-lang"></div>' +
    '<a class="db-nav' + (active === 'home' ? ' on' : '') + '" id="navHome" href="home.html">' + I.home +
      '<span data-i18n="首页">' + TT('首页') + '</span></a>' +
    '<button type="button" class="db-nav' + (dbOn ? ' on' : '') + '" id="dbtDb" data-dbtab="db">' + I.db +
      '<span data-i18n="基金最新数据">' + TT('基金最新数据') + '</span>' + '<i class="db-caret" aria-hidden="true"></i></button>' +
    '<div class="db-sub" id="dbSubCmp"><nav class="an-prov" id="anProv" aria-label="发行人"></nav></div>' +
    /* 2026-11-19（用户要求）：导出中心从页脚折叠区上移到侧栏，位于「基金最新数据」与计算器之间 */
    '<button type="button" class="db-nav" id="navExport">' + I.export + '<span data-i18n="基金数据导出中心">' + TT('基金数据导出中心') + '</span></button>' +
    '<button type="button" class="db-nav" id="navCalc">' + I.calc + '<span data-i18n="供款（定投）计算器">' + TT('供款（定投）计算器') + '</span></button>' +
    /* 2026-11-04（第三十六轮，用户要求）：积金局月度数据从侧栏下线 —— 站内已有「基金最新数据」表，
       两个表格并列会让客户混淆。入口改到页脚「数据统计口径说明」里（更深的次级入口）。
       侧栏曾有的「更多数据 / 积金局月度数据 / 旧口径」整块一并移除。 */
    /* 2026-11-02（第二十七轮，用户要求）：页头「数据版本」下移到这里，与「数据每日自动同步」合成一句 */
    '<div class="db-side-foot"><div class="db-ver" id="verChip" tabindex="0">' +
      '<span data-i18n="数据每日自动同步">' + TT('数据每日自动同步') + '</span><b>—</b></div></div>';
  /* 把页头那颗简繁英搬到侧栏标题下方（保留 #langSw 与 data-lang，i18n.js 的绑定不受影响） */
  const langBox = el.querySelector('.db-side-lang');
  const langSw = document.getElementById('langSw');
  if (langBox && langSw) langBox.appendChild(langSw);
  /* 侧栏存在时隐藏右下角悬浮计算器（同一功能已有侧栏入口） */
  document.body.classList.add('has-sidebar');
  const navExport = el.querySelector('#navExport');
  if (navExport) navExport.addEventListener('click', function () {
    if (window.openExportCenter) window.openExportCenter();
    else if (window.mpfToast) mpfToast(TT('导出组件未加载，请刷新页面'));
  });
  const calc = el.querySelector('#navCalc');
  if (calc) calc.addEventListener('click', function () {
    const fab = document.querySelector('.dca-fab');
    if (fab) fab.click();
  });
  /* 首页上的侧栏：点板块入口 = 跳到资料库对应板块 */
  if (active === 'home') {
    Array.prototype.forEach.call(el.querySelectorAll('[data-dbtab]'), function (b) {
      b.addEventListener('click', function () {
        const t = b.getAttribute('data-dbtab');
        location.href = 'index.html#' + (t === 'db' ? 'db' : t);
      });
    });
  }
})();

/* ===== 2026-11-02：数据口径 ⓘ（侧栏「基金最新数据 / MPFA 基金榜单」名字右侧） ===== */
(function initVerInfo() {
  const anchors = Array.prototype.slice.call(document.querySelectorAll('.db-side .ver-info'));
  if (!anchors.length) return;
  /* 2026-11-03（第二十九轮，用户要求）：说明重写 —— 去掉以积金局为参照的时间差表述，
     只讲两套数据各自是什么、怎么用、为什么不能混。 */
  const POP_HTML =
    '<b class="vp-t">' + TT('两套口径，不要混着比') + '</b>' +
    '<div class="vp-r"><i class="vp-d" style="background:#0866bb"></i><span>' +
      TT('自算净值（发行人官网 · 每日）：按各发行人官网公布的单位净值直接计算，净值日通常为 T+1；不含分红再投资，也不含费用。') + '</span></div>' +
    '<div class="vp-r"><i class="vp-d" style="background:#8fb8da"></i><span>' +
      TT('积金局口径（每月公布）：已扣除费用、已计入分红再投资，按月公布，通常滞后 1–2 个月。') + '</span></div>' +
    '<div class="vp-n">' + TT('两者的统计期间与算法都不同，同一只基金、同一段期间的数字不能相减，也不能直接比高低。') + '</div>';
  anchors.forEach(function (anchor, idx) {
    const pop = document.createElement('div');
    pop.className = 'ver-pop';
    pop.id = 'verPop' + (idx || '');
    pop.hidden = true;
    pop.innerHTML = POP_HTML;
    document.body.appendChild(pop);
    function close() { pop.hidden = true; anchor.classList.remove('on'); }
    function open() {
      pop.hidden = false;
      anchor.classList.add('on');
      const r = anchor.getBoundingClientRect();
      const w = pop.offsetWidth || 340;
      const h = pop.offsetHeight || 180;
      /* 侧栏里的 ⓘ：浮层贴到侧栏右侧展开，不压住发行人列表 */
      const side = anchor.closest('.db-side');
      const base = side ? side.getBoundingClientRect().right + 12 : (r.right + 10);
      let left = base;
      left = Math.max(10, Math.min(left, window.innerWidth - w - 10));
      let top = r.top - 6;
      top = Math.max(10, Math.min(top, window.innerHeight - h - 10));
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = Math.round(top) + 'px';
    }
    /* 2026-11-03（第二十九轮，用户要求）：鼠标移到 ⓘ 上就自动显示，不用再点一次。
       仍保留点击/键盘（触屏与无障碍），鼠标移开 180ms 后收起，移到浮层上则不收。 */
    var hideTimer = null;
    function cancelHide() { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } }
    function scheduleHide() { cancelHide(); hideTimer = setTimeout(close, 180); }
    anchor.addEventListener('mouseenter', function () { cancelHide(); open(); });
    anchor.addEventListener('mouseleave', scheduleHide);
    pop.addEventListener('mouseenter', cancelHide);
    pop.addEventListener('mouseleave', scheduleHide);
    anchor.addEventListener('click', function (e) { e.stopPropagation(); e.preventDefault(); if (pop.hidden) open(); else close(); });
    anchor.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (pop.hidden) open(); else close(); }
    });
    document.addEventListener('click', function (e) {
      if (!pop.hidden && !(e.target.closest && (e.target === anchor || e.target.closest('.ver-pop')))) close();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  });
  document.addEventListener('mpf:lang', function () {
    Array.prototype.forEach.call(document.querySelectorAll('.ver-info'), function (b) {
      b.setAttribute('title', TT('数据口径说明'));
      b.setAttribute('aria-label', TT('数据口径说明'));
    });
  });
})();

function fillVerChip(st) {
  const chip = document.getElementById('verChip');
  if (!chip || !st) return;
  const val = chip.querySelector('b');
  const dateStr = st.updatedAt ? fmtDT(st.updatedAt).slice(0, 10) : '';
  if (val && dateStr) val.textContent = dateStr;
  let navLatest = st.navLatest || '';
  const funds = (DATA && DATA.funds) || [];
  funds.forEach((f) => { if (f.navAsOf && f.navAsOf > navLatest) navLatest = f.navAsOf; });
  const lines = [
    TQ('官方资料（积金局）：{d}', { d: st.dataAsOf || '—' }),
    TQ('单位净值（发行人官网）：最新 {d}', { d: navLatest || '—' }),
  ];
  if (st.indexAsOf) lines.push(TQ('指数行情（东方财富）：最新 {d}', { d: st.indexAsOf }));
  if (st.histBackfilled) lines.push(TQ('已回填历史净值：{n} 只基金', { n: st.histBackfilled }));
  lines.push(TT('自算指标（日涨跌 / 年初至今 / 区间涨幅 / 回撤）基于官网净值序列，未含分红再投资与费用调整。'));
  const tip = lines.join('\n');
  chip.setAttribute('data-tip', tip);
  chip.setAttribute('aria-label', tip);
}

/** 页头状态行：独立拉取并填充（供不走 loadData 的首页使用；其他页仍由 loadData 驱动） */
window.fetchHeaderStatus = function () {
  return fetch('/api/status', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((st) => {
      if (!st) return;
      const el = document.querySelector('.upd .t');
      if (el) {
        /* 2026-10-14：页头只显示本站更新时间（积金局资料日期在页脚口径说明中） */
        el.textContent = TQ('数据更新 {t}', { t: fmtDT(st.updatedAt) });
      }
      const dot = document.querySelector('.upd .dot');
      if (dot) {
        const bad = st.syncStatus === 'degraded' || !!st.error;
        dot.classList.toggle('warn', bad);
        if (bad) dot.setAttribute('title', TT('数据同步可能存在延迟，稍后将自动重试'));
        else dot.removeAttribute('title');
      }
      const cnt = document.querySelector('.upd .cnt');
      if (cnt) cnt.textContent = TQ('{n} 条基金', { n: st.count });
      /* 2026-11-05（第三十八轮，用户要求）：页脚不再展示「官网复核 N 点」——
         两站各自跑复核、点位数不同（覆盖的来源与运行时刻不一样），展示出来只会让人误会。
         复核结果仍写 data/nav-recheck.json 与 /api/status.navRecheck，供自检脚本使用。 */
      fillVerChip(st);
    })
    .catch(() => {});
};

/* 2026-10-22 修：页头状态行（数据更新 / N 条基金 / 数据版本徽标）是异步填的，
   切语言后不随 data-i18n 重译 → 英文界面残留中文。此处独立监听（首页不调用 mountHeader，
   放在那里不会生效），切语言后重拉一次状态（2KB）。 */
if (!window.__statusLangBound) {
  window.__statusLangBound = 1;
  document.addEventListener('mpf:lang', () => {
    if (typeof window.fetchHeaderStatus === 'function') window.fetchHeaderStatus();
    if (typeof DATA !== 'undefined' && DATA && DATA.updatedAt) renderUpdateTime();
  });
}

/* ===================== 匿名访问统计（不记录任何个人信息） =====================
 * 页面浏览（PV/UV）与「导出 / 分享」事件计数；仅一个随机访客 ID，无 IP、无个人信息。 */
(function analyticsInit() {
  try {
    let vid = null;
    try { vid = localStorage.getItem('mpf-vid'); } catch (e) {}
    if (!vid) {
      vid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      try { localStorage.setItem('mpf-vid', vid); } catch (e) {}
    }
    window.__mpfVid = vid;
    const page = location.pathname.indexOf('index') >= 0 ? 'idx'
      : (location.pathname.indexOf('ranking') >= 0 ? 'rank'
        : (location.pathname.indexOf('analysis') >= 0 ? 'analysis' : 'home'));
    fetch('/api/hit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: vid, p: page }),
    }).catch(() => {});
  } catch (e) {}
})();

/** 匿名事件上报（导出 / 分享计数用；失败静默，不影响任何功能） */
function trackEvent(e) {
  try {
    if (!window.__mpfVid) return;
    fetch('/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: window.__mpfVid, e: e }),
    }).catch(() => {});
  } catch (e2) {}
}

function renderSrcNote() {
  /* 2026-10-14：净值估值日分布 + 风险级别说明移至「数据来源」页脚之前（顶部图例位），
     其余口径说明文字保留在页脚卡片内。
     2026-10-14 深夜：页脚改为折叠式——核对时间进 summary（#navCheckAt），口径说明折叠展开。 */
  const elTop = document.querySelector('#srcNoteTop');
  /* 2026-10-31（用户要求）：风险图例移至折叠栏 summary 行（#ffRisk），折叠区内只留估值日分布 */
  if (elTop && DATA.count) elTop.innerHTML = navDateDistHTML();
  const nc = document.querySelector('#navCheckAt');
  /* 2026-11-16：优先用真实复核时间（nav-recheck 写入），回退到净值构建时间 */
  const ncAt = DATA.navStat && (DATA.navStat.navRecheckAt || DATA.navStat.navUpdatedAt);
  if (nc && ncAt) {
    const locale = (typeof window.getLang === 'function' && window.getLang() === 'en') ? 'en-GB' : 'zh-CN';
    nc.textContent = new Date(ncAt).toLocaleString(locale, { hour12: false });
  }
  /* 2026-11-16（用户要求）：复核覆盖率与同计划落后只在后台监控（plan-lag.json /
     navStat.recheckCoverage / 看门狗邮件），不在页脚展示，避免干扰阅读。 */
  const el = document.querySelector('#srcNote');
  if (!el || !DATA.count) return;
  const declared = DATA.declaredTotal || 382;
  /* 2026-11-03（第三十三轮，用户反馈）：原文「积金局资料截至 …」已过时 ——
     净值与基金资料主要来自各发行人官网，积金局只用于风险级别/规模/历年回报。
     同时把三句长句拆开，读起来更顺。 */
  let navLatest = '';
  (DATA.funds || []).forEach((f) => { if (f.navAsOf && f.navAsOf > navLatest) navLatest = f.navAsOf; });
  /* 2026-11-04（第三十六轮，用户反馈）：原说明五段长文，读起来像反复说同一件事。
     改为「来源 / 收录 / 核对」三行 + 一个折叠清单 + 一行入口：
     信息一条不少（核实率、非单位化基金、口径差异、公布较晚的计划都保留），但不再堆成一段。 */
  const ns0 = DATA.navStat || {};
  const naN = ns0.na || 0;
  /* 2026-11-17（外部核验 A8/P0）：第三方行情补值的条数，必须在「核对」说明里如实交代 */
  const provN = (DATA.funds || []).filter((f) => f.navSrcYahoo || f.navProvisional).length;
  const pct1 = ns0.total ? ((ns0.verified / ns0.total) * 100).toFixed(1) : '—';
  el.innerHTML =
    '<div class="snote">' +
      '<div class="snote-r"><b>' + TT('来源') + '</b><span>' +
        TQ('单位净值取自 {u} 家受托人官网，每日同步（最新 {n}）；风险级别、基金规模、历年回报取自积金局（截至 {d}，月更）。',
          { u: DATA.trusteeCount || '—', n: navLatest || '—', d: DATA.dataAsOf || '—' }) +
      '</span></div>' +
      '<div class="snote-r"><b>' + TT('收录') + '</b><span>' +
        TQ('本页共 {c} 条，按单位类别逐条收录；积金局按「合并单位类别」计 {d} 只，两者口径不同、并不矛盾。',
          { c: DATA.count, d: declared }) +
      '</span></div>' +
      '<div class="snote-r"><b>' + TT('核对') + '</b><span>' +
        TQ('本次已逐条核实 {v} / {t} 条（{p}%）', { v: ns0.verified != null ? ns0.verified : '—', t: ns0.total || DATA.count, p: pct1 }) +
        (naN ? TQ('；另有 {n} 条为非单位化基金，官方不提供单位价格，显示「不适用」。', { n: naN }) : '。') +
        (provN ? TQ('其中 {n} 条的近期净值为第三方行情补值（Yahoo），官方源发布后自动替换，悬浮净值可辨。', { n: provN }) +
          ((window.getLang && window.getLang() === 'en') ? ' ' : '') : '') +
        /* 英文句子之间要有空格，否则会出现 …N/A".Blank = … 的粘连 */
        ((window.getLang && window.getLang() === 'en') ? ' ' : '') +
        TT('空白＝当日官网未披露净值，本站不插值、不前值填充。') +
        (function () { const n = lag1Count(); return n ? TQ('另有 {n} 只落后 1 个估值日，多为发行人 T+1 公布，属正常节奏。', { n }) : ''; })() +
      '</span></div>' +
      staleNote() +
      /* 2026-11-04（第三十七轮，用户要求）：积金局入口另起一行，并写明「想看官方月报点这里」 */
      '<div class="snote-foot">' +
        '<div class="snote-mpfa">' + TT('想看积金局官方每月公布的基金列表，可点击') +
          ' <a class="snote-link" href="#rank">' + TT('积金局月度数据（旧口径）') + ' <em>MPFA</em> →</a></div>' +
      '</div>' +
    '</div>';
  /* 2026-11-03（第三十二轮）：计划名点击 → 同页直接筛选（不刷新）；没有 mpfSetKw 时走 href 深链 */
  Array.prototype.forEach.call(el.querySelectorAll('.ns-link'), function (a) {
    a.onclick = function (ev) {
      if (typeof window.mpfSetKw !== 'function') return;
      ev.preventDefault();
      window.mpfSetKw(a.getAttribute('data-kw') || '');
      var box = document.getElementById('srcNote');
      if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return false;
    };
  });
}

/* 2026-11-03（第三十一轮，用户要求）：把「源站尚未发布」的计划列出来。
   用户看到某只基金停在 10-29 会以为本站漏抓 —— 这里讲清是发行人还没发，不是我们缺。
   该区块在页脚 <details> 里，默认折叠。 */
/* 2026-11-21（用户要求）：「另有 N 只落后 1 个估值日」并入「核对」段，不再单独占一行 */
function lag1Count() {
  const all = (DATA && DATA.funds) || [];
  const dates = Array.from(new Set(all.map((f) => f.navAsOf).filter(Boolean))).sort().reverse();
  const lagOf = {};
  dates.forEach((d, i) => { lagOf[d] = i; });
  let n = 0;
  all.forEach((f) => { if (f.navAsOf && lagOf[f.navAsOf] === 1) n++; });
  return n;
}

function staleNote() {
  const all = (DATA && DATA.funds) || [];
  let max = '';
  all.forEach((f) => { if (f.navAsOf && f.navAsOf > max) max = f.navAsOf; });
  if (!max) return '';
  /* 2026-11-04（第三十七轮）：原先把「任何比最新日旧一天」的计划都列为「公布较晚」，
     补入 11-03 之后变成 16 个计划（T+1 属正常节奏）。改为「落后 ≥2 个估值日」才列出：
     用全站出现过的净值日排序当交易日近似，周末/假期不会误判。 */
  const dates = Array.from(new Set(all.map((f) => f.navAsOf).filter(Boolean))).sort().reverse();
  const lagOf = {};
  dates.forEach((d, i) => { lagOf[d] = i; });
  const m = {};
  let lag1 = 0;   /* 2026-11-17（外部核验 A2/P2）：落后 1 个估值日的数量（多为 T+1 正常节奏） */
  all.forEach((f) => {
    if (!f.navAsOf) return;
    const lag = lagOf[f.navAsOf];
    if (lag === 1) { lag1++; return; }
    if (lag == null || lag < 2) return;
    const k = f.scheme || f.trustee || '—';
    if (!m[k]) m[k] = { n: 0, d: f.navAsOf };
    m[k].n++;
    if (f.navAsOf < m[k].d) m[k].d = f.navAsOf;
  });
  const list = Object.keys(m).map((k) => ({ s: k, n: m[k].n, d: m[k].d }))
    .sort((a, b) => (a.d < b.d ? 1 : -1));
  const lag1Note = '';   /* 2026-11-21：已并入「核对」段 */
  if (!list.length) return lag1Note;
  /* 2026-11-03（第三十二轮，用户要求）：一句话讲完，每个计划单独一行；计划名可点，点了直接筛出该计划的基金 */
  /* 2026-11-04：计划名走 schemeDisplay（英文名表按基金 id 索引，取该计划任意一只即可） */
  const schemeId = {};
  (DATA.funds || []).forEach((f) => { const k = f.scheme || f.trustee; if (k && schemeId[k] == null) schemeId[k] = f.id; });
  const items = list.map((o) =>
    '<li><a class="ns-link" href="index.html?kw=' + encodeURIComponent(o.s) + '#db" data-kw="' + esc(o.s) + '" title="' +
    TT('筛出该计划的全部基金') + '">' + esc(schemeDisplay({ id: schemeId[o.s], scheme: o.s })) + '</a> <span>' +
    TQ('{n} 只 · 更新至 {d}', { n: o.n, d: o.d }) + '</span></li>').join('');
  /* 2026-11-04：清单收进折叠块，默认不展开——三行说明里不再多一段长列表 */
  return '<details class="snote-more"><summary>' +
    TQ('{n} 个计划的官网公布较晚（保留其最后可用净值，不做前值填充）', { n: list.length }) +
    '<i class="snote-caret">▾</i></summary>' +
    '<ul class="ns-list">' + items + '</ul></details>';
}

/** 净值核对情况说明（含「两套数据源日期不同」的口径交代） */
function navStatNote() {
  const n = DATA.navStat;
  if (!n) return '';
  const na = n.na || 0;
  const pct1 = ((n.verified / (n.total || 1)) * 100).toFixed(1);
  const src = n.sources || [];
  const locale = (typeof window.getLang === 'function' && window.getLang() === 'en') ? 'en-GB' : 'zh-CN';  /* 英文模式用英式 24 小时格式 */
  return '<div class="note-nav">' +
    '<b>' + TT('单位资产净值（NAV）的数据来源与日期：') + '</b>' +
    TQ('积金局「強積金基金平台」的基金资讯表<b>本身不提供单位资产净值</b>，因此净值一律逐一取自各计划<b>受托人／保荐人官网</b>每日公布的官方数值，本次已完成核实 <b>{v}</b> / {t} 条（{p}%）',
      { v: n.verified, t: n.total, p: pct1 }) +
    (na ? TQ('，另有 <b>{n}</b> 条为官方注明不提供单位价格的保证基金／非单位化基金，显示「{x}」',
      { n: na, x: '<span class="nav-na">' + TT('不适用') + '</span>' }) : '') +
    (n.unmatched ? TQ('，其余 <b>{n}</b> 条暂未能从其官网公开页面取得，一律显示「{x}」，不以任何推测数值代替',
      { n: n.unmatched, x: '<span class="nav-pending">' + TT('待核实') + '</span>' }) : '') +
    '。' +
    '</div>';
}

/** 净值估值日分布（口径说明内）：分类与数量实时计算；
    资料库页（有筛选栏）的标签可点击筛选，其余页面仅展示。 */
function navDateDistHTML() {
  const funds = (DATA.funds || []).filter((x) => x.navStatus === 'verified' && x.nav != null);
  if (!funds.length) return '';
  const map = {};
  funds.forEach((x) => { const k = x.navAsOf || 'none'; map[k] = (map[k] || 0) + 1; });
  const keys = Object.keys(map).filter((k) => k !== 'none').sort().reverse();
  if (map.none) keys.push('none');
  /* 资料库（#fType）= 筛选表格；可视化对比页（#anTbody2）= 筛选下方基金列表 —— 均可点击 */
  /* 2026-10-31 二版：估值日筛选只属于「基金最新数据」（db 段可见时）与可视化对比页；MPFA 榜单不需要 */
  const clickable = !!document.querySelector('#dbSec:not([hidden]) #fType') || !!document.querySelector('#anTbody2');
  return '<div class="navdist">' + TT('净值估值日分布：') +
    keys.map((k) => '<b' + (clickable ? ' class="ndk" data-navdate="' + k + '"' : '') + '>' +
      (k === 'none' ? TT('无估值日') : k.slice(5).replace('-', '/')) + ' ×' + map[k] + '</b>').join('') +
    (clickable ? '<i class="ndhint">' + TT('（点击任一标签只看对应条目）') + '</i>' : '') +
    '</div>';
}

/** 2026-10-31 三版（用户要求）：
 * 风险级别图例删除；估值日分布 chips 与「数据统计口径说明」放同一行（#ffNavdist，
 * 仅「基金最新数据」段显示——rank 段由切换脚本控制显隐）；可视化对比页保留原 srcNoteTop。 */
function renderNavDistCard() {
  /* 2026-11-02（第二十二轮，用户要求）：估值日分布必须跟随「当前板块的筛选条件」——
     以前固定按全市场统计，点「宏利」后仍显示 10/29×364，用户看到的就是「没跟着变」。 */
  let all = null;
  const rkOn = (() => { const el = document.getElementById('rkSec'); return el && !el.hidden; })();
  const dbOn = (() => { const el = document.getElementById('dbSec'); return el && !el.hidden; })();
  const cmpOn = (() => { const el = document.getElementById('anSec'); return el && !el.hidden; })();
  try {
    if (rkOn && typeof window.__rkScopeFunds === 'function') all = window.__rkScopeFunds();
    else if (dbOn && typeof window.__dbScopeFunds === 'function') all = window.__dbScopeFunds();
    else if (cmpOn && typeof window.__cmpScopeFunds === 'function') all = window.__cmpScopeFunds();
  } catch (e) { all = null; }
  if (!all || !all.length) all = DATA.funds || [];
  const funds = all.filter((x) => x.navStatus === 'verified' && x.nav != null);
  if (!funds.length) { const f0 = document.getElementById('ffNavdist'); if (f0) f0.innerHTML = ''; return; }
  const map = {};
  funds.forEach((x) => { const k = x.navAsOf || 'none'; map[k] = (map[k] || 0) + 1; });
  const keys = Object.keys(map).filter((k) => k !== 'none').sort().reverse();
  if (map.none) keys.push('none');
  /* 只有「基金最新数据」（app.js 的 F.navDate）与「可视化对比」（analysis.js 的 LV）支持按估值日筛选；
     MPFA 榜单页的 chips 仅作展示（点了不会筛，就别做成可点的样子）。 */
  const clickable = dbOn || (cmpOn && !!document.querySelector('#anTbody2'));
  const onKey = (typeof F !== 'undefined' && F && F.navDate) ? F.navDate : '';
  const chips = '<span class="navdist ff-nav-in">' + TT('估值日分布：') +
    keys.map((k) => '<b' + (clickable ? ' class="ndk' + (onKey === k ? ' on' : '') + '" data-navdate="' + k + '"' : '') + '>' +
      (k === 'none' ? TT('无估值日') : k.slice(5).replace('-', '/')) + ' ×' + map[k] + '</b>').join('') +
    (keys.length > 1 && clickable ? '<i class="ndhint">' + TT('（点击只看该日，再点取消）') + '</i>' : '') + '</span>';
  const fn = document.getElementById('ffNavdist');
  if (fn) fn.innerHTML = chips;
  /* 可视化对比页的估值日卡片由 analysis.js 的 renderSrcNoteTop 自己维护（按发行人 + 可点击筛选），
     这里不再覆盖 #srcNoteTop，避免两套状态互相打架。 */
}
window.renderNavDistCard = renderNavDistCard;

/**
 * 历年回报走势图（柱状）
 * 数据全部来自积金局「曆年回報」官方字段，不做任何插值或补全：
 * 缺哪一年就不画哪一根，不会为了使曲线好看而伪造数据。
 */
function calChart(x) {
  const cal = x.cal || {};
  const yrs = Object.keys(cal).filter((y) => cal[y] != null).sort();
  if (yrs.length < 2) {
    return '<div class="chart-box"><div class="chart-empty">' + TT('该基金官网尚未公布足够的历年回报数据，无法绘制走势图') + '</div></div>';
  }
  const UP = '#c0392b';    // 涨（中国市场习惯用红色）
  const DOWN = '#1a7a55';  // 跌（绿色）
  const W = 620, H = 200, PL = 8, PR = 8, PT = 16, PB = 22;
  const vals = yrs.map((y) => cal[y]);
  let max = Math.max.apply(null, vals);
  let min = Math.min.apply(null, vals);
  if (min > 0) min = 0;               // 始终包含 0 基准线
  const pad = (max - min) * 0.18 || 1;
  max += pad; if (min < 0) min -= pad;
  const iw = W - PL - PR, ih = H - PT - PB;
  const bw = iw / yrs.length;
  const barW = Math.min(48, bw * 0.56);
  const y0 = PT + ih * (max / (max - min));   // 0 值对应的 y
  const yOf = (v) => PT + ih * ((max - v) / (max - min));

  let g = '';
  // 横向网格 + 刻度
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const v = max - ((max - min) * i) / ticks;
    const yy = yOf(v);
    g += '<line class="chart-grid" x1="' + PL + '" y1="' + yy.toFixed(1) + '" x2="' + (W - PR) +
      '" y2="' + yy.toFixed(1) + '"/>' +
      '<text class="chart-axis" x="' + (PL + 2) + '" y="' + (yy - 3).toFixed(1) + '">' + v.toFixed(0) + '%</text>';
  }
  // 0 基准线
  if (min < 0 && max > 0) g += '<line class="chart-zero" x1="' + PL + '" y1="' + y0.toFixed(1) +
    '" x2="' + (W - PR) + '" y2="' + y0.toFixed(1) + '"/>';

  yrs.forEach((y, i) => {
    const v = cal[y];
    const cx = PL + bw * (i + 0.5);
    const yv = yOf(v);
    const top = v >= 0 ? yv : y0;
    const h = Math.max(2, Math.abs(y0 - yv));
    g += '<rect class="chart-bar" x="' + (cx - barW / 2).toFixed(1) + '" y="' + top.toFixed(1) +
      '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3" fill="' + (v >= 0 ? UP : DOWN) + '">' +
      '<title>' + TQ('{y} 年　{v}%', { y: esc(y), v: (v >= 0 ? '+' : '') + v.toFixed(2) }) + '</title></rect>';
    g += '<text class="chart-val" x="' + cx.toFixed(1) + '" y="' + (v >= 0 ? (top - 4) : (top + h + 11)).toFixed(1) +
      '" text-anchor="middle" fill="' + (v >= 0 ? UP : DOWN) + '">' + (v >= 0 ? '+' : '') + v.toFixed(2) + '</text>';
    g += '<text class="chart-axis" x="' + cx.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(y) + '</text>';
  });

  const best = yrs.reduce((a, b) => (cal[b] > cal[a] ? b : a), yrs[0]);
  const worst = yrs.reduce((a, b) => (cal[b] < cal[a] ? b : a), yrs[0]);

  return '<div class="chart-box">' +
    '<div class="chart-head">' +
      '<span class="ct">' + TT('历年回报走势（%）') + '</span>' +
      '<span class="cl">' + esc(yrs[0]) + ' – ' + esc(yrs[yrs.length - 1]) + ' ' +
        TQ('共 {n} 个年度　·　最佳 {b} 年 {v1}　·　最差 {w} 年 {v2}', {
          n: yrs.length,
          b: esc(best),
          v1: '<b style="color:' + UP + '">' + (cal[best] >= 0 ? '+' : '') + cal[best].toFixed(2) + '%</b>',
          w: esc(worst),
          v2: '<b style="color:' + DOWN + '">' + cal[worst].toFixed(2) + '%</b>',
        }) +
      '</span>' +
    '</div>' +
    '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" ' +
      'aria-label="' + TQ('该基金 {a} 至 {b} 年历年回报柱状图', { a: esc(yrs[0]), b: esc(yrs[yrs.length - 1]) }) + '">' + g + '</svg>' +
    '<div class="chart-note">' + TT('数据取自积金局「曆年回報」官方字段；缺数据的年度不绘制，不做插值或补全。') + '</div>' +
    '</div>';
}

/** 详情页里的净值大数字 */
function navValHtml(x) {
  if (x.navStatus === 'verified' && x.nav != null) {
    // 无估值日的条目在弹窗内同样加「?」标记（与资料库表格一致）
    const q = x.navAsOf ? ''
      : '<span class="nav-q" data-tip="' + esc(TT('该基金官网把估值日放在动态脚本中生成，静态页面读不到，故只显示净值、不显示估值日；净值本身仍为该官网公布的官方原值。')) + '">?</span>';
    return nf(x.nav, 4) + q;
  }
  if (x.navStatus === 'na') return '<span class="nav-na">' + TT('不适用') + '</span>';
  return '<span class="nav-pending">' + TT('待核实') + '</span>';
}

/** 单位资产净值单元格：已核实按官方值显示，未核实显示「待核实」，官方不提供的显示「不适用」。
    悬浮说明统一走自绘浮层（data-tip）：鼠标悬停 / 点击 / 键盘聚焦都能看到，移动端可点。 */
function navCell(x, noDate) {
  const Q_TIP = TT('该基金官网把估值日放在动态脚本中生成，静态页面读不到，故只显示净值、不显示估值日；净值本身仍为该官网公布的官方原值。');
  if (x.navStatus === 'verified' && x.nav != null) {
    // AMTD 价格页由脚本动态载入（静态回退为旧日期），客户点入核对时需提示等待加载
    const dynTip = /ooogroup/i.test(x.navSourceUrl || '')
      ? ' ' + TT('该来源页的价格由脚本动态载入，请以页面实际显示为准（若未加载完成可能显示较早日期的价格）。')
      : '';
    // 显示保留 4 位小数；官网原值小数位更多时，在悬浮说明里给出原值（透明、可核对）
    const rawStr = String(x.nav);
    const rawTip = (rawStr.split('.')[1] || '').length > 4 ? '　' + TQ('官网原值 {v}', { v: rawStr }) : '';
    /* 2026-11-17（外部核验 A8 / P0）：60 只净值其实是第三方行情（Yahoo）补值，
       却被写成「已核对官方来源」，属于来源误导。此处按 navSrcYahoo/navProvisional 明确标注。 */
    const provTip = (x.navSrcYahoo || x.navProvisional)
      ? TQ('第三方行情补值（Yahoo），待官方源发布后替换；计划来源：{s}', { s: x.navSource || '' })
      : '';
    const tip = provTip ? (provTip + (x.navAsOf ? '　' + TQ('补值截至 {d}', { d: x.navAsOf }) : ''))
      : ((x.navAsOf
        ? TQ('已核对官方来源：{s}　净值截至 {d}', { s: x.navSource || '', d: x.navAsOf })
        : TQ('已核对官方来源：{s}　该基金官网未静态公布估值日', { s: x.navSource || '' })) + rawTip + dynTip);
    // 有净值、但官网未静态公布估值日：加「?」标记 + 悬浮解释（客户最常问「为什么这只没日期」）
    const q = x.navAsOf ? ''
      : '<span class="nav-q" data-tip="' + esc(Q_TIP) + '" aria-label="' + esc(Q_TIP) + '">?</span>';
    /* noDate=true 时不显示净值下方的日期小字（用于「基金分析」页——该页有独立的「更新日期」列） */
    return '<div class="nav-v num" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">' + nf(x.nav, 4) + q + '</div>' +
      (noDate ? '' : '<div class="nav-d">' + (x.navAsOf ? esc(x.navAsOf.slice(5).replace('-', '/')) : '—') + '</div>');
  }
  if (x.navStatus === 'na') {
    /* 2026-11-23（用户要求）：明确写出「利息基金／保证基金／非单位化基金」，并说明不以估算值代替 */
    const t1 = TT('该基金为发行人官网明确不提供单位资产净值的基金（利息基金／保证基金／非单位化基金），故显示「不适用」；本站不以估算值代替。');
    return '<span class="nav-na" data-tip="' + esc(t1) + '" aria-label="' + esc(t1) + '">' + TT('不适用') + '</span>';
  }
  const t2 = TT('未能从受托人／保荐人官网公开页面取得最新净值，为避免出错暂不填值');
  return '<span class="nav-pending" data-tip="' + esc(t2) + '" aria-label="' + esc(t2) + '">' + TT('待核实') + '</span>';
}

/** 文末友情链接（官方数据来源） */
const FRIEND_LINKS = [
  ['积金局 · 强积金基金平台（基金列表）', 'https://mfp.mpfa.org.hk/tch/mpp_list.jsp', '本站基金列表与各项数据的官方来源'],
  ['积金局 · 官方网站', 'https://www.mpfa.org.hk/', '强制性公积金计划管理局'],
  ['积金易平台 · 基金价格', 'https://www.empf.org.hk/page/fund-prices', '官方汇总的各强积金计划基金价格链接'],
];

/** 各计划受托人／保荐人官网基金价格页（首页无数据时使用的静态回退） */
const TRUSTEE_LINKS = [
  ['滙豐強積金智選計劃', 'https://www.hsbc.com.hk/zh-hk/mpf/tool/unit-prices/'],
  ['恒生強積金智選計劃', 'https://www.hangseng.com/zh-hk/personal/insurance-mpf/e-mpf/fund-price-performance/'],
  ['東亞（強積金）計劃', 'https://www.hkbea.com/cgi-bin/rate_mpfcfp.jsp?language=tc'],
  ['我的強積金計劃（中銀保誠）', 'https://www.bocpt.com/homepage/zh-hk/my-choice-mpf/fund-price-enquiry/'],
  ['中銀保誠簡易強積金計劃', 'https://www.bocpt.com/homepage/easy-choice-mpf/fund-price-enquiry/'],
  ['BCT 積金之選', 'https://www.bcthk.com/zh/mpf-orso/fund-information/fund-prices'],
  ['永明彩虹強積金計劃', 'https://www.sunlife.com.hk/zh-hant/investments/mpf-orso-fund-prices-performance/mpf-fund-prices-performance.type-MPF/'],
  ['友邦強積金優選計劃', 'https://www.aia.com.hk/zh-hk/products/mpf/list'],
  ['萬全強制性公積金計劃', 'https://www.yflife.com/tc/Hong-Kong/Corporate/MPF/Fund-Price-History/'],
  ['交通銀行愉盈退休強積金計劃', 'https://www.bocomtrust.com.hk/BankCommSite/shtml/trust/tw/2600764/2600904/2600905/list.shtml?channelId=2600764'],
  ['中國人壽強積金集成信託計劃', 'https://trustee.chinalife.com.hk/mpf/dailyPrices?request_locale=zh_TW'],
  ['富達退休集成信託', 'https://www.fidelity.com.hk/zh/our-funds/mpf'],
];

function li(a) {
  // a[0] 为链接标题（多为界面文案，走翻译；受托人计划名等数据值查不到词条会原样返回）
  const href = String(a[1] || '').trim();
  const text = esc(TT(a[0])) + (a[2] ? '<span>' + esc(a[2]) + '</span>' : '');
  /* 2026-10-29（5.0）：URL 为空时绝不渲染 <a>——空的 href 会让浏览器跳回当前页，
     用户点「宏利」却留在本站，看起来像链接坏了。改为纯文本并标注「暂无官网链接」。 */
  if (!/^https?:\/\//i.test(href)) {
    return '<li class="fr-nolink"><span class="fr-t">' + text + '</span></li>';
  }
  return '<li><a href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a></li>';
}

/* 2026-10-29（5.0）：来源官网页面自愈——navStat 里的 page 缺失或非法时，
   用人工核定的 /api/source-pages 补齐；避免空 href 把用户带回本站。 */
function srcPage(s) {
  const p = String(s.page || s.url || '').trim();
  if (/^https?:\/\//i.test(p)) return p;
  const name = String(s.label || s.name || '');
  const hit = (window.__SRC_PAGES || []).find((x) => x && x.match && name.indexOf(x.match) >= 0);
  return hit ? hit.url : '';
}

function renderFriends() {
  const ns = DATA.navStat;
  // 优先使用 `page`（官网人类可读页面）；个别来源的 `url` 是 JSON 接口，直接点击只会看到原始数据
  /* 2026-10-29（5.0）修：sources 的字段是 n（不是 count），且 page 为 2026-10-29 起由 merge-nav 回填；
     两者缺失时会渲染出「undefined 条」和空 href（点宏利跳回本站的根因）。 */
  const src = (ns && ns.sources && ns.sources.length)
    ? ns.sources.map((s) => {
      const n = (s.n != null ? s.n : s.count);
      const bits = [s.asOf ? TQ('净值截至 {d} · {n} 条', { d: s.asOf, n: n }) : TQ('{n} 条', { n: n })];
      if (s.cadenceNote) bits.push(TT(s.cadenceNote));
      /* 2026-11-03（第三十三轮，链接核验）：宏利／富達官网对部分网络返回 Access Denied，
         这里如实标注一句，避免用户以为是本站链接写错。 */
      const pg = srcPage(s);
      if (/manulife\.com\.hk|fidelity\.com\.hk/.test(pg)) bits.push(TT('官网可能限制部分网络访问'));
      return [s.label || s.name, pg, bits.join(' · ')];
    })
    : TRUSTEE_LINKS.map((t) => [t[0], t[1], '']);
  /* 2026-10-29（5.0）：AMTD 的净值走 etnet，不会单独出现在 sources 里，
     但友链 4×4 网格正好空一位，补上其官网「每季基金概览」入口。 */
  if (src.length && !src.some((r) => /ooogroup/.test(String(r[1] || '')))) {
    src.push(['AMTD（尚乘）官网 · 每季基金概览', 'https://www.ooogroup.xyz/locales/hk/mpf-3', TQ('{n} 条 · 季更', { n: 16 })]);
  }
  document.querySelectorAll('.friend-links').forEach((box) => {
    box.innerHTML =
      '<div class="fr-title">' + TT('友情链接 · 官方数据来源') + '</div>' +
      '<ul class="fr-list">' + FRIEND_LINKS.map((x) => li([TT(x[0]), x[1], TT(x[2])])).join('') + '</ul>' +
      '<div class="fr-sub">' + TT('各计划受托人／保荐人官网基金价格页（单位资产净值核对来源）') + '</div>' +
      '<ul class="fr-list fr-sm">' + src.map((x) => li([TT(x[0]), x[1], x[2]])).join('') + '</ul>';
  });
  /* 映射表未到货时先拉一次，到货后重绘完成自愈（只拉一次，避免循环） */
  if (!window.__SRC_PAGES) {
    window.__SRC_PAGES = [];
    fetch('/api/source-pages')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j && j.sources) { window.__SRC_PAGES = j.sources; renderFriends(); } })
      .catch(() => {});
  }
  // 未加载全量数据的页面（如首页），补拉轻量状态接口以呈现带核对日期的完整来源
  if (!(ns && ns.sources && ns.sources.length)) {
    fetch('/api/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => {
        if (!st || !st.navStat || !st.navStat.sources || !st.navStat.sources.length) return;
        DATA.navStat = st.navStat;
        renderFriends();
      })
      .catch(() => {});
  }
}

/* ---------- 格式化 ---------- */
function nf(v, d, dash) {
  if (v == null || v === '' || Number.isNaN(v)) return dash === undefined ? '—' : dash;
  return Number(v).toLocaleString('zh-CN', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
}
/** 费用展示：官网为区间（1.18 – 1.92）或「最高 x」时，按官网原文形式显示；否则正常数值。
 *  more 来自数据字段 feeMore（见 scraper.js 的 fee() 解析）。 */
function feeText(v, more) {
  if (more && more.cap) return TT('最高') + ' ' + nf(more.max, 2);
  if (more && more.min != null && more.max != null && more.max !== more.min) return nf(more.min, 2) + ' – ' + nf(more.max, 2);
  return nf(v, 2);
}
/** 费用悬浮说明（注明官网原文形式） */
function feeTip(label, more) {
  if (!more) return '';
  if (more.cap) return TQ('官网原文：{k}「最高 {v}% p.a.」', { k: label, v: nf(more.max, 2) });
  return TQ('官网原文：{k}「{a}% – {b}% p.a.」', { k: label, a: nf(more.min, 2), b: nf(more.max, 2) });
}

function pct(v, d) {
  if (v == null) return '—';
  const s = nf(v, d === undefined ? 2 : d);
  return (v > 0 ? '+' : '') + s + '%';
}
/* 2026-10-29（5.0）：长周期指标为空时，说明「为什么是 —」——成立不足 N 年，或源站未披露。
   仅用于悬浮提示，不改变单元格显示（仍为 —）。 */
function naWhy(x, years, label) {
  const launch = x && x.launch ? new Date(String(x.launch).replace(/\//g, '-')) : null;
  if (launch && isFinite(launch.getTime())) {
    const yrs = (Date.now() - launch.getTime()) / (365.25 * 864e5);
    if (yrs < years) {
      return TQ('该基金于 {d} 推出，成立不足 {n} 年，暂无{label}数据。', {
        d: x.launch, n: years, label: label,
      });
    }
  }
  return TQ('官方尚未披露{label}数据（可能因成立时间不足或源站未提供），本站不做推算。', { label: label });
}
window.naWhy = naWhy;
function cls(v) {
  if (v == null) return 'flat';
  return v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
}
function esc(s) {
  let out = String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* 2026-10-31（领导要求）：简体模式下数据原文（基金名/持仓名/积金局文案）彻底繁转简 */
  if (window.__t2sActive && window.t2s) out = window.t2s(out);
  return out;
}
/* 2026-11-02（第二十二轮，致命 bug 修复）：属性里的「身份值」不能做繁转简。
   esc() 会在简体模式下把「銀聯信託」转成「银联信托」，一旦写进 data-t / data-trustee
   再读回来与数据原文比对就永远不相等 —— 可视化对比点「银联信托」显示 0 条、东亚/中银保诚/
   友邦/万通/中国人寿同样命中。身份值一律走 escA（只做 HTML 转义，不动字）。 */
function escA(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
window.escA = escA;
function riskTag(r) {
  /* 2026-10-29：积金局对成立不足三年（未评级）的基金写 n.a.，本站随之显示 n.a. 并给悬浮说明；
     原先显示「—」会被误读为本站缺数据 */
  if (r == null) {
    const tip = MPF_RISK.naTip();
    return '<span class="risk-na" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">n.a.</span>';
  }
  const tip = MPF_RISK.tip(r);
  return '<span class="risk r' + r + '" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">' + r + '</span>';
}
function uniq(arr) {
  return Array.from(new Set(arr.filter((x) => x != null && x !== '')));
}

/* ---------- 搜索归一化：简繁互通 + 英文名（2026-10-13） ----------
 * · 简繁：public/zhmap.js 提供「繁→简」逐字映射（仅收录数据中出现的字），
 *   搜索时把查询与命中文本都折算为简体再比对，输简体/繁体均可命中；
 * · 英文：/api/names-en 提供积金局英文版基金/计划/受托人名（按 cf_id 关联），
 *   首次输入时懒加载，不拖慢首屏。 */
let __NAMES_EN = null, __NAMES_EN_P = null;
function ensureNamesEn() {
  if (!__NAMES_EN_P) {
    /* 2026-11-23：A 站接口要分享码，不带会 403 → 英文基金名永远出不来 */
    let __sc = '';
    try { __sc = new URLSearchParams(location.search).get('sharecode') || ''; } catch (e) { __sc = ''; }
    __NAMES_EN_P = fetch('/api/names-en' + (__sc ? '?sharecode=' + encodeURIComponent(__sc) : ''), { cache: 'default' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { __NAMES_EN = (j && j.funds) || null; window.__mpfNamesEn = __NAMES_EN; return __NAMES_EN; })
      .catch(() => null);
  }
  return __NAMES_EN_P;
}
/** 繁体→简体 逐字折算（无映射的字符原样保留） */
function toSimp(s) {
  const m = window.ZH_MAP;
  const t = String(s == null ? '' : s);
  if (!m) return t;
  let out = '';
  for (const ch of t) out += m[ch] || ch;
  return out;
}
/** 基金搜索命中判定：查询与「基金名+计划+受托人+类别+英文名」的归一化文本比对 */
function fundMatch(x, kwNorm) {
  if (!kwNorm) return true;
  const hay = toSimp((x.fundBase || '') + ' ' + (x.fund || '') + ' ' + (x.scheme || '') + ' ' +
    (x.trustee || '') + ' ' + (x.typeFull || '') + ' ' + (x.unit || '')).toLowerCase();
  let en = '';
  if (__NAMES_EN && __NAMES_EN[x.id]) {
    const e = __NAMES_EN[x.id];
    en = ((e.fund || '') + ' ' + (e.scheme || '') + ' ' + (e.trustee || '')).toLowerCase();
  }
  const kw = String(kwNorm).toLowerCase();
  return hay.indexOf(kw) >= 0 || (en && en.indexOf(kw) >= 0);
}
window.ensureNamesEn = ensureNamesEn;
window.toSimp = toSimp;
window.fundMatch = fundMatch;

/* 2026-11-01（6.0）：英文名显示——官方英文名表 names-en（按基金 id），
   英文模式下表格/详情/榜单统一用英文名；受托人用官方英文品牌名。 */
const TRUSTEE_EN = {
  HSBC: 'HSBC', 中國人壽: 'China Life', 中銀保誠: 'BOC-Prudential', 交通: 'BOCOM', 友邦信託: 'AIA',
  宏利: 'Manulife', 東亞: 'BEA', 永明: 'Sun Life', '渣打信托': 'Standard Chartered', '渣打信託': 'Standard Chartered', 萬通: 'YF Life', 銀聯信託: 'BCT',
};
function isEn() { return (document.documentElement.lang || '').indexOf('en') === 0; }
/* /api/market 的榜单只给中文名、没有 id：用当前基金表反查 id 后再取英文名 */
function nameIdOf(x) {
  if (!x) return '';
  if (x.id != null) return String(x.id);
  const key = x.fund || x.fundBase;
  if (!key) return '';
  if (!window.__zhNameId) {
    const m = {};
    (DATA.funds || []).forEach((f) => { if (f.fund) m[f.fund] = f.id; if (f.fundBase && m[f.fundBase] == null) m[f.fundBase] = f.id; });
    window.__zhNameId = m;
  }
  return window.__zhNameId[key] || '';
}
function fundDisplayName(x) {
  if (!x) return '';
  if (isEn() && window.__mpfNamesEn) {
    const e = window.__mpfNamesEn[String(nameIdOf(x))];
    if (e && e.fund) return e.fund;
  }
  /* 2026-11-23（用户要求一次性修好英文基金名）：任何一次英文渲染发现名表还没到货，
     就主动补拉一次；到货后发 mpf:names，各表自行重绘。这样不再依赖 mpf:lang 的时序。 */
  if (isEn() && !window.__mpfNamesEn && typeof window.ensureNamesEnReady === 'function') {
    try { window.ensureNamesEnReady(); } catch (e) { /* 忽略 */ }
  }
  return x.fundBase || x.fund || '';
}
function schemeDisplay(x) {
  if (!x) return '';
  if (isEn() && window.__mpfNamesEn) {
    const e = window.__mpfNamesEn[String(x.id)];
    if (e && e.scheme) return e.scheme;
  }
  return x.scheme || '';
}
function trusteeDisplay(t) {
  if (!isEn() || !t) return t || '';
  return TRUSTEE_EN[t] || TRUSTEE_EN[toSimp(t)] || t;
}
/* 完整名（含 A/T 类别后缀）：首页榜单、MPFA 榜单没有单位标签，必须用全名区分 */
function fundFullName(x) {
  if (!x) return '';
  if (isEn() && window.__mpfNamesEn) {
    const e = window.__mpfNamesEn[String(nameIdOf(x))];
    if (e && e.fund) return e.fund;
  }
  return x.fund || x.fundBase || '';
}
window.fundDisplayName = fundDisplayName;
/* 2026-11-23：英文名表「按需补拉」入口（fundDisplayName 命中缺失时调用） */
window.ensureNamesEnReady = function () {
  /* 2026-11-24（用户反馈切英文卡死/页面无响应）：原来每个单元格都会触发一次，
     名表失败（返回 null）时 .then 立刻执行 → __onRefresh → 重绘 → 又触发……
     形成微任务死循环把主线程锁死。这里加「只试一次 + 只有真到货才重绘」。 */
  if (!isEn() || window.__mpfNamesEn || window.__namesEnTried) return;
  window.__namesEnTried = 1;
  ensureNamesEn().then((j) => {
    if (!j) return;                       /* 没拿到数据：静默放弃，不再重绘 */
    if (window.__onRefresh) window.__onRefresh();
    document.dispatchEvent(new Event('mpf:names'));
  }).catch(() => {});
};
window.fundFullName = fundFullName;
window.schemeDisplay = schemeDisplay;
window.trusteeDisplay = trusteeDisplay;
window.isEnLang = isEn;
/* 英文模式才加载英文名表（约 50KB），切到英文时补加载并重绘 */
function maybeNamesEn() { if (!isEn()) return; window.__namesEnTried = 1; ensureNamesEn().then(() => { const f = () => { if (window.__onRefresh) window.__onRefresh(); document.dispatchEvent(new Event('mpf:names')); }; f(); setTimeout(f, 900); }); }
document.addEventListener('mpf:lang', maybeNamesEn);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', maybeNamesEn);
else maybeNamesEn();

/* ---------- 排序：点击表头切换升/降 ---------- */
/* 表头排序：三态（2026-10-22 用户要求）
   ① 第一次点击 → 按该列默认方向（多为「最大在前」= 降序）
   ② 再点同一列 → 反向（「最小在前」= 升序）
   ③ 第三次点击 → 取消排序，恢复页面默认顺序（名次/规模）
   绑定时的 state 即为「默认顺序」，取消时还原。 */
function makeSorter(thList, state, onSort, defaultSort) {
  /* defaultSort：页面真正的默认序（不随当前列漂移），第三下「取消」回到它 */
  const D0 = defaultSort ? { key: defaultSort.key, dir: defaultSort.dir } : { key: state.key, dir: state.dir };
  /* 2026-11-01（6.0）：只负责把「当前排序状态」画到表头。
     renderThead 每次重绘都会重建 th，旧标记随之丢失 → 绑定后必须立即再画一次，
     否则点完列后所有箭头都回到 ↕，用户看不出当前按哪列排。 */
  const markActive = () => {
    thList.forEach((o) => {
      o.classList.remove('sorted');
      const a = o.querySelector('.arrow');
      if (a) a.textContent = '↕';
      if (o.hasAttribute('data-k')) o.setAttribute('aria-sort', 'none');
    });
    /* 2026-11-14（第三轮独立核验 D-04）：取消态要能被看见。
       资料库默认列就是「规模降序」，第三下点击原来把状态复位成 size+desc，
       与「正在按规模降序」完全一样 → 箭头永远 ↓、aria-sort 永远 descending，
       用户无法判断排序到底生效还是已取消。用 cancelled 标记区分：
       顺序仍回默认（D0），但所有表头回到 ↕ / aria-sort=none。 */
    const act = state.cancelled ? null : (state.key || D0.key);
    thList.forEach((o) => {
      if (act && o.dataset.k === act) {
        o.classList.add('sorted');
        const a = o.querySelector('.arrow');
        if (a) a.textContent = state.dir === 'asc' ? '↑' : '↓';
        if (o.hasAttribute('data-k')) o.setAttribute('aria-sort', state.dir === 'asc' ? 'ascending' : 'descending');
      }
    });
  };
  const paint = () => {
    markActive();
    /* 表头排序与「排名维度」卡片互斥：表头动过之后，卡片不再显示选中态 */
    const tabs = document.querySelector('#selfTabs');
    if (tabs) tabs.querySelectorAll('.st').forEach((n) => { n.classList.remove('on'); n.classList.remove('asc'); });
    /* 2026-10-31：维度改下拉后，表头排序同样把下拉复位；
       2026-11-01（6.0）：默认项现在是「基金规模」（value=size），不再有「无」；
       当前排序列若在维度清单里就显示它，否则回落到基金规模（避免出现空选项） */
    /* 2026-11-02（第十八轮）：表头排序把「排名维度」复位为单列，并同步按钮文案 */
    if (window.__dimFromHeader) window.__dimFromHeader(state.key || D0.key, state.dir);
    else window.__dimActive = false;
  };
  markActive();   /* 新建/重建表头后立刻标记当前列 */
  thList.forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.k;
      if (!key) return;
      const first = th.dataset.defdir === 'asc' ? 'asc' : 'desc';
      const second = first === 'asc' ? 'desc' : 'asc';
      if (state.cancelled || state.key !== key) {
        state.key = key;
        state.dir = first;
        state.cancelled = false;
      } else if (state.dir === first) {
        state.dir = second;
      } else {
        state.key = D0.key;      // ③ 取消：回默认顺序
        state.dir = D0.dir;
        state.cancelled = true;  // 但表头不再显示「已按该列排序」
        paint();
        onSort();
        return;
      }
      paint();
      th.classList.add('sorted');
      const a2 = th.querySelector('.arrow');
      if (a2) a2.textContent = state.dir === 'asc' ? '↑' : '↓';
      th.setAttribute('aria-sort', state.dir === 'asc' ? 'ascending' : 'descending');
      onSort();
    });
  });
}

function sortRows(rows, key, dir) {
  const s = dir === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => {
    let x = a[key];
    let y = b[key];
    const xn = x == null || x === '';
    const yn = y == null || y === '';
    if (xn && yn) return 0;
    if (xn) return 1; // 空值永远排最后
    if (yn) return -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * s;
    x = String(x);
    y = String(y);
    return x.localeCompare(y, 'zh-Hans-CN') * s;
  });
}

/* ---------- 表格双滚动条：顶部滚动条与表格容器同步 ---------- */
function initDualScroll(scrollSel, topSel, ghostSel) {
  const ts = document.querySelector(scrollSel);
  const top = document.querySelector(topSel);
  const ghost = document.querySelector(ghostSel);
  if (!ts || !top || !ghost) return;
  function syncWidth() {
    ghost.style.width = ts.scrollWidth + 'px';
    top.style.display = ts.scrollWidth > ts.clientWidth + 4 ? '' : 'none';
  }
  ts.addEventListener('scroll', () => { top.scrollLeft = ts.scrollLeft; });
  top.addEventListener('scroll', () => { ts.scrollLeft = top.scrollLeft; });
  window.addEventListener('resize', syncWidth);
  window.__syncTableScroll = syncWidth;
  syncWidth();
  setTimeout(syncWidth, 400);
}

/* ---------- 头部 ---------- */
function mountHeader(active) {
  /* 2026-10-31：合并页（资料库内含可视化对比板块）导航高亮按当前 hash 自判，
     避免语言切换重挂导航时回退到脚本加载时捕获的旧板块 */
  if (typeof document !== 'undefined' && document.getElementById('dbSec') && document.getElementById('anSec')) {
    active = ((location.hash || '') === '#cmp' || (location.hash || '') === '#an') ? 'an' : 'db';
  }
  /* 2026-10-26 修 Pages 子路径 404：全部改相对路径（WorkBuddy 根路径与 Pages /-/ 子路径两站通用） */
  const navs = [
    ['home.html', '首页', 'home'],
    ['index.html', '强积金资料库', 'db'],
  ];
  const tb = (k) => (typeof window.t === 'function' ? window.t(k) : k);
  /* 2026-11-02（第二十六轮，用户要求）：侧栏已成为全站导航，页头不再重复放页面切换链接 */
  const navEl = document.querySelector('.nav');
  if (navEl) {
    navEl.innerHTML = document.querySelector('.db-side') ? '' :
      navs.map((n) => '<a href="' + n[0] + '" class="' + (active === n[2] ? 'on' : '') + '">' + tb(n[1]) + '</a>').join('');
  }
  const btn = document.querySelector('.btn-refresh');
  if (btn && !btn.__bound) {
    btn.__bound = 1;
    btn.addEventListener('click', () => refreshData(window.__onRefresh));
  }
  if (!window.__navLangBound) {
    window.__navLangBound = 1;
    document.addEventListener('mpf:lang', () => mountHeader(active));
  }
}

/* 状态行静态占位按当前语言初始化（英文/繁体界面不闪现中文）。
   注意：该元素不能加 data-i18n 属性——缓存命中时 i18n 引擎会把动态状态文本
   打回静态值（此前专门排查过，见页面 HTML 注释）。 */
function localizeStatusPlaceholder() {
  const el = document.querySelector('.upd .t');
  if (!el) return;
  const s = el.textContent || '';
  if (s.indexOf('加载中') >= 0 || s.indexOf('加載中') >= 0 || s.indexOf('Loading') >= 0) {
    el.textContent = TT('数据加载中…');
  }
}
localizeStatusPlaceholder();
document.addEventListener('mpf:lang', localizeStatusPlaceholder);

/* 自算指标（/api/navperf）懒加载：详情小窗与详情页共用同一份缓存 */
let __perfReq = null;
window.ensurePerf = function () {
  if (window.__PERF) return Promise.resolve(window.__PERF);
  if (window.TREND && window.TREND.ensurePerf) {
    return window.TREND.ensurePerf().then((j) => { window.__PERF = j; return j; }).catch(() => null);
  }
  if (!__perfReq) {
    /* 2026-11-17（用户要求）：这里原来直接用 fetch，与别处的 fetchJSON('/api/navperf')
       各发一次（首屏重复 46KB）。改走同一缓存入口，命中即复用。 */
    __perfReq = (typeof window.fetchJSON === 'function'
      ? window.fetchJSON('/api/navperf', 'navperf')
      : fetch('/api/navperf', { cache: 'default' }).then((r) => (r.ok ? r.json() : null)))
      .then((j) => { window.__PERF = j; return j; })
      .catch(() => null);
  }
  return __perfReq;
};

/* 近 1 年排名：同类 = 同一「基金种类 - 细类」，按官网净值近 1 年涨幅降序 */
window.mpfSelfRank = function (id, y1) {
  if (y1 == null) return null;
  const list = (DATA && DATA.funds) || [];
  const pf = (window.__PERF && window.__PERF.funds) || {};
  const f = list.find((z) => z.id === id);
  const peers = list.filter((z) => pf[z.id] && pf[z.id].y1 != null);
  if (!f || !peers.length) return null;
  const rk = (arr) => arr.filter((z) => pf[z.id].y1 > y1).length + 1;
  const same = peers.filter((z) => z.subtype === f.subtype && z.type === f.type);
  return { sub: rk(same), subAll: same.length, all: rk(peers), allAll: peers.length };
};

/* ================= 基金详情统一渲染（2026-10-20 v4） =================
 * 小窗（#mBody）与「放大」视图（index.html#cmp 内 #anDetail）共用同一份 HTML 与同一个顺序，
 * 保证「放大 = 纯粹放大」：不多模块、不换顺序，只是版心更宽。
 * 顺序（用户 2026-10-20 定稿）：
 *   ① 表头：醒目价格 + 资产类别 / 3年表现 / 3年波幅 / 收费（含同类星级）
 *   ② 对比基金走势（小标题保留，组件本身不再渲染「净值走势｜导出｜分享」行）
 *   ③ 净值来源说明（紧跟走势图）
 *   ④ 基金详细信息（费用并入，不再单列模块）
 *   ⑤ 自算指标（小标题含同类排名与数据截止日）
 *   ⑥ 累计表现（小标题含来源与截止日）
 *   ⑦ 历年回报
 *   ⑧ 十大持仓 / 投资组合分布（放最后）
 */
let __tperfReq = null;
window.ensureTPerf = function () {
  if (window.__TPERF) return Promise.resolve(window.__TPERF);
  if (!__tperfReq) {
    __tperfReq = fetch('/api/trustee-perf', { cache: 'default' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { window.__TPERF = j; return j; })
      .catch(() => null);
  }
  return __tperfReq;
};

/* 同类星级：5 星 = 同类最好。同类口径 = 同一「基金种类」；样本 < 6 只不给星（避免误导）。 */
function fdStars(id, pick, lowerBetter) {
  const P = window.__PERF;
  if (!P || !P.funds) return '';
  const me = (DATA.funds || []).find((f) => String(f.id) === String(id));
  if (!me) return '';
  const v = pick(me);
  if (v == null || !isFinite(v)) return '';
  const peers = (DATA.funds || [])
    .filter((f) => f.type === me.type)
    .map((f) => pick(f))
    .filter((w) => w != null && isFinite(w));
  if (peers.length < 6) return '';
  const better = peers.filter((w) => (lowerBetter ? w < v : w > v)).length;
  const n = Math.max(1, Math.min(5, 5 - Math.floor((better / peers.length) * 5)));
  const tip = TQ('同类「{t}」{n} 只中排第 {r} 位（{p} 分位），星级仅作同类别横向参考。', {
    t: typeLabel(me.type), n: peers.length, r: better + 1,
    p: Math.round((better / peers.length) * 100) + '%',
  });
  return '<span class="fd-stars" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">' +
    '<i>' + '★'.repeat(n) + '</i>' + '☆'.repeat(5 - n) + '</span>';
}

/** 表头：醒目价格 + 其他重要信息（对齐积金局基金页表头的信息密度） */

/* 2026-11-22（用户要求）：详情页「发行人未发布」徽标 —— 按全站估值日序列判断落后级数。
   1 级 = T+1，正常；≥2 级才提示，避免把正常节奏标成异常。 */
function navLagSteps(asOf) {
  if (!asOf) return 0;
  const all = (typeof DATA !== 'undefined' && DATA && DATA.funds) || [];
  const dates = Array.from(new Set(all.map((f) => f.navAsOf).filter(Boolean))).sort().reverse();
  const i = dates.indexOf(asOf);
  return i < 0 ? 0 : i;
}


function lateTag(x) {
  if (!x || !x.navAsOf || x.navStatus !== 'verified') return '';
  const steps = navLagSteps(x.navAsOf);
  if (steps < 2) return '';
  const tip = TQ('发行人官网最新净值只公布到 {d}（落后 {n} 个估值日）；本站不插值、不前值填充。',
    { d: x.navAsOf, n: steps });
  return '<span class="fd-late" title="' + esc(tip) + '">' + TT('发行人未发布') + '</span>';
}

function fdHead(x, pf) {
  const hasNav = x.navStatus === 'verified' && x.nav != null;
  const price = hasNav ? nf(x.nav, 4) : (x.navStatus === 'na' ? TT('不适用') : TT('待核实'));
  const asof = hasNav && x.navAsOf ? TQ('截至 {d}', { d: x.navAsOf }) : (hasNav ? TT('估值日未公布') : '');
  const rng = (pf && pf.hi52)
    ? TQ('52周波幅 {a} – {b}', { a: nf(pf.hi52.lo, 2), b: nf(pf.hi52.hi, 2) })
    : '';
  const y3 = pf ? pf.y3 : null;
  const vol3 = pf ? pf.vol3 : null;
  const pickY3 = (f) => { const p = window.__PERF && window.__PERF.funds && window.__PERF.funds[String(f.id)]; return p ? p.y3 : null; };
  const pickVol = (f) => { const p = window.__PERF && window.__PERF.funds && window.__PERF.funds[String(f.id)]; return p ? p.vol3 : null; };
  return '<div class="fd-head" id="fdHead">' +
    '<div class="fd-price">' +
      '<div class="fd-k">' + TT('价格（HKD）') + '</div>' +
      (asof ? '<div class="fd-asof">' + asof + lateTag(x) + '</div>' : '') +
      '<div class="fd-v">' + price + '</div>' +
      (rng ? '<div class="fd-range">' + rng + '</div>' : '') +
    '</div>' +
    '<div class="fd-cell">' +
      '<div class="fd-k">' + TT('资产类别') + '</div>' +
      '<div class="fd-v2 fd-type">' + esc(typeLabel(x.type || x.typeFull)) + '</div>' +
      (x.subtype ? '<div class="fd-s">' + esc(x.subtype) + '</div>' : '') +
    '</div>' +
    '<div class="fd-cell">' +
      '<div class="fd-k">' + TT('表现（3年回报）') + '</div>' +
      '<div class="fd-v2 ' + cls(y3) + '">' + (y3 == null ? '—' : pct(y3)) + '</div>' +
      fdStars(x.id, pickY3, false) +
    '</div>' +
    '<div class="fd-cell">' +
      '<div class="fd-k">' + TT('风险指标（3年波幅）') + '</div>' +
      '<div class="fd-v2">' + (vol3 == null ? '—' : nf(vol3, 2) + '%') + '</div>' +
      fdStars(x.id, pickVol, true) +
    '</div>' +
    '<div class="fd-cell">' +
      '<div class="fd-k">' + TT('收费（基金开支比率）') + '</div>' +
      '<div class="fd-v2">' + (x.fer == null ? '—' : nf(x.fer, 2) + '%') + '</div>' +
      fdStars(x.id, (f) => f.fer, true) +
    '</div>' +
  '</div>';
}

/** 净值来源说明（独立成段，紧跟走势图） */
function fdNavSrc(x) {
  if (!((x.navStatus === 'verified' && x.nav != null) || x.navStatus === 'na')) return '';
  return '<div class="nav-srcnote">' +
    (x.navStatus === 'na'
      ? TQ('该基金为官方注明不提供单位资产净值的保证基金／非单位化基金（来源：{s}），可前往官方页面核对。', { s: esc(x.navSource || TT('发行方官网')) })
      : ((x.navSrcYahoo || x.navProvisional)
        ? '<span class="hl-src hl-prov">' + TQ('第三方行情补值（Yahoo），待官方源发布后替换（计划来源：{s}）。', { s: esc(x.navSource || TT('发行方官网')) }) + '</span>'
        : '') +
      (x.navAsOf
        ? TQ('该净值取自<b>{s}</b>，估值日 <b>{d}</b>；页面其余各项指标取自积金局基金资讯表（资料截至 {a}）。', { s: esc(x.navSource || TT('发行方官网')), d: esc(x.navAsOf), a: esc((DATA && DATA.dataAsOf) || TT('官网最新公布日')) })
        : TQ('该净值取自<b>{s}</b>，其官网未静态公布估值日；页面其余各项指标取自积金局基金资讯表（资料截至 {a}）。', { s: esc(x.navSource || TT('发行方官网')), a: esc((DATA && DATA.dataAsOf) || TT('官网最新公布日')) }))) +
    (x.navSourceUrl ? '<a class="srcbtn" href="' + esc(x.navSourceUrl) + '" target="_blank" rel="noopener"' +
      (/fidelity\.com\.hk|manulife\.com\.hk/.test(x.navSourceUrl) ? ' title="' + TT('该官网有反爬，若打不开请在浏览器地址栏直接访问') + '"' : '') +
      '>' + TT('打开官方页面核对') + ' ↗</a>' : '') +
    /* 2026-10-23（核验报告 v2 中）：来源长期未更新的基金在详情弹窗也要标出 */
    (x.navStale ? '<span class="hl-src hl-stale" style="margin-left:8px">' + TQ('来源已 {n} 天未更新', { n: Math.round((Date.now() - new Date(x.navAsOf + 'T00:00:00').getTime()) / 864e5) }) + '</span>' : '') +
    (x.id ? '<a class="srcbtn srcbtn-green" href="https://mfp.mpfa.org.hk/mobile/tch/cf_detail.jsp?cf_id=' + esc(x.id) + '" target="_blank" rel="noopener">' + TT('积金局基金详情') + ' ↗</a>' : '') +
    (/中國人壽|中国人寿/.test((x.navSource || '') + (x.trustee || '')) ? '<span class="src-note-inline">' + TT('中国人寿官网公布的是「卖出价」，本站净值取该值（其买入价通常与卖出价相同）。') + '</span>' : '') +
    '</div>';
}

/** 基金详细信息（基本信息 + 投资目标与类别 + 费用及收费，费用并入不再单列） */
function fdBasic(x) {
  const kv = (k, v) => '<div class="bcell"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>';
  const sizeYi = x.size == null ? null : x.size / 100;
  const left =
    '<div class="an-col">' +
      '<div class="ac-title">' + TT('基金与管理') + '</div>' +
      '<div class="ac-kv">' +
        kv(TT('受托人'), esc(x.trustee)) +
        kv(TT('所属计划'), esc(x.scheme)) +
        kv(TT('单位类别'), x.unit ? esc(x.unit) + ' ' + TT('类单位') : TT('单一类别')) +
        kv(TT('推出日期'), esc(x.launch)) +
        kv(TT('基金规模（亿港元）'), sizeYi == null ? '<span class="risk-na" data-tip="' + esc(TT('积金局未公布该基金规模（新基金或官方未披露），故显示 n.a.，并非本站缺少数据。')) + '">n.a.</span>' : nf(sizeYi, 2)) +
        kv(TT('最近期基金开支比率'), x.fer == null ? '—' : nf(x.fer, 2) + '%') +
      '</div>' +
    '</div>';
  const right =
    '<div class="an-col">' +
      '<div class="ac-title">' + TT('投资目标与类别') + '</div>' +
      '<div class="ac-kv">' +
        kv(TT('基金类别'), esc(typeLabel((window.splitFundType(x) || {}).cat || x.type))) +
        kv(TT('细类'), esc(typeLabel((window.splitFundType(x) || {}).sub || '') || '—')) +
        kv(TT('风险级别'), (x.risk == null ? riskTag(null) : riskTag(x.risk) + ' <span class="rk-lbl">' + MPF_RISK.label(x.risk) + '</span>')) +
      '</div>' +
      '<p class="ac-note">' + TT('各成分基金的投资目标与投资政策以计划说明书及官方基金页面为准；本页类别描述取自积金局基金资讯表。') + '</p>' +
    '</div>';
  const feeCell = (k, v, more) => '<th>' + k + '</th><td class="num">' + feeText(v, more) + '</td>';
  const fees =
    '<div class="fd-fees">' +
      '<div class="ac-title fee-title">' + TT('费用及收费（% p.a.）') + '</div>' +
      '<table class="kv-tbl"><tbody>' +
        '<tr>' + feeCell(TT('基金管理费'), x.mgmtFee, x.feeMore && x.feeMore.mgmtFee) +
          feeCell(TT('受托人费／保管人费'), x.trusteeFee, x.feeMore && x.feeMore.trusteeFee) + '</tr>' +
        '<tr>' + feeCell(TT('积金易平台费'), x.empfFee, x.feeMore && x.feeMore.empfFee) +
          feeCell(TT('成员服务费'), x.sponsorFee, x.feeMore && x.feeMore.sponsorFee) + '</tr>' +
        '<tr>' + feeCell(TT('投资管理费'), x.investFee, x.feeMore && x.feeMore.investFee) +
          feeCell(TT('保证费'), x.guaranteeFee, x.feeMore && x.feeMore.guaranteeFee) + '</tr>' +
        '<tr><th>' + TT('最近期基金开支比率') + '</th><td class="num">' + (x.fer == null ? '—' : nf(x.fer, 2) + '%') + '</td><th></th><td></td></tr>' +
      '</tbody></table>' +
      '<p class="fee-note">' + TT('部分基金收费在官网以区间或「最高」形式公布（如 1.18 – 1.92%、最高 0.68%），此处按官网原文显示；实际收费以计划说明书为准。') + '</p>' +
    '</div>';
  return '<div class="sect-title">' + TT('基金详细信息') + '</div>' +
    '<div class="an-two">' + left + right + '</div>' + fees;
}

/** 单位类别明细（同一基金多个单位类别时才有） */
function fdUnits(x) {
  const units = x.units || [];
  if (units.length < 2) return '';
  const repId = units.slice().sort((a, b) => ((b.size || 0) - (a.size || 0)))[0].cfId;
  return '<div class="fd-units">' +
    '<div class="ac-title">' + TT('单位类别明细') + '</div>' +
    '<div class="unit-wrap"><table class="unit-tb"><thead><tr>' +
      '<th>' + TT('单位类别') + '</th><th>' + TT('单位资产净值') + '</th><th>' + TT('基金规模') +
      '<br><small>' + TT('百万港元') + '</small></th>' +
      '<th>' + TT('近 1 年') + '</th><th>' + TT('近 5 年') + '</th><th>' + TT('推出至今') + '</th>' +
      '<th>' + TT('基金管理费') + '<br><small>% p.a.</small></th>' +
    '</tr></thead><tbody>' +
    units.map((u) =>
      '<tr' + (u.cfId === repId ? ' class="rep"' : '') + '>' +
      '<td class="uc">' + esc(u.unit) + (u.cfId === repId ? '<span class="rep-tag">' + TT('代表单位') + '</span>' : '') + '</td>' +
      '<td class="r num">' + navCell(u) + '</td>' +
      '<td class="r num">' + nf(u.size, 2) + '</td>' +
      '<td class="r num ' + cls(u.ann1) + '">' + pct(u.ann1) + '</td>' +
      '<td class="r num ' + cls(u.ann5) + '">' + pct(u.ann5) + '</td>' +
      '<td class="r num ' + cls(u.annLaunch) + '">' + pct(u.annLaunch) + '</td>' +
      '<td class="r num">' + nf(u.mgmtFee, 2) + '</td>' +
      '</tr>').join('') +
    '</tbody></table></div>' +
    '<div class="unit-note">' + TQ('同一只成分基金设有 {n} 个单位类别，各单位的收费与净值不同，因此回报表现亦有差异。列表及排名以规模最大的单位类别为代表。', { n: units.length }) + '</div>' +
    '</div>';
}

/** 自算指标：排名行（用户喜欢，保留小字）+ 两行表（与累计/年率化同款） */
function fdSelf(x, pf) {
  if (!pf) {
    return '<div class="self-empty">' + TT('该基金暂无官网逐日净值序列（新成立或发行人未提供），无法计算自算指标。') + '</div>';
  }
  const rk = window.mpfSelfRank ? window.mpfSelfRank(x.id, pf.y1) : null;
  let rank = TT('自算指标');
  if (rk) rank += ' · ' + TQ('近1年同类排名 {a}/{b}', { a: rk.sub, b: rk.subAll });
  rank += '（' + TQ('基于官网净值，数据截止至 {d}', { d: pf.asOf || '—' }) + '）';
  const tip = TQ('自算口径：基于发行人官网每日单位资产净值（净值日 {d}），未含分红再投资与费用调整；与积金局「基金回报」的统计期间与算法不同，数值可能有差异。', { d: pf.asOf || '—' });
  return '<div class="perf-rank">' + rank +
    '<i class="sc-info" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">ⓘ</i></div>' +
    fdPerfRow(x, 'self', pf);
}

/* ================= 基金表现（2026-10-29 二版，5.0） =================
 * 用户对照宏利官网后要求：只有两行——表头一行时间维度、下面一行数值，时间由近到远横排；
 * 自算指标同样横排（近一周 → 近一月 → 年初至今 → 近一年 → 近三年…）；
 * 累计回报 / 年率化 / 历年走势只用积金局数据；整个模块加「基金表现」标题并加大上下间距。
 */
let FD_TAB = (function () {
  /* 支持 ?fdp=cum|ann|cal 直达某一栏（便于分享与自动化截图） */
  try {
    const q = new URLSearchParams(location.search).get('fdp');
    return ['self', 'cum', 'ann', 'cal'].indexOf(q) >= 0 ? q : 'self';
  } catch (e) { return 'self'; }
})();

function fdPanelNote(html) {
  return '<p class="fd-perf-note">' + html + '</p>';
}

/* 累计回报 / 年率化：两行表（表头时间维度 + 一行数值），仅用积金局公布值 */
function fdPerfRow(x, kind, pf) {
  const isAnn = kind === 'ann';
  const isSelf = kind === 'self';
  /* 2026-10-29（5.0）：自算指标也做成两行表，只留常用维度（近1周→近1月→年初至今→近1年→近3年→近5年），
     不再把回撤/波幅/夏普全塞进来；时间由近到远。 */
  const cols = isSelf
    ? [[TT('近 1 周'), pf && pf.w1, 0], [TT('近 1 月'), pf && pf.m1, 0], [TT('年初至今'), pf && pf.ytd, 1],
      [TT('近 1 年'), pf && pf.y1, 1], [TT('近 3 年（年化）'), pf && pf.y3a, 3], [TT('近 5 年（年化）'), pf && pf.y5a, 5]]
    : isAnn
      ? [[TT('近 1 年'), x.ann1, 1], [TT('近 5 年'), x.ann5, 5], [TT('近 10 年'), x.ann10, 10], [TT('推出至今'), x.annLaunch, 0]]
      : [[TT('近 1 年'), x.cum1, 1], [TT('近 5 年'), x.cum5, 5], [TT('近 10 年'), x.cum10, 10], [TT('推出至今'), x.cumLaunch, 0]];
  const head = '<tr><th class="ph-corner">' + TT(isSelf ? '自算指标' : (isAnn ? '年率化' : '累计回报')) + '</th>' +
    cols.map((c) => '<th scope="col">' + c[0] + '</th>').join('') + '</tr>';
  const body = '<tr><th scope="row">' + TT(isSelf ? '自算净值' : '积金局口径') + '</th>' + cols.map((c) => {
    const v = c[1];
    if (v == null) {
      const tip = naWhy(x, c[2], c[0]);
      return '<td class="num fd-na" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">—</td>';
    }
    return '<td class="num ' + cls(v) + '">' + pct(v) + '</td>';
  }).join('') + '</tr>';
  const asOf = (DATA && DATA.dataAsOf) || TT('官网最新公布日');
  const note = isSelf
    ? TQ('自算口径基于发行人官网每日净值（净值日 {d}），不含分红再投资与费用调整；近 3 年 / 近 5 年为年化值。与积金局季频口径不可直接相减。', { d: (pf && pf.asOf) || '—' })
    : isAnn
      ? TQ('积金局口径（含费含息），数据截至 {d}。年率化＝按复利折算为每年平均回报，直接取自官网公布值，非本站换算。', { d: asOf })
      : TQ('积金局口径（含费含息），数据截至 {d}。与「自算指标」的净值口径统计期间与算法不同，不可直接相减。', { d: asOf });
  return '<div class="perf-row"><table class="perf-h"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' + fdPanelNote(note);
}

function fdPerfTabs(x, pf) {
  const tabs = [['self', '自算指标'], ['cum', '累计回报'], ['ann', '年率化回报'], ['cal', '历年走势']];
  const panels = {
    self: fdSelf(x, pf),
    cum: fdPerfRow(x, 'cum'),
    ann: fdPerfRow(x, 'ann'),
    cal: '<div class="fd-cal">' + calChart(x) + '</div>' +
      fdPanelNote(TT('历年回报为积金局公布的日历年度回报（含费含息）；最近一年为尚未结束的年度，按年初至今计。')),
  };
  const btns = tabs.map(([k, label]) =>
    '<button type="button" class="fd-tab' + (FD_TAB === k ? ' on' : '') + '" data-fdtab="' + k + '" role="tab" aria-selected="' + (FD_TAB === k) + '">' + TT(label) + '</button>').join('');
  const panes = tabs.map(([k]) =>
    '<div class="fd-panel" data-fdp="' + k + '"' + (FD_TAB === k ? '' : ' hidden') + '>' + panels[k] + '</div>').join('');
  return '<div class="fd-perf"><div class="sect-title fd-perf-title">' + TT('基金表现') + '</div>' +
    '<div class="fd-tabs" role="tablist">' + btns + '</div>' + panes + '</div>';
}

/* 四个栏目的切换（事件委托，只绑定一次；小窗与放大页共用） */
if (!window.__fdTabBound) {
  window.__fdTabBound = true;
  document.addEventListener('click', function (e) {
    const btn = e.target && e.target.closest ? e.target.closest('.fd-tab') : null;
    if (!btn) return;
    const wrap = btn.closest('.fd-perf');
    if (!wrap) return;
    const k = btn.getAttribute('data-fdtab');
    FD_TAB = k;
    wrap.querySelectorAll('.fd-tab').forEach((b) => {
      const on = b.getAttribute('data-fdtab') === k;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    wrap.querySelectorAll('.fd-panel').forEach((p) => { p.hidden = p.getAttribute('data-fdp') !== k; });
  });
}

/** 持仓/分布骨架：保证「即使没有数据，模块也必须在页面上」（用户 2026-10-21 强调） */
function fdBone(title) {
  return '<div class="an-hold"><div class="sect-title"><i class="st-accent"></i>' + TT(title) +
    '<span class="hl-src">' + TT('加载中…') + '</span></div>' +
    '<div class="empty">' + TT('正在读取数据…') + '</div></div>';
}
window.fdBone = fdBone;

/** 完整详情 HTML（不含走势图挂载点内容，由调用方 mount） */
window.fundDetailHTML = function (x, opts) {
  opts = opts || {};
  const pf = opts.perf !== undefined ? opts.perf
    : ((window.__PERF && window.__PERF.funds) ? (window.__PERF.funds[String(x.id)] || null) : null);
  const tp = opts.tperf !== undefined ? opts.tperf
    : ((window.__TPERF && window.__TPERF.funds) ? (window.__TPERF.funds[String(x.id)] || null) : null);
  const unitTag = x.unit ? '<span class="tag unit">' + TQ('{u} 类单位', { u: esc(x.unit) }) + '</span>' : '';
  const title = opts.withTitle === false ? '' :
    '<div class="fd-title">' + esc(fundDisplayName(x)) + unitTag + '</div>' +
    '<div class="fd-sub">' + esc(schemeDisplay(x)) + ' · ' + esc(trusteeDisplay(x.trustee)) + ' · <span class="tag g">' + esc(typeLabel(x.typeFull)) + '</span></div>';
  return '<div class="fd">' +
    title +
    fdHead(x, pf) +
    /* 2026-11-02（第二十六轮）：走势图自带标题与工具条，这里不再重复「对比基金走势」小标题 */
    '<div class="an-trendwrap" id="fdTrend"></div>' +
    fdNavSrc(x) +
    fdBasic(x) +
    fdUnits(x) +
    '<div id="fdPerf">' + fdPerfTabs(x, pf) + '</div>' +
    '<div id="fdHolds">' + fdBone('前十大持仓') + '</div>' +
    '<div id="fdAlloc">' + fdBone('投资组合分布') + '</div>' +
    '</div>';
};

/** 数据到货后局部刷新（不动走势图，避免闪烁） */
window.fundDetailRefresh = function (x) {
  if (!x) return;
  const pf = (window.__PERF && window.__PERF.funds) ? (window.__PERF.funds[String(x.id)] || null) : null;
  const tp = (window.__TPERF && window.__TPERF.funds) ? (window.__TPERF.funds[String(x.id)] || null) : null;
  const h = document.querySelector('#fdHead');
  if (h) h.outerHTML = fdHead(x, pf);
  const perf = document.querySelector('#fdPerf');
  if (perf) perf.innerHTML = fdPerfTabs(x, pf);
};

/* ---------- 基金详情弹窗（资料库 / 排名页共用） ---------- */
/* ================= 持仓 / 投资组合分布（共享渲染：详情页 + 小窗，2026-10-15） =================
 * 版式对齐实习生页面：白卡、单一蓝系、细线、名称左 / 占比右、汇总行、来源行。
 * 数据：/api/holdings（宏利官网基金详情 + 友邦 FPR 月刊）；无数据时给出空态提示。 */
/* 2026-10-20：改为按基金 id 懒加载（全量 433KB → 单条约 2KB），已加载的按 id 累积缓存 */
window.__HLDG = window.__HLDG || { funds: {}, count: 0 };
const __hldgPending = Object.create(null);
window.ensureHoldings = function (id) {
  const H = window.__HLDG;
  if (id && H.funds && H.funds[String(id)]) return Promise.resolve(H);
  if (!id && H.count) return Promise.resolve(H);           /* 全量已加载 */
  const key = id ? String(id) : '__all__';
  if (__hldgPending[key]) return __hldgPending[key];
  const url = id ? '/api/holdings?id=' + encodeURIComponent(id) : '/api/holdings';
  /* 2026-11-01（6.0）：失败重试 2 次，并把错误状态记在 H.__error 上。
     原来 catch 里直接吞掉返回空对象 → 详情页永远停在「正在读取数据」（用户已反馈两次）。 */
  const once = (attempt) => fetch(url, { cache: 'default' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .catch((e) => {
      if (attempt < 2) return new Promise((res) => setTimeout(res, 500 * (attempt + 1))).then(() => once(attempt + 1));
      throw e;
    });
  __hldgPending[key] = once(0)
    .then((j) => {
      if (j && j.funds) Object.assign(H.funds, j.funds);
      if (j && j.updatedAt) H.updatedAt = j.updatedAt;
      if (j && j.count) H.count = j.count;
      if (j && j.source) H.source = j.source;
      H.__error = null;
      return H;
    })
    .catch((e) => { H.__error = String((e && e.message) || e || 'network'); return H; })
    .then((x) => { delete __hldgPending[key]; return x; });
  return __hldgPending[key];
};

/* ---------- 导出公共件（2026-10-30）：走势页与榜单页共用同一份「持仓与分布」逻辑 ---------- */

/* 字符串 SVG → PNG dataURL（2 倍分辨率；SVG 需带显式 width/height） */
window.svgStrToPng = function (svgStr, w, h) {
  return new Promise((resolve) => {
    try {
      /* <img> 加载 SVG 必须有 xmlns，否则 XML 解析失败走 onerror（innerHTML 插入会自动补，Blob 不会） */
      if (svgStr.indexOf('<svg ') === 0 && svgStr.indexOf('xmlns=') < 0) {
        svgStr = svgStr.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
      }
      const img = new Image();
      const url = URL.createObjectURL(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }));
      img.onload = () => {
        try {
          const cv = document.createElement('canvas');
          cv.width = w * 2; cv.height = h * 2;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
          ctx.drawImage(img, 0, 0, cv.width, cv.height);
          URL.revokeObjectURL(url);
          resolve(cv.toDataURL('image/png'));
        } catch (e) { resolve(null); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    } catch (e) { resolve(null); }
  });
};

/* 2026-10-30：前十大持仓横向柱状图（导出用；详情页 hl-bars 的 SVG 版）。
   画布 1140×1000（比例≈1.14，与导出嵌入区 6 列×16 行一致，避免拉伸变形）。 */
window.buildTopBarsSVG = function (d, opts) {
  if (!d || !d.top10 || !d.top10.length) return null;
  const items = d.top10.map((h) => ({ label: String(h.name || ''), w: +h.weight || 0 }))
    .filter((x) => x.label && isFinite(x.w));
  if (!items.length) return null;
  const n = items.length;
  const maxW = Math.max.apply(null, items.map((x) => x.w)) || 1;
  const W = 1140, H = 1000;
  const f1 = (v) => Number(v).toFixed(1);
  /* 同一色相明度等差：最大最深、最小最浅 */
  const barColor = (i) => 'hsl(208 64% ' + (28 + (n > 1 ? i / (n - 1) : 0) * 50).toFixed(1) + '%)';
  const rowH = 62, top = 96, x0 = 300, x1 = 1080;
  let bars = '';
  items.forEach((it, i) => {
    const y = top + i * rowH;
    const bw = Math.max(6, (x1 - x0 - 110) * (it.w / maxW));
    bars += '<text x="' + (x0 - 16) + '" y="' + (y + 24) + '" text-anchor="end" class="tb-name">' + esc(it.label.length > 14 ? it.label.slice(0, 14) + '…' : it.label) + '</text>' +
      '<rect x="' + x0 + '" y="' + (y + 4) + '" width="' + f1(bw) + '" height="34" rx="4" fill="' + barColor(i) + '"/>' +
      '<text x="' + f1(x0 + bw + 12) + '" y="' + (y + 29) + '" class="tb-val">' + nf(it.w, 2) + '%</text>';
  });
  const sum = items.reduce((a, x) => a + x.w, 0);
  const SRC = { manulife: 'Manulife', aia: 'AIA', bct: 'BCT', hsbc: 'HSBC', hangseng: 'Hang Seng', bocpt: '中銀保誠', bea: 'BEA', fidelity: 'Fidelity', sunlife: 'Sun Life', haitong: 'Haitong', bocom: '交通銀行信託', yflife: '萬通信託', chinalife: '中國人壽信託', shkp: '新地／渣打信託', amtd: 'AMTD', etnet: 'etnet 環富通' };
  const sk = String(d.src || '').toLowerCase();
  const srcLine = '數據來源：' + (SRC[sk] || sk || '—') + ' · 截至 ' + (d.asOf || '—');
  const style = '<style>' +
    'text{font-family:"Microsoft YaHei","Noto Sans TC",sans-serif}' +
    '.tb-title{font-size:30px;font-weight:700;fill:#142846}' +
    '.tb-name{font-size:21px;font-weight:600;fill:#1f2933}' +
    '.tb-val{font-size:22px;font-weight:700;fill:#0A3D91}' +
    '.tb-sum{font-size:22px;font-weight:700;fill:#142846}' +
    '.tb-src{font-size:18px;fill:#6b7785}</style>';
  const svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" ' +
    ((opts && opts.fixedSize) ? ('width="' + W + '" height="' + H + '"') : 'width="100%" style="height:auto"') +
    ' role="img" aria-label="' + esc('前十大持仓柱状图') + '">' +
    ((opts && opts.embedStyle) ? style : '') +
    '<text x="40" y="52" class="tb-title">前十大持倉（佔基金資產淨值 %）</text>' +
    '<line x1="40" y1="70" x2="' + (W - 40) + '" y2="70" stroke="#d1e3f2" stroke-width="2"/>' +
    bars +
    '<text x="' + (x0 - 16) + '" y="' + (top + n * rowH + 34) + '" text-anchor="end" class="tb-sum">前十大合計</text>' +
    '<text x="' + f1(x0) + '" y="' + (top + n * rowH + 34) + '" class="tb-sum">' + nf(sum, 2) + '%</text>' +
    '<text x="40" y="' + (H - 36) + '" class="tb-src">' + esc(srcLine) + '</text></svg>';
  return svg;
};

/* 「持仓与分布」工作表（前十大持仓 + 投资组合分布 + 各自合计 + 玫瑰图 PNG）。
   entries: [{ id, name }] —— 只传有便览概念的成分基金（指数/均值行由调用方过滤）。
   返回 { rows, merges, cols, images }，images 可直接挂到 MPFXLSX 的 sheet.images。 */
window.buildHoldAllocSheet = async function (entries, opts) {
  const list = Array.isArray(entries) ? entries : [];
  /* 2026-11-12（核验发现）：榜单一次导出 400+ 只时，每只基金都要把两张 SVG 光栅化成 PNG
     （1280×1100），实测 20 秒仍出不来文件、内存飙升，用户点了「导出」像没反应。
     现在按 opts.chartLimit 只给前 N 只画图（数据行仍全部输出），默认不限制（走势页只选几只）。 */
  const chartLimit = (opts && opts.chartLimit) || Infinity;
  /* 图片分辨率比例：榜单导出 400+ 只时用 0.6，文件从 ~19MB 降到 ~7MB；走势页保持 1 */
  const IMG = (opts && opts.imgScale) || 1;
  let charted = 0;
  if (window.ensureHoldings) { try { await window.ensureHoldings(null); } catch (e) {} }
  const HLD = window.__HLDG && window.__HLDG.funds ? window.__HLDG.funds : {};
  const SRC3 = { manulife: 'Manulife', aia: 'AIA', bct: 'BCT', hsbc: 'HSBC', hangseng: 'Hang Seng', bocpt: '中銀保誠', bea: 'BEA', fidelity: 'Fidelity', sunlife: 'Sun Life', haitong: 'Haitong', bocom: '交通銀行信託', yflife: '萬通信託', chinalife: '中國人壽信託', shkp: '新地／渣打信託', amtd: 'AMTD', etnet: 'etnet 環富通' };
  const src3 = (k) => SRC3[String(k || '').toLowerCase()] || (k || '—');
  const n2 = (v) => (v == null || !isFinite(+v) ? '' : +v);
  const rows = [];
  const jobs = [];   /* {name, row, svg, span, kind}——kind: rose | bars */
  const blocks = []; /* 每只基金的数据块行区间，用于按「实际行高」给图表留足空间 */
  rows.push({ h: 26, cells: [{ v: '前十大持仓与投资组合分布（来源：各发行人官网「基金便览」；占基金资产净值 %）', s: 1 }] });
  rows.push({ h: 30, cells: ['序号', '成分基金', '数据类型', '名称 / 类别', '占基金资产净值(%)', '报告期', '数据来源'].map((v) => ({ v, s: 2 })) });
  if (chartLimit !== Infinity && list.length > chartLimit) {
    rows.push({ h: 22, cells: [{ v: '说明：本表列出全部 ' + list.length + ' 只基金的持仓与分布数据；为避免文件过大、导出过慢，图只画前 ' + chartLimit + ' 只。', s: 3 }] });
  }
  list.forEach((ent) => {
    const id = String(ent.id);
    const nm = ent.name || ('#' + id);
    const d = HLD[id];
    if (!d || ((!d.top10 || !d.top10.length) && (!d.alloc || !d.alloc.length))) {
      rows.push({ cells: [{ v: '', s: 4 }, { v: nm, s: 4 }, { v: '—', s: 4 }, { v: '该基金暂无便览数据', s: 4 }, { v: '', s: 4 }, { v: '', s: 4 }, { v: '', s: 4 }] });
      return;
    }
    const blockStart = rows.length;
    const allowChart = charted < chartLimit;
    /* 双图并排锚点：玫瑰图 H..N（col 7..13）、柱状图 O..U（col 14..20），同一块首行 */
    if (allowChart && d.alloc && d.alloc.length && window.buildRoseSVG) {
      const R0 = window.buildRoseSVG(d, '', { embedStyle: true, fixedSize: true });
      if (R0 && R0.svg) jobs.push({ name: nm, row: blockStart, svg: R0.svg, kind: 'rose' });
    }
    if (allowChart && d.top10 && d.top10.length && window.buildTopBarsSVG) {
      const T0 = window.buildTopBarsSVG(d, { embedStyle: true, fixedSize: true });
      if (T0) jobs.push({ name: nm, row: blockStart, svg: T0, kind: 'bars' });
    }
    if (allowChart) charted++;
    (d.top10 || []).forEach((h, i) => {
      rows.push({ cells: [{ v: i + 1, s: 4 }, { v: nm, s: 4 }, { v: '前十大持仓', s: 4 }, { v: h.name || '', s: 4 }, n2(h.weight), { v: d.asOf || '', s: 4 }, { v: src3(d.src), s: 4 }] });
    });
    if (d.top10 && d.top10.length) {
      rows.push({ cells: [{ v: '', s: 4 }, { v: nm, s: 4 }, { v: '前十大持仓', s: 4 }, { v: '前十大合计', s: 4 }, n2(d.top10.reduce((a, h) => a + (h.weight || 0), 0)), { v: d.asOf || '', s: 4 }, { v: '', s: 4 }] });
    }
    (d.alloc || []).forEach((a, i) => {
      rows.push({ cells: [{ v: i + 1, s: 4 }, { v: nm, s: 4 }, { v: '投资组合分布', s: 4 }, { v: a.label || '', s: 4 }, n2(a.weight), { v: d.asOf || '', s: 4 }, { v: src3(d.src), s: 4 }] });
    });
    if (d.alloc && d.alloc.length) {
      /* 2026-11-04：与页面口径一致 —— 先补「其他／未列明」（100 − 已披露合计），再给合计行 */
      const disc = d.alloc.reduce((a, x2) => a + (+x2.weight || 0), 0);
      const rest = Math.round((100 - disc) * 100) / 100;
      if (rest >= 0.5 && rest <= 30) {
        rows.push({ cells: [{ v: '', s: 4 }, { v: nm, s: 4 }, { v: '投资组合分布', s: 4 }, { v: '其他／未列明', s: 4 }, rest, { v: d.asOf || '', s: 4 }, { v: '', s: 4 }] });
      }
      rows.push({ cells: [{ v: '', s: 4 }, { v: nm, s: 4 }, { v: '投资组合分布', s: 4 }, { v: '合计', s: 4 }, n2(Math.min(100, disc + (rest >= 0.5 && rest <= 30 ? rest : 0))), { v: d.asOf || '', s: 4 }, { v: '', s: 4 }] });
    }
    /* 2026-10-30（用户反馈）：多基金时图与下一块挤压难看——块尾 pad 空行，
       保证每块 ≥19 行（图 16 行高 + 3 行缓冲），块与块之间留 1 行空行 */
    /* 2026-11-17（用户反馈图表压住表格）：图高约 420/1.16≈362px ≈ 14 行（22pt），
       原来只留 19 行、图从块首开始，遇上行高变化就压到下一块。留 22 行更稳。 */
    const MIN_BLOCK = 22;
    while (rows.length - blockStart < MIN_BLOCK) rows.push({ cells: [] });
    rows.push({ cells: [] });
    blocks.push({ start: blockStart, end: rows.length });
  });
  /* 2026-10-30（用户要求）：嵌入两张图——投资组合分布玫瑰图 + 前十大持仓柱状图（各 6 列并排） */
  /* 2026-11-17（用户反馈：数据来源两行高时图仍压表）：块内行高并不固定，
     之前按固定 22 行留位，遇到换行就溢出。这里按**实际行高累加**算出块高（pt→px），
     再把图高度限制在块高之内，行高怎么变都不会压到下一块。 */
  const rowPx = (i) => {
    const h = rows[i] && typeof rows[i].h === 'number' ? rows[i].h : 22;
    return h * 4 / 3;
  };
  const blockPx = (startRow) => {
    const b = blocks.find((x) => x.start === startRow);
    if (!b) return 0;
    let sum = 0;
    for (let i = b.start; i < b.end; i++) sum += rowPx(i);
    return sum;
  };
  const images = [];
  for (const job of jobs) {
    const isRose = job.kind === 'rose';
    const b64 = await window.svgStrToPng(job.svg, Math.round((isRose ? 1280 : 1140) * IMG), Math.round((isRose ? 1100 : 1000) * IMG));
    if (!b64) continue;
    images.push({
      data: b64, col: isRose ? 7 : 14, row: job.row, col2: isRose ? 13 : 20, row2: job.row + 20,
      /* 图高 = 块高 - 6px 余量（至少 140px），宽度由图片比例决定，绝不溢出到下一块 */
      fitH: Math.max(140, Math.min(520, blockPx(job.row) - 6)),
      name: job.name + (isRose ? ' 投资组合分布' : ' 前十大持仓柱状图'),
    });
  }
  return { rows: rows, merges: ['A1:G1'], cols: [7, 26, 16, 30, 12, 14, 22], images: images };
};

window.holdBlockHTML = function (id) {
  const HLDG = window.__HLDG;
  const d = HLDG && HLDG.funds ? HLDG.funds[id] : null;
  /* 2026-10-18：来源优先取该基金条目的 src（各发行人不同），不再一律用顶层混合文案 */
  const src = (d && d.src) || (HLDG && HLDG.source) || TT('各发行人官网「基金便览」(Fund Fact Sheet)');
  const cnt = (HLDG && HLDG.count) || 0;
  /* 2026-10-23：报告期过期提示——持仓截至日超过 1 个季度（>4 个月）时明确标出，避免用户把旧持仓当最新 */
  /* 2026-10-24（领导）：不得一律归咎"发行人未更新"——AMTD 已核实按季发布便览，只是托管在 Google Drive 而本站取数通道不可达 */
  let staleBadge = '';
  if (d && d.asOf) {
    const t0 = new Date(d.asOf + 'T00:00:00');
    const now = new Date();
    const mAgo = (now.getFullYear() - t0.getFullYear()) * 12 + (now.getMonth() - t0.getMonth());
    /* 判定用「上一个已结束季度末 − 100 天」为界（与季度任务的 98% 口径一致）：
       季报通常季末后 1–2 个月才发，刚过季末的 Q2 数据不算过期，避免误标 */
    const qEnd = (function (n) {
      const y = n.getFullYear(), m = n.getMonth();
      const qm = [2, 5, 8, 11], qd = [31, 30, 30, 31];
      for (let i = 3; i >= 0; i--) if (m > qm[i]) return new Date(y, qm[i], qd[i]);
      return new Date(y - 1, 11, 31);
    })(now);
    const floor = new Date(qEnd.getTime() - 100 * 86400000);
    if (isFinite(mAgo) && t0 < floor) {
      const st = d.srcStatus || '';
      let msg;
      if (st === 'blocked') {
        msg = TQ('发行人已按季发布更新报告，但本站取数通道暂不可达；本页为 {d} 的报告（距今 {n} 个月）', { d: d.asOf, n: mAgo });
      } else if (st === 'lag') {
        msg = TQ('本站数据源尚未转载最新季度；本页为 {d} 的报告（距今 {n} 个月）', { d: d.asOf, n: mAgo });
      } else {
        /* 未核实发行人是否已发布，只陈述我方事实，不作推断 */
        msg = TQ('数据源最后更新为 {d}（距今 {n} 个月）', { d: d.asOf, n: mAgo });
      }
      staleBadge = '<span class="hl-src hl-stale">' + msg + '</span>';
    }
  }
  const srcNote = (d && d.srcNote) ? '<div class="hl-note hl-note-warn">' + esc(TT(d.srcNote)) + '</div>' : '';
  const title = '<div class="sect-title"><i class="st-accent"></i>' + TT('前十大持仓') +
    '<span class="hl-src">' + (d && d.asOf ? TQ('截至 {d}', { d: d.asOf }) : TT('数据接入中')) + '</span>' + staleBadge + '</div>';
  if (!d || !d.top10 || !d.top10.length) {
    return '<div class="an-hold">' + title +
      '<div class="empty">' + TT('持仓数据接入中——将展示十大持仓的名称与投资占比（含汇总）。') + '</div>' +
      '<div class="hl-note">' + TQ('数据来源：{s}；当前已接入 {n} 只基金。', { s: src, n: cnt }) + '</div>' + srcNote + '</div></div>';
  }
  const sum = d.top10.reduce((a, h) => a + (h.weight || 0), 0);
  /* 2026-10-29（5.0，用户指定）：前十大持仓改为「名称 + 占比」横向柱状图，
     不再列股票代码 / 收盘价 / 涨跌幅 / 更新日期——这些对看强积金的人没有意义，
     且详情页列宽有限。柱长按最大权重归一，颜色由深到浅表示持仓排名。 */
  const HLD_BAR = ['#084e8c', '#0f5c9e', '#1669b0', '#2076c0', '#2e86c8', '#4a9bd4', '#6fb0e0', '#93c5e8', '#b8d9f2', '#cfe4f5'];
  const maxW = Math.max.apply(null, d.top10.map((h) => h.weight || 0)) || 1;
  const bars = d.top10.map((h, i) => {
    const w = h.weight || 0;
    const len = Math.max(w ? 1.5 : 0, (w / maxW) * 100);
    return '<div class="hlb-row">' +
      '<span class="hlb-k" title="' + esc(h.name || '') + '">' + esc(h.name || '') + '</span>' +
      '<span class="hlb-track"><i style="width:' + len.toFixed(2) + '%;background:' + HLD_BAR[Math.min(i, 9)] + '"></i></span>' +
      '<b class="hlb-v">' + (h.weight == null ? '—' : nf(w, 2) + '%') + '</b></div>';
  }).join('');
  return '<div class="an-hold">' + title +
    '<div class="hl-bars"><div class="hlb-head"><span>' + TT('名称') + '</span><span class="hlb-axis">' + TT('占基金资产净值比例') + '</span></div>' +
    bars +
    '<div class="hlb-sum"><span>' + TT('前十大合计') + '</span><b>' + nf(sum, 2) + '%</b></div>' +
    '</div>' +
    '<div class="hl-note">' + TQ('数据来源：{s}；截至 {d}。', { s: src, d: d.asOf || '—' }) + '</div>' + srcNote + '</div></div>';
};

/* 2026-10-30：玫瑰图公共渲染函数——详情页与 Excel 导出共用（trend.js 也调用）。 */
window.buildRoseSVG = function (d, titleText, opts) {
  if (!d || !d.alloc || !d.alloc.length) return null;
  const items0 = (d.alloc || []).map((a) => ({ label: String(a.label || ''), w: +a.weight || 0 }))
    .filter((x) => isFinite(x.w) && x.w > 0);
  items0.sort((a, b) => b.w - a.w);
  let series = items0.slice();
  if (series.length > 12) {
    const head = series.slice(0, 11);
    head.push({ label: '其他', w: series.slice(11).reduce((a, x) => a + x.w, 0) });
    series = head.sort((a, b) => b.w - a.w);
  }
  /* 2026-11-04（第三十六轮，用户要求）：发行人便览通常只列「主要类别」，
     部分基金合计只有 77–88%，环图缺一块、图例对不上总数。
     这里补一项「其他／未列明」把环闭合；数值 = 100 − 已披露合计，不臆测具体类别。
     注意：中心仍显示「已披露合计」，不是 100%，避免把推算值混进官方数字。 */
  const disclosed = series.reduce((a, x) => a + x.w, 0);
  const restW = Math.round((100 - disclosed) * 100) / 100;
  const hasRest = restW >= 0.5 && restW <= 30;
  if (hasRest) {
    series.push({ label: '其他／未列明', w: restW, ghost: true });
    series.sort((a, b) => b.w - a.w);
  }
  const n = series.length;
  const allocSum = disclosed;                 /* 已披露合计（口径不变） */
  const maxW = series.filter((x) => !x.ghost).reduce((m, x) => Math.max(m, x.w), 0) || 0;

  /* 色阶：深→浅，按数值升序取色（最小最浅、最大最深），n≠8 等分插值 */
  const RAMP = ['#0A3D91', '#0F4FA8', '#1763C0', '#2E7BD1', '#4C8FDA', '#77A8E4', '#A0C1EE', '#C3D7F5'];
  function hexLerp(h1, h2, t) {
    const a = [1, 3, 5].map((k) => parseInt(h1.slice(k, k + 2), 16));
    const b = [1, 3, 5].map((k) => parseInt(h2.slice(k, k + 2), 16));
    return '#' + a.map((v, k) => Math.round(v + (b[k] - v) * t).toString(16).padStart(2, '0')).join('');
  }
  /* 升序取色：iAsc=0（最小）→ #C3D7F5 最浅；iAsc=max → #0A3D91 最深（规格二/参考参数） */
  function rampColor(iAsc, count) {
    if (count <= 1) return RAMP[0];
    const pos = (iAsc / (count - 1)) * (RAMP.length - 1);
    const k = Math.min(RAMP.length - 2, Math.floor(pos));
    return hexLerp(RAMP[RAMP.length - 1 - k], RAMP[RAMP.length - 2 - k], pos - k);
  }
  series.forEach((sd, j) => { sd.color = rampColor(n - 1 - j, n); });   /* j 为降序序号：j=0 最大 → 最深 */
  /* 未列明项用中性灰，避免被误读成「第 N 大类别」 */
  series.filter((x) => x.ghost).forEach((sd) => { sd.color = '#C9D3DE'; });

  const W = 1280, H = 1100, CX = 640, CY = 580, R = 345, RIN = 97, LEAD_R = 385;
  const f2 = (v) => Number(v).toFixed(2);
  const pt = (r, a) => [CX + r * Math.cos(a), CY + r * Math.sin(a)];
  const sector = (r0, r1, a0, a1) => {
    const large = (a1 - a0) > Math.PI ? 1 : 0;
    const p1 = pt(r1, a0); const p2 = pt(r1, a1); const p3 = pt(r0, a1); const p4 = pt(r0, a0);
    return 'M' + f2(p1[0]) + ' ' + f2(p1[1]) + ' A' + f2(r1) + ' ' + f2(r1) + ' 0 ' + large + ' 1 ' + f2(p2[0]) + ' ' + f2(p2[1]) +
      ' L' + f2(p3[0]) + ' ' + f2(p3[1]) + ' A' + f2(r0) + ' ' + f2(r0) + ' 0 ' + large + ' 0 ' + f2(p4[0]) + ' ' + f2(p4[1]) + ' Z';
  };

  const step = (Math.PI * 2) / n;
  const slices = series.map((sd, i) => {
    const a0 = -Math.PI / 2 + i * step;
    const mid = a0 + step / 2;
    const rOut = R * (0.56 + 0.44 * (sd.w / (maxW || 1)));
    return { sd: sd, i: i, a0: a0, a1: a0 + step, mid: mid, rOut: rOut };
  });

  /* 标签左右均分（cos≥0 归右），每侧纵向均布 + 防重叠推挤（gap≥128，越界回推） */
  const leftO = slices.filter((o) => Math.cos(o.mid) < 0);
  const rightO = slices.filter((o) => Math.cos(o.mid) >= 0);
  function place(list) {
    /* 2026-10-30 二版（用户要求）：标签贴饼散布——
       y 取扇形灰点自然高度（顺时针降序 ⇒ 右侧自上而下递减、左侧自下而上递减），
       x 由 leadLabel 跟随各自穿出点，不再两列硬对齐；
       相邻过近时做「双向最小推挤」（重叠量对半分给上下两个标签），数量多时位移也小，引线不易交叉。 */
    const m = list.length;
    if (!m) return [];
    const yTop = 180, yBot = 1000, gap = 80;
    const arr = list.map((o) => ({ o: o, y: CY + Math.sin(o.mid) * (LEAD_R + 26) }));   /* 径向锚点高度 */
    for (let i = 0; i < arr.length; i++) arr[i].mid = list[i].mid;
    arr.forEach((it) => { it.y = Math.max(yTop, Math.min(yBot, it.y)); });
    arr.sort((a, b) => a.y - b.y);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 1; i < m; i++) {
        if (arr[i].y - arr[i - 1].y < gap) {
          const need = gap - (arr[i].y - arr[i - 1].y);
          const up = Math.min(need / 2, arr[i - 1].y - yTop);
          arr[i - 1].y -= up; arr[i].y += need - up;
        }
      }
      for (let i = m - 2; i >= 0; i--) {
        if (arr[i + 1].y - arr[i].y < gap) {
          const need = gap - (arr[i + 1].y - arr[i].y);
          const down = Math.min(need / 2, yBot - arr[i + 1].y);
          arr[i + 1].y += down; arr[i].y -= need - down;
        }
      }
    }
    return arr;
  }
  const leftPos = place(leftO);
  const rightPos = place(rightO);

  let segs = '', leads = '', labs = '';
  slices.forEach((o) => {
    segs += '<path class="alr3-seg" data-i="' + o.i + '" d="' + sector(RIN, o.rOut, o.a0, o.a1) +
      '" fill="' + o.sd.color + '" stroke="#fff" stroke-width="2.5">' +
      '<title>' + esc(o.sd.label) + ' ' + nf(o.sd.w, 2) + '%</title></path>';
  });
  slices.forEach((o) => {
    const dot = pt((RIN + o.rOut) / 2, o.mid);
    segs += '<circle cx="' + f2(dot[0]) + '" cy="' + f2(dot[1]) + '" r="3.6" fill="#78838F"/>';
  });

  function leadLabel(list, side) {
    /* 2026-10-30 二版：图例贴饼（参照用户样图）——
       x 跟随各自穿出点再外移 18px，不再左右两列硬对齐；引线＝灰点→穿出→短贝塞尔到标签，
       pathLength=1 供 CSS 生长动画。 */
    return place(list).map((it) => {
      const o = it.o; const sd = o.sd;
      const dot = pt((RIN + o.rOut) / 2, o.mid);
      const exy = pt(LEAD_R, o.mid);
      /* 锚点沿角平分线径向外移 26px（R+61），保证文字起点恒在所有扇形之外；x 随角度变化=贴饼散布 */
      const axy = pt(LEAD_R + 26, o.mid);
      const lx = axy[0];
      const ly2 = it.y + 8;
      const anchor = side === 'left' ? 'end' : 'start';
      /* 2026-11-02（第十八轮，用户要求）：引线提前 12px 收住，不再顶到/压住文字；
         数字与类别名的间距 26 → 30（数字字号不变，只把两者拉开一点） */
      const ex = lx + (side === 'left' ? 12 : -12);
      const name = sd.label.length > 10 ? sd.label.slice(0, 10) + '…' : sd.label;
      const neg = sd.w < 0 ? '（負值）' : '';
      return '<path class="alr3-lead" pathLength="1" data-i="' + o.i + '" d="M' + f2(dot[0]) + ' ' + f2(dot[1]) +
        ' L' + f2(exy[0]) + ' ' + f2(exy[1]) +
        ' C' + f2(exy[0]) + ' ' + f2(exy[1] + (ly2 - exy[1]) * 0.3) + ', ' + f2(ex) + ' ' + f2(ly2 - (ly2 - exy[1]) * 0.3) + ', ' + f2(ex) + ' ' + f2(ly2) +
        '" fill="none" stroke="' + sd.color + '" stroke-opacity="0.6" stroke-width="1.8"/>' +
        '<g class="alr3-lab" data-i="' + o.i + '">' +
        '<text x="' + f2(lx) + '" y="' + f2(it.y) + '" text-anchor="' + anchor + '" class="alr3-pct" fill="' + sd.color + '">' + nf(sd.w, 2) + '%</text>' +
        '<text x="' + f2(lx) + '" y="' + f2(it.y + 30) + '" text-anchor="' + anchor + '" class="alr3-name">' + esc(name) + esc(neg) + '</text></g>';
    }).join('');
  }
  labs += leadLabel(leftO, 'left') + leadLabel(rightO, 'right');

  /* 中心：真实合计（不归一化、不写死 100%） */
  const center =
    '<text x="' + CX + '" y="' + (CY - 4) + '" text-anchor="middle" class="alr3-total">' + nf(allocSum, 1) + '%</text>' +
    '<text x="' + CX + '" y="' + (CY + 20) + '" text-anchor="middle" class="alr3-sub">' + esc(TT('投資組合')) + ' · ' + n + ' ' + esc(TT('類資產')) + '</text>';

  /* 数据来源：卡片左下角（规格七），保持繁体 */
  const SRC_NAME = { manulife: 'Manulife', aia: 'AIA', bct: 'BCT', hsbc: 'HSBC', hangseng: 'Hang Seng', bocpt: '中銀保誠', bea: 'BEA', fidelity: 'Fidelity', sunlife: 'Sun Life', haitong: 'Haitong', bocom: '交通銀行信託', yflife: '萬通信託', chinalife: '中國人壽信託', shkp: '新地／渣打信託', amtd: 'AMTD', etnet: 'etnet 環富通' };
  const srcKey = String(d.src || '').toLowerCase();
  const srcName = SRC_NAME[srcKey] || (srcKey ? srcKey.charAt(0).toUpperCase() + srcKey.slice(1) : '—');
  const srcLine = '數據來源：' + srcName + ' · 截至 ' + (d.asOf || '—') + ' · 佔基金資產淨值百分比';

  const ariaText = esc(titleText) + '：' + series.map((sd) => sd.label + ' ' + nf(sd.w, 2) + '%').join('、') + '；合計 ' + nf(allocSum, 1) + '%';
  const ROSE_STYLE = '<style>' +
    'text{font-family:"Microsoft YaHei","Noto Sans TC",sans-serif}' +
    '.alr3-pct{font-size:38px;font-weight:700}' +
    '.alr3-name{font-size:20px;font-weight:700;fill:#1f2933}' +
    '.alr3-total{font-size:30px;font-weight:700;fill:#0A3D91}' +
    '.alr3-sub{font-size:17px;fill:#6b7785}' +
    '.alr3-src{font-size:20px;fill:#6b7785}</style>';
  /* fixedSize：导出 PNG 用（<img> 加载无尺寸 SVG 会按 300x150 默认渲染导致失真） */
  const sizeAttr = (opts && opts.fixedSize) ? ('width="' + W + '" height="' + H + '"') : 'width="100%" style="height:auto"';
  const svg = '<svg class="alr3-svg" viewBox="0 0 ' + W + ' ' + H + '" ' + sizeAttr + ' role="img" aria-label="' + ariaText + '">' +
    ((opts && opts.embedStyle) ? ROSE_STYLE : '') +
    segs + labs + leads + center +
    '<text x="40" y="' + (H - 32) + '" class="alr3-src">' + esc(srcLine) + '</text></svg>';
  /* 移动端（<520px）：图省略，改竖排列表 */
  const mob = series.map((sd) =>
    '<li><i style="background:' + sd.color + '"></i><span class="alr-l" title="' + esc(sd.label) + '">' + esc(sd.label) + '</span><b>' + nf(sd.w, 2) + '%</b></li>').join('');

  return { svg: svg, allocSum: allocSum, n: n, srcName: srcName, series: series, mob: mob };
};

window.allocBlockHTML = function (id) {
  const HLDG = window.__HLDG;
  const d = HLDG && HLDG.funds ? HLDG.funds[id] : null;
  /* 2026-10-18：来源优先取该基金条目的 src（各发行人不同），不再一律用顶层混合文案 */
  const src = (d && d.src) || (HLDG && HLDG.source) || TT('各发行人官网「基金便览」(Fund Fact Sheet)');
  /* 2026-10-20：标题可被该基金的 allocTitle 覆盖（如海通按行业/地区披露） */
  /* 2026-10-23（核验报告 #4）：源未给口径标题时，统一显示「投资组合分布」，不再留空 */
  const titleText = (d && d.allocTitle) ? TT(d.allocTitle) : TT('投资组合分布');
  const title = '<div class="sect-title"><i class="st-accent"></i>' + titleText +
    (d && d.allocLabel ? '<span class="hl-src">' + esc(d.allocLabel) + '</span>' : '') +
    '<span class="hl-src">' + (d && d.asOf ? TQ('截至 {d}', { d: d.asOf }) : TT('报告期不详（源便览未标注）')) + '</span>' +
    /* 2026-10-30（5.0）：持仓与分布共用同一份便览、同一个报告期，就地标注避免被当成两套口径 */
    (d && d.top10 && d.top10.length ? '<span class="hl-src">' + TT('与十大持仓同一份便览') + '</span>' : '') +
    '</div>';
  if (!d || !d.alloc || !d.alloc.length) {
    return '<div class="an-hold">' + title +
      '<div class="empty">' + TT('投资组合分布尚未接入：该计划便览可能只披露十大持仓，或本站仍在解析该版式。') + '</div>' +
      '<div class="hl-note">' + TQ('数据来源：{s}（月度）。', { s: src }) + '</div></div>';
  }
  /* ============================================================
     2026-10-30 三版：南丁格尔玫瑰图（严格按用户规格实现）
     · 角度完全均分（360°/n），数值只映射半径：rOut = R×(0.56+0.44×v/max)，线性
     · 12 点起顺时针按数值降序；白色描边 2.5px；中心留 0.28R 白孔
     · 全蓝 8 级色阶（深→浅），按数值升序取色，n≠8 时等分插值
     · 灰点 #78838F r=0.00214W，位于径向中点角平分线，仅作定位
     · 引线：灰点→(R+34) 穿出→三次贝塞尔到标签列；线宽1.8、扇形同色 60% 透明
     · 标签左右均分（差≤1），左 470/end、右 1130/start，两行：百分比 34px 蓝 + 名称 17px
     · 中心显示真实合计（可能 >100%，禁止归一化）；>100% 时图下追加口径说明
     · viewBox 0 0 1600 1000，无图表库，直接 SVG 字符串
     ============================================================ */
  /* 玫瑰图（公共函数，trend.js 导出也用） */
  const ROSE = window.buildRoseSVG(d, titleText);
  const svg = ROSE.svg;
  const allocSum = ROSE.allocSum;
  const n = ROSE.n;
  const srcName = ROSE.srcName;
  const mob = ROSE.mob;


  /* 该基金条目自带的口径提示（注意：不能引用全局 srcNote——id="srcNote" 的 DOM 会被暴露为 window.srcNote） */
  const dSrcNote = (d && d.srcNote) ? '<div class="hl-note hl-note-warn">' + esc(TT(d.srcNote)) + '</div>' : '';
  /* 合计口径说明：>100% 为真实敞口，非 bug；<100% 照实显示不补齐（沿用缺口说明） */
  /* 2026-11-17（外部核验 A3）：说明里补上具体合计值，避免用户只看到「超过 100%」而不知多少 */
  const overNote = allocSum > 100.05
    ? '<div class="hl-note hl-warn">' + TQ('原始披露合计 {s}%：部分资产同时计入多个类别，或含衍生工具／杠杆敞口，故合计可超过 100%（非计算错误，本站不归一化）', { s: nf(allocSum, 2) }) + '</div>'
    : '';
  /* 2026-11-17（外部核验 A3-c）：个别基金现金权重为负（透支/应付），属正常会计口径，需说明 */
  const negCash = (d.alloc || []).some((a) => /現金|现金/.test(String(a.label || '')) && Number(a.weight) < 0)
    ? '<div class="hl-note">' + TT('现金权重为负表示报告期末存在透支／应付款项（净负债），是发行人按净额披露的口径，非数据错误。') + '</div>'
    : '';
  const gapNote = allocSum < 99.5
    ? '<div class="hl-note hl-warn">' + TQ('便览只列出主要类别，已披露合计 {s}%；其余 {g}% 在源文件中未单列，图中以灰色「其他／未列明」表示，本站不对其做类别拆分或数值推算。', { s: nf(allocSum, 2), g: nf(100 - allocSum, 2) }) + '</div>'
    : '';
  return '<div class="an-hold">' + title +
    '<div class="alr3">' + svg + '</div>' +
    overNote +
    '<ul class="alr2-list">' + mob + '</ul>' +
    '<div class="alr2-note hl-note">' + TQ('數據來源：{s} · 佔基金資產淨值百分比', { s: srcName }) + (d.asOf ? ' · ' + TQ('截至 {d}', { d: d.asOf }) : '') + '</div>' +
    dSrcNote + negCash + gapNote + '</div>';
};

/* 玫瑰图 hover/focus：扇形加深描边，同步高亮对应引线与标签（事件委托，只绑定一次） */
if (!window.__alr3Bound) {
  window.__alr3Bound = true;
  document.addEventListener('mouseover', function (e) {
    const seg = e.target && e.target.closest ? e.target.closest('.alr3-seg') : null;
    if (!seg) return;
    const svg = seg.closest('svg');
    const i = seg.getAttribute('data-i');
    svg.querySelectorAll('.hi').forEach((x) => x.classList.remove('hi'));
    seg.classList.add('hi');
    const lead = svg.querySelector('.alr3-lead[data-i="' + i + '"]');
    if (lead) lead.classList.add('hi');
    const lab = svg.querySelector('.alr3-lab[data-i="' + i + '"]');
    if (lab) lab.classList.add('hi');
  });
  document.addEventListener('mouseout', function (e) {
    const box = e.target && e.target.closest ? e.target.closest('.alr3') : null;
    if (!box) return;
    box.querySelectorAll('.hi').forEach((x) => x.classList.remove('hi'));
  });
}

window.openDetail = function (id) {
  const x = DATA.funds.find((f) => f.id === id);
  const title = document.querySelector('#mTitle');
  if (!x || !title) return;
  setFundParam(id);

  title.textContent = fundDisplayName(x);
  title.dataset.fid = String(x.id);
  document.querySelector('#mSub').innerHTML =
    esc(schemeDisplay(x)) + ' · ' + esc(trusteeDisplay(x.trustee)) + ' · <span class="tag g">' + esc(typeLabel(x.typeFull)) + '</span>' +
    (x.groupSize > 1 ? ' · <span class="tag unit">' + TQ('{n} 个单位类别', { n: x.groupSize }) + '</span>' : '');

  /* 2026-10-20 v4：小窗内容 = 详情页同一份渲染（withTitle:false，标题在 modal 头部） */
  const body = document.querySelector('#mBody');
  body.innerHTML = window.fundDetailHTML(x, { withTitle: false });
  const modalEl = document.querySelector('#modal');
  /* 2026-11-13（可访问性体检）：弹窗打开后焦点要进入对话框，否则读屏用户不知道
     弹窗已打开、Tab 仍在背后的表格里打转。关闭时（closeModal）焦点回到触发按钮。 */
  try { window.__modalTrigger = document.activeElement; } catch (e) {}
  modalEl.classList.add('show');
  modalEl.scrollTop = 0;   /* 滚动容器是 .modal 本身（overflow:auto），不是 body */
  try { modalEl.focus({ preventScroll: true }); } catch (e) {}

  const stillOpen = () => {
    const t = document.querySelector('#mTitle');
    const m = document.querySelector('#modal');
    return !!t && t.dataset.fid === String(x.id) && m && m.classList.contains('show');
  };

  mountFD(x, stillOpen);
  fillFDHolds(x, stillOpen);

  /* 自算指标 / 累计表现 / 表头星级：数据到货后局部刷新（不重建走势图）。
     2026-10-21：navperf 271KB 与 hist 同时抢带宽会让走势图迟迟不出，故延后 500ms 再拉。 */
  setTimeout(() => {
    window.ensurePerf().then(() => { if (stillOpen()) window.fundDetailRefresh(x); }).catch(() => {});
    window.ensureTPerf().then(() => { if (stillOpen()) window.fundDetailRefresh(x); }).catch(() => {});
  }, 500);

  /* 头部按钮：用 onclick 覆盖（addEventListener 会在每次打开时累积监听，导致「导出」被触发多次） */
  const btnEx = document.querySelector('#mExport');
  /* 2026-10-21：导出改用走势图工作簿（逐日净值 + 当日涨跌幅 + 走势图 + 对比表），单只基金同样适用 */
  /* 2026-11-22（用户要求）：详情页导出单只基金，完全按「全量导出」的工作簿格式 */
  if (btnEx) btnEx.onclick = () => {
    if (window.mpfFundBook && typeof DATA !== 'undefined' && DATA && DATA.funds) {
      const one = DATA.funds.filter((f) => String(f.id) === String(x.id));
      window.mpfFundBook(one.length ? one : [x]).then(function (ok) {
        if (ok && window.mpfToast) window.mpfToast(TT('已导出该基金（数据说明 / 基金数据 / 持仓与分布 / 逐日净值 / 净值走势图）'));
      }).catch(function () { if (window.__trendExportBook) window.__trendExportBook(); });
      return;
    }
    if (window.__trendExportBook) window.__trendExportBook(); else exportOneFund(x);
  };
  const btnSh = document.querySelector('#mShare');
  if (btnSh) btnSh.onclick = () => shareFundLink(x.id);
  /* 2026-11-22（用户要求）：基金详情的「放大」功能整体删除（按钮与视图均已移除） */

};

/* 详情（小窗 / 放大页）走势图：只画本基金，不带「净值走势｜导出｜分享」标题行 */
function mountFD(x, alive) {
  const box = document.querySelector('#fdTrend');
  if (!box) return;
  if (!window.TREND || !TREND.ensurePerf) return;
  TREND.ensurePerf().then((p) => {
    if (!box.isConnected || (alive && !alive())) return;
    const has = !!(p && p.funds && p.funds[String(x.id)]);
    box.innerHTML = '';
    if (has) {
      /* 2026-10-21：注入 fundMeta，使小窗/详情页的「选择基金」面板与第三页一致（发行人 × 类别两维筛选） */
      const meta = {};
      (DATA.funds || []).forEach((f) => { meta[String(f.id)] = { trustee: f.trustee || '其他', type: f.type || '' }; });
      TREND.mount(box, [{ type: 'fund', id: x.id }], { hideGoto: true, fundMeta: meta, title: TT('基金走势对比图') });
      /* 2026-11-23（用户要求）：基金详情页的走势图**不再**标缺日角标。
         像海通只缺 1 天，也挂一个黄底 ⓘ，反而干扰阅读；用户明确「其他地方的可以保留」，
         所以只去掉详情小窗/放大页这一处，主走势图与资料库的断档提示保持原样。 */
    } else {
      /* 2026-11-24（用户要求）：非单位化/利息基金不是「我们没抓到」，而是官方不提供净值，
         文案要区分开，避免让人以为本站漏抓。 */
      const isNa = x && x.navStatus === 'na';
      box.innerHTML = '<div class="an-coming"><b>' + TT('净值走势对比（1周–5年）') + '</b>' +
        (isNa
          ? TQ('该基金不设单位资产净值（利息基金／非单位化基金），受托人明确不提供净值，因此官方没有历史序列可画——这不是本站未获取。费用、风险级别、规模等资料不受影响。')
          : TQ('历史净值回填中：当前已接入 {n} 只基金，其余受托人陆续接入；本基金数据就绪后走势对比将自动开放。', { n: (p && p.count) || 0 })) + '</div>';
    }
  }).catch(() => {});
}
window.mountFD = mountFD;

/* 详情（小窗 / 放大页）持仓与组合分布：按 id 懒加载 */

/* 2026-11-22（用户要求）：持仓/分布标题行的「发行人未发布」小徽标 ——
   与净值那枚同一套样式，塞在 .sect-title 文字后面，不换行、不加高。 */
function prevQuarterEnd() {
  const d = new Date(Date.now() + 8 * 3600e3);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  if (m <= 3) return (y - 1) + '-12-31';
  if (m <= 6) return y + '-03-31';
  if (m <= 9) return y + '-06-30';
  return y + '-09-30';
}
function holdLateBadge(d) {
  if (!d || !d.asOf) return '';
  const qEnd = prevQuarterEnd();
  if (d.asOf >= qEnd) return '';
  const qNum = Math.floor(parseInt(qEnd.slice(5, 7), 10) / 3);
  const tip = TQ('发行人官网最新「基金便览」截至 {d}，{y} 年第 {q} 季报告尚未公布；本站不推测、不前值填充。',
    { d: d.asOf, y: qEnd.slice(0, 4), q: qNum });
  return '<span class="fd-late sect-late" data-tip="' + esc(tip) + '">' + TT('发行人未发布') + '</span>';
}

function fillFDHolds(x, alive) {
  const hb = document.querySelector('#fdHolds');
  const ab = document.querySelector('#fdAlloc');
  if (!hb || !ab) return;
  /* 9 秒兜底：接口挂起时把骨架改成明确提示，避免一直显示「正在读取数据」 */
  const guard = setTimeout(() => {
    [hb, ab].forEach((box) => {
      if (!box || !box.isConnected) return;
      const e = box.querySelector('.empty');
      if (e && /正在读取数据/.test(e.textContent)) e.textContent = TT('数据暂不可用，请稍后刷新重试');
    });
  }, 9000);
  const paint = () => {
    clearTimeout(guard);
    if (!hb.isConnected || (alive && !alive())) return;
    /* 2026-11-01（6.0）：没有数据时不再无限骨架屏——区分「读取失败」与「官方未公布」，失败可重试 */
    const d = window.__HLDG && window.__HLDG.funds && window.__HLDG.funds[String(x.id)];
    if (!d) {
      const err = window.__HLDG && window.__HLDG.__error;
      const t1 = err ? TT('持仓数据暂时读取失败（网络或服务繁忙）') : TT('该基金暂未公布前十大持仓');
      const t2 = err ? TT('投资组合分布暂时读取失败') : TT('该基金暂未公布投资组合分布');
      const btn = err ? '<button type="button" class="btn ghost sm fd-retry">' + TT('重试') + '</button>' : '';
      hb.innerHTML = '<div class="sect-title"><i class="st-accent"></i>' + TT('前十大持仓') + '</div><div class="fd-empty">' + t1 + btn + '</div>';
      ab.innerHTML = '<div class="sect-title"><i class="st-accent"></i>' + TT('投资组合分布') + '</div><div class="fd-empty">' + t2 + '</div>';
      const b = hb.querySelector('.fd-retry');
      if (b) b.addEventListener('click', () => {
        window.__HLDG.__error = null;
        hb.innerHTML = window.fdBone(TT('前十大持仓'));
        ab.innerHTML = window.fdBone(TT('投资组合分布'));
        fillFDHolds(x, alive);
      });
      return;
    }
    /* 兜底：渲染函数返回空也保留模块（用户强调「没数据也要有栏目」） */
    const hHtml = window.holdBlockHTML ? window.holdBlockHTML(String(x.id)) : '';
    const aHtml = window.allocBlockHTML ? window.allocBlockHTML(String(x.id)) : '';
    hb.innerHTML = hHtml || window.fdBone(TT('前十大持仓'));
    ab.innerHTML = aHtml || window.fdBone(TT('投资组合分布'));
    /* 同一份便览同时决定持仓与分布，日期一致 → 两处都标 */
    const badge = holdLateBadge(d);
    if (badge) {
      [hb, ab].forEach((box) => {
        const t = box.querySelector('.sect-title');
        if (t && !t.querySelector('.sect-late')) t.insertAdjacentHTML('beforeend', badge);
      });
    }
  };
  if (window.ensureHoldings) window.ensureHoldings(x.id).then(paint).catch(paint);
  else paint();
}
window.fillFDHolds = fillFDHolds;
window.closeModal = function () {
  const m = document.querySelector('#modal');
  if (m) m.classList.remove('show');
  setTimeout(function () { if (window.__trendWake) window.__trendWake(); }, 60);
  clearFundParam();
  /* 焦点还原到打开弹窗的那个按钮（键盘用户不会「丢失位置」） */
  try {
    const t = window.__modalTrigger;
    if (t && t.focus && document.body.contains(t)) t.focus({ preventScroll: true });
    window.__modalTrigger = null;
  } catch (e) {}
};

/* ======================= 可分享的基金深链（?fund=<id>） =======================
 * 打开详情时把 fund 参数写入地址栏：首次打开 pushState（浏览器「返回」= 关闭弹窗），
 * 弹窗内切换基金则 replaceState（不堆积历史）；关闭时若存在我们的历史记录则回退一步。
 * 以 ?fund=<id> 打开页面时，数据就绪后自动弹出对应基金的详情。 */
function setFundParam(id) {
  try {
    const u = new URL(location.href);
    const cur = u.searchParams.get('fund');
    if (cur === id) return;
    u.searchParams.set('fund', id);
    if (cur) history.replaceState({ mpfModal: id }, '', u);   // 弹窗已开着 → 只替换
    else history.pushState({ mpfModal: id }, '', u);          // 首次打开 → 新增历史记录
  } catch (e) {}
}
function clearFundParam() {
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has('fund')) return;
    if (history.state && history.state.mpfModal) { history.back(); return; }  // 由 popstate 关闭
    u.searchParams.delete('fund');
    history.replaceState(null, '', u);
  } catch (e) {}
}
/* 深链：支持 ?fund=<id>（本站规范）与 ?f=<id>（首页/分享入口，2026-10-24 核验报告 v3 #3）
   两者都按字符串比对 id，命中后统一改写成 ?fund=，避免地址栏里留着 ?f= 干扰后续状态 */
function deepFundId() {
  const m = /[?&](?:fund|f)=([^&#]+)/.exec(location.search);
  return m ? decodeURIComponent(m[1]) : '';
}
function findFundLoose(id) {
  if (!DATA || !DATA.funds) return null;
  const want = String(id);
  return DATA.funds.filter((f) => String(f.id) === want)[0] || null;
}
function openDeepFund(rawId) {
  const x = findFundLoose(rawId);
  if (!x) return false;
  try {
    if (/[?&]f=/.test(location.search)) {
      const u = new URL(location.href);
      u.searchParams.delete('f');
      u.searchParams.set('fund', String(x.id));
      history.replaceState({ mpfModal: x.id }, '', u);
    }
  } catch (e) {}
  window.openDetail(x.id);
  return true;
}
/* 浏览器前进 / 后退：按地址栏的 fund 参数开 / 关弹窗 */
window.addEventListener('popstate', function () {
  try {
    const want = deepFundId();
    if (want) openDeepFund(want);
    else if (window.closeModal) window.closeModal();
  } catch (e) {}
});
(function initFundLink() {
  const want = deepFundId();
  if (!want) return;
  let n = 0;
  const t = setInterval(() => {
    n++;
    if (DATA && DATA.funds && DATA.funds.length) {
      clearInterval(t);
      openDeepFund(want);
    } else if (n > 300) clearInterval(t);   /* 2026-12-01：慢网/冷启动下 20s 不够，放宽到 60s */
  }, 200);
})();

/** 构建某基金的分享链接（当前页 + ?fund=<id>，打开即弹该基金详情；保留当前榜单 hash 上下文） */
function fundShareURL(id) {
  try {
    const u = new URL(location.href);
    u.searchParams.set('fund', id);
    return u.toString();
  } catch (e) {
    return location.origin + location.pathname + '?fund=' + encodeURIComponent(id);
  }
}

/** 详情弹窗「分享」按钮：复制该基金分享链接（clipboard API，失败时退回 execCommand） */
function shareFundLink(id) {
  const url = fundShareURL(id);
  const done = () => { mpfToast(TT('链接已复制，可直接发给客户')); trackEvent('share'); };
  const fallback = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    } catch (e) { mpfToast(url); }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(fallback);
  } else fallback();
}

/** 详情弹窗「导出」按钮：导出单只基金数据（CSV，列与资料库导出一致，含 FER） */
function exportOneFund(x) {
  const head = [TT('成分基金'), TT('单位类别'), TT('基金种类'), TT('强积金计划'), TT('发行人'), TT('风险级别'),
    TT('单位资产净值'), TT('净值估值日'), TT('近1年年率化回报'), TT('近5年年率化回报'), TT('近10年年率化回报'),
    TT('推出至今年率化回报'), TQ('基金规模（{u}）', { u: TT('百万港元') }), TT('基金管理费 %'), TT('最近期基金开支比率'), TT('推出日期')];
  const row = [
    x.fundBase || x.fund,
    x.unit || '',
    typeLabel(x.type) + (x.subtype ? ' / ' + typeLabel(x.subtype) : ''),
    x.scheme,
    x.trustee,
    x.risk == null ? '' : x.risk,
    x.nav == null ? '' : x.nav,
    x.navAsOf || '',
    x.ann1 == null ? '' : x.ann1,
    x.ann5 == null ? '' : x.ann5,
    x.ann10 == null ? '' : x.ann10,
    x.annLaunch == null ? '' : x.annLaunch,
    x.size == null ? '' : x.size,
    x.mgmtFee == null ? '' : feeText(x.mgmtFee, x.feeMore && x.feeMore.mgmtFee),
    x.fer == null ? '' : x.fer,
    x.launch || '',
  ];
  const fname = 'MPF_' + String(x.fundBase || x.fund).replace(/[\\/:*?"<>|]/g, '') + '_' + TT('数据截至') + '_' + (DATA.dataAsOf || '') + '.csv';
  csvDownload(csvSourceNote().concat([head], [row]), fname);
}

/* ======================= 通用 CSV 下载（UTF-8 BOM，Excel 打开不乱码） ======================= */
/** 导出文件的溯源头（# 注释行）：供分析师/机构客户引用时标注数据来源与日期 */
function csvSourceNote(opt) {
  const rows = [];
  if (opt && opt.self) {
    /* 自算榜：数据全部来自发行人官网净值，不含积金局字段 */
    rows.push(['# 数据来源：各计划受托人官网每日单位资产净值（本站自算，不依赖积金局月报）']);
    const navDates = (DATA.funds || []).filter((f) => f.navStatus === 'verified' && f.navAsOf).map((f) => f.navAsOf).sort();
    const nr = navDates.length ? navDates[0] + ' 至 ' + navDates[navDates.length - 1] : '—';
    rows.push(['# 净值估值日区间：' + nr + '；本站同步时间：' + fmtDT(DATA.updatedAt)]);
    rows.push(['# 自算口径：纯净值涨幅，未含分红再投资与费用调整，与积金局「基金回报」期间与算法不同']);
    rows.push(['# 本站原则：仅对官方数字做汇总，不做任何推算、加权或补全']);
    rows.push(['# 历史序列如实呈现发行人官网发布：部分发行人早期历史含周末或休市日价格（官方即如此发布），本站以官网为准、不做过滤或插值']);
    return rows;
  }
  /* 2026-11-17（用户要求）：单只基金导出也要有与 Excel「数据说明」同一组时间口径 */
  rows.push(['# 净值截至：' + ((DATA && DATA.funds) ? (DATA.funds.reduce((m, f) => (f.navAsOf && f.navAsOf > m ? f.navAsOf : m), '') || '—') : '—')]);
  rows.push(['# 积金局字段截至：' + ((DATA && DATA.dataAsOf) || '—') + '；本站同步时间：' + fmtDT(DATA && DATA.updatedAt)]);
  rows.push(['# 导出时间：' + new Date().toLocaleString('zh-CN', { hour12: false })]);
  rows.push(['# 数据来源：香港积金局「強積金基金平台」' + (DATA.source ? '（' + DATA.source + '）' : '') + '；单位资产净值来源：各计划受托人官网']);
  rows.push(['# 积金局资料截至：' + (DATA.dataAsOf || '—') + '；本站同步时间：' + fmtDT(DATA.updatedAt)]);
  const navDates = (DATA.funds || []).filter((f) => f.navStatus === 'verified' && f.navAsOf).map((f) => f.navAsOf).sort();
  const nr = navDates.length ? navDates[0] + ' 至 ' + navDates[navDates.length - 1] : '—';
  rows.push(['# 净值估值日区间：' + nr + '（逐条与受托人官网核对）']);
  rows.push(['# 本站原则：仅对官方数字做汇总，不做任何推算、加权或补全']);
  rows.push(['# 历史序列如实呈现发行人官网发布：部分发行人早期历史含周末或休市日价格（官方即如此发布），本站以官网为准、不做过滤或插值']);
  return rows;
}

window.csvDownload = function (rows, filename) {
  const q = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const csv = '\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 300);
  trackEvent('export');
};

/* ======================= 基金对比（全站共享） =======================
 * 对比列表存 sessionStorage：同一标签页内跨页（资料库 → 排名）保持，
 * 关闭标签页即清，不写用户设备长期存储。
 * 注意：ids() 只在数据已载入的页面做「存在性过滤」，避免在没有基金数据的页面
 * 把用户的对比列表误清空。
 */
const CMP_MAX = 8;   /* 2026-11-22（用户要求）：与图表上限统一为 8 只 */
const CMPX = {
  key: 'mpf-cmp',
  ids() {
    try {
      const a = JSON.parse(sessionStorage.getItem(this.key) || '[]');
      if (!Array.isArray(a)) return [];
      return (DATA.funds && DATA.funds.length)
        ? a.filter((id) => DATA.funds.some((f) => f.id === id))
        : a;
    } catch (e) { return []; }
  },
  save(a) { try { sessionStorage.setItem(this.key, JSON.stringify(a)); } catch (e) {} },
  has(id) { return this.ids().indexOf(id) >= 0; },
  add(id) {
    const a = this.ids();
    if (a.indexOf(id) < 0) {
      if (a.length >= CMP_MAX) { mpfToast(TQ('最多同时对比 {n} 只基金', { n: CMP_MAX })); return false; }
      a.push(id);
    }
    this.save(a);
    return true;
  },
  remove(id) { this.save(this.ids().filter((x) => x !== id)); },
  toggle(id) { if (this.has(id)) { this.remove(id); return false; } return this.add(id); },
  clear() { this.save([]); },
};
window.CMPX = CMPX;

/** 轻提示 */
let _toastTimer = null;
function mpfToast(msg) {
  let el = document.getElementById('mpfToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'mpfToast';
    el.className = 'mpf-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), 1900);
}

/** 绘制对比栏（无此容器的页面自动跳过） */
function renderCmpBar() {
  const el = document.getElementById('cmp');
  if (!el) return;
  const ids = CMPX.ids();
  el.classList.toggle('show', ids.length > 0);
  const list = document.getElementById('cmpList');
  if (list) {
    list.innerHTML = ids.map((id) => {
      const f = DATA.funds.find((y) => y.id === id);
      return '<span class="cmp-item"><b>' + esc(f ? (f.fundBase || f.fund) : id) + '</b><span class="x" data-x="' + esc(id) + '">×</span></span>';
    }).join('');
    list.querySelectorAll('.x').forEach((b) => b.addEventListener('click', () => {
      CMPX.remove(b.dataset.x);
      renderCmpBar();
      if (document.querySelector('#cmpModal.show')) window.openCmp();
    }));
  }
  const n = document.getElementById('cmpN');
  if (n) n.textContent = ids.length;
}
window.renderCmpBar = renderCmpBar;

/* 2026-11-22（用户要求：对比只保留一套状态）：
   CMPX 是唯一数据源。任何入口（资料库表格勾选 / 分析页勾选 / 图例增删 / 底部清空）
   改完 CMPX 都只调用这一个函数，由它把「资料库上方走势图 + 置顶表格 + 分析页走势图 +
   分析页表格 + 底部对比栏」一次性刷到同一状态，避免各处各刷一半。 */
window.__applyCmp = function () {
  if (typeof window.__dbApplyCmp === 'function') window.__dbApplyCmp();
  if (typeof window.__anSetCmpFunds === 'function') window.__anSetCmpFunds(CMPX.ids());
  renderCmpBar();
};

window.clearCmp = function () {
  CMPX.clear();
  document.querySelectorAll('input[data-cmp]').forEach(function (c) { c.checked = false; });
  if (window.__applyCmp) window.__applyCmp();
  else renderCmpBar();
};
window.closeCmp = function () { const m = document.getElementById('cmpModal'); if (m) m.classList.remove('show'); };
window.openCmp = function () {
  const ids = CMPX.ids();
  if (!ids.length) return;
  if (ids.length < 2) { mpfToast(TT('请至少选择 2 只基金进行对比')); return; }
  const list = ids.map((id) => DATA.funds.find((f) => f.id === id)).filter(Boolean);
  const rows = [
    [TT('发行人（受托人）'), (x) => esc(x.trustee)],
    [TT('强积金计划'), (x) => esc(x.scheme)],
    [TT('基金种类'), (x) => esc(typeLabel(x.typeFull))],
    [TT('推出日期'), (x) => esc(x.launch)],
    [TQ('基金规模（{u}）', { u: TT('百万港元') }), (x) => '<span class="num">' + nf(x.size, 2) + '</span>'],
    [TT('风险级别'), (x) => riskTag(x.risk)],
    [TT('单位资产净值'), (x) => navCell(x)],
    [TT('近1年年率化回报'), (x) => '<span class="num ' + cls(x.ann1) + '">' + pct(x.ann1) + '</span>'],
    [TT('近5年年率化回报'), (x) => '<span class="num ' + cls(x.ann5) + '">' + pct(x.ann5) + '</span>'],
    [TT('近10年年率化回报'), (x) => '<span class="num ' + cls(x.ann10) + '">' + pct(x.ann10) + '</span>'],
    [TT('推出至今年率化回报'), (x) => '<span class="num ' + cls(x.annLaunch) + '">' + pct(x.annLaunch) + '</span>'],
    [TT('近1年累积回报'), (x) => '<span class="num ' + cls(x.cum1) + '">' + pct(x.cum1) + '</span>'],
    [TT('近5年累积回报'), (x) => '<span class="num ' + cls(x.cum5) + '">' + pct(x.cum5) + '</span>'],
    [TT('近5年最差年度'), (x) => '<span class="num ' + cls(x.worstYear) + '">' + pct(x.worstYear) + '</span>'],
    [TT('基金管理费 % p.a.'), (x) => '<span class="num">' + feeText(x.mgmtFee, x.feeMore && x.feeMore.mgmtFee) + '</span>'],
    [TT('受托人费／保管人费 %'), (x) => '<span class="num">' + feeText(x.trusteeFee, x.feeMore && x.feeMore.trusteeFee) + '</span>'],
    [TT('投资管理费 %'), (x) => '<span class="num">' + feeText(x.investFee, x.feeMore && x.feeMore.investFee) + '</span>'],
  ];
  const years = Object.keys(list[0].cal || {}).sort().reverse();
  years.forEach((y) => rows.push([TQ('{y} 年回报', { y: y }), (x) => '<span class="num ' + cls(x.cal[y]) + '">' + pct(x.cal[y]) + '</span>']));

  let h = '<table class="data"><thead><tr><th style="min-width:130px">' + TT('对比项') + '</th>' +
    list.map((x) => '<th>' + esc(x.fund) + '<div class="sub-line" style="font-weight:400">' + esc(x.trustee) + '</div></th>').join('') +
    '</tr></thead><tbody>';
  rows.forEach(([label, fn]) => {
    /* 2026-10-19：按行的语义判断「越大越好 / 越小越好」，标出最优值（绿色） */
    const nums = list.map((x) => {
      const raw = String(fn(x)).replace(/<[^>]+>/g, '').replace(/[+%,，\s]/g, '');
      const v = parseFloat(raw);
      return Number.isFinite(v) ? v : null;
    });
    const lowerBetter = /费|开支|波幅|风险|收费/.test(label);   /* 回撤是负数，越接近 0 越好 → 按“越大越好”处理 */
    const valid = nums.filter((v) => v != null);
    const best = valid.length > 1 ? (lowerBetter ? Math.min(...valid) : Math.max(...valid)) : null;
    h += '<tr><td style="font-weight:550;white-space:nowrap">' + label + '</td>';
    list.forEach((x, i) => {
      const mark = best != null && nums[i] === best ? ' cmp-best' : '';
      h += '<td class="r' + mark + '">' + fn(x) + '</td>';
    });
    h += '</tr>';
  });
  h += '<tr><td style="font-weight:550">' + TT('移除') + '</td>' +
    list.map((x) => '<td class="c"><button class="btn ghost sm" data-rm="' + esc(x.id) + '">' + TT('移除') + '</button></td>').join('') +
    '</tr>';
  h += '</tbody></table>';
  const body = document.getElementById('cmpBody');
  if (!body) return;
  /* 走势对比模块置顶（所选基金的净值走势，最多 8 条；详表在下方）
     2026-10-20：导出/分享从走势图上方移到弹窗右上角（与详情页一致），图内不再渲染标题行 */
  const tb = document.getElementById('cmpTrend');
  if (tb && window.TREND && TREND.mount) {
    tb.innerHTML = '';
    const items = list.slice(0, 8).map((x) => ({ type: 'fund', id: x.id }));
    if (items.length) {
      const meta2 = {};
      (DATA.funds || []).forEach((f) => { meta2[String(f.id)] = { trustee: f.trustee || '其他', type: f.type || '' }; });
      TREND.mount(tb, items, { bareHead: true, headAdds: true, hideGoto: true, fundMeta: meta2 });
    }
  }
  body.innerHTML = h;
  body.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
    CMPX.remove(b.dataset.rm);
    /* 2026-12-01（核验报告 B8）：原来只重画底部对比条，资料库表格的勾选仍是选中状态。
       统一走 __applyCmp → 表格勾选 / 分析图 / 底部条全部重绘。 */
    if (window.__applyCmp) window.__applyCmp();
    else renderCmpBar();
    if (CMPX.ids().length) window.openCmp(); else window.closeCmp();
  }));
  const m = document.getElementById('cmpModal');
  if (m) {
    /* 宽度随对比数量变化：2 只时收窄（不再固定 1100px 大片留白），最多 6 只时展宽 */
    const box = m.querySelector('.cmp-box');
    /* 2026-11-03（第二十八轮，用户要求）：弹窗整体收窄 —— 4 只 1100、3 只 930、2 只 760 */
    if (box) box.style.maxWidth = Math.min(1160, 420 + list.length * 170) + 'px';
    /* 弹窗标题写成「基金对比：A vs B vs C」 */
    const ttl = m.querySelector('#cmpTitle') || m.querySelector('.hd h3');
    if (ttl) {
      /* 2026-11-03（第二十九轮体检）：同一计划的 A / T 类单位基金名完全相同，
         标题里会出现「海通韩国基金 vs 海通韩国基金」→ 重名时补上单位类别。 */
      const base = (x) => (x.fundBase || x.fund || '');
      const cnt = {};
      list.forEach((x) => { const b = base(x); cnt[b] = (cnt[b] || 0) + 1; });
      const names = list.map((x) => {
        const b = base(x);
        return (cnt[b] > 1 && x.unit) ? TQ('{u} 类', { u: x.unit }) + ' · ' + b : b;
      }).filter(Boolean);
      const short = names.map((n) => (n.length > 18 ? n.slice(0, 17) + '…' : n));
      ttl.textContent = TQ('基金对比：{list}', { list: short.join(' vs ') });
      ttl.setAttribute('title', names.join(' vs '));
    }
    /* 右上角工具条：放大 / 分享 / 下载（对齐详情页表头按钮） */
    const hd = m.querySelector('.hd');
    if (hd && !hd.querySelector('.cmp-tools')) {
      const tools = document.createElement('div');
      tools.className = 'cmp-tools';
      tools.innerHTML =
        /* 2026-11-22（用户要求）：与基金详情页统一 —— 先「导出」后「分享」 */
        '<button type="button" class="btn ghost sm" data-cmp="csv" title="' + TT('导出这组对比（Excel）') + '">' + TT('导出') + '</button>' +
        '<button type="button" class="btn ghost sm" data-cmp="share" title="' + TT('复制包含这组对比的分享链接') + '">' + TT('分享') + '</button>';
      const cx = hd.querySelector('.close-x');
      hd.insertBefore(tools, cx || null);
    }
    const tools = hd && hd.querySelector('.cmp-tools');
    if (tools) tools.onclick = (e) => {
      const b = e.target.closest('[data-cmp]');
      if (!b) return;
      const act = b.getAttribute('data-cmp');
      const ids2 = CMPX.ids();
      /* 2026-11-22（用户要求）：对比弹窗的「放大」功能已删除 */
      if (act === 'share') {
        const u = new URL(location.href);
        u.searchParams.set('cmp', ids2.join(','));
        u.searchParams.delete('fund');
        u.searchParams.delete('open');
        u.searchParams.delete('set');
        const url = u.toString();
        const done = () => mpfToast(TT('对比链接已复制'));
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(() => { window.prompt(TT('复制以下链接'), url); });
        else window.prompt(TT('复制以下链接'), url);
        return;
      }
      if (act === 'csv') {
        /* 2026-11-22（用户要求）：对比页导出与「全量导出」同一套工作簿，
           工作表顺序：数据说明 → 基金对比 → 基金数据 → 持仓与分布 → 逐日净值 → 净值走势图 */
        const mkCmp = () => {
          const colOf = (k) => {
            let s2 = '', x2 = k;
            while (x2 > 0) { const m2 = (x2 - 1) % 26; s2 = String.fromCharCode(65 + m2) + s2; x2 = Math.floor((x2 - 1) / 26); }
            return s2;
          };
          const n = list.length + 1;
          const cmpRows = [
            { h: 32, cells: [{ v: TT('基金对比') + ' · ' + TQ('{n} 只基金', { n: list.length }), s: 1 }] },
            { h: 34, cells: [{ v: TT('对比项'), s: 2 }].concat(list.map((x) => ({ v: String(x.fundBase || x.fund), s: 2 }))) },
          ];
          rows.forEach(([label, fn]) => {
            cmpRows.push({ cells: [{ v: label, s: 3 }].concat(list.map((x) => {
              const raw = String(fn(x)).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
              return { v: raw, s: 4 };
            })) });
          });
          return { rows: cmpRows, merges: ['A1:' + colOf(n) + '1'],
            cols: [[34]].concat(list.map(() => [22])), freeze: { x: 1, y: 2, top: 'B3' } };
        };
        if (window.mpfFundBook) {
          window.mpfFundBook(list, { compareSheet: mkCmp(), mergeTrend: true }).then(function (ok) {
            if (ok) mpfToast(TT('已导出对比（含基金对比 / 基金数据 / 持仓与分布 / 逐日净值 / 净值走势图）'));
          }).catch(function () { if (window.__trendExportBook) window.__trendExportBook(); });
        } else if (window.__trendExportBook) {
          window.__trendExportBook();
        } else {
          const head = [TT('对比项')].concat(list.map((x) => x.fund));
          const out = [head];
          rows.forEach(([label, fn]) => {
            out.push([label].concat(list.map((x) => String(fn(x)).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim())));
          });
          window.csvDownload(out, 'mpf-compare-' + ids2.length + '.csv');
        }
        return;
      }
    };
    m.classList.add('show');
  }
};

function bindCmpChrome() {
  const m = document.getElementById('cmpModal');
  if (m && !m.__bound) { m.__bound = 1; m.addEventListener('click', (e) => { if (e.target.id === 'cmpModal') window.closeCmp(); }); }
  renderCmpBar();
}

/* 2026-10-20：对比分享链接 ?cmp=id1,id2 —— 打开即还原对比表（此前分享的 ?set= 只还原走势图组合，
   对比表不会出现，链接分享出去对方看不到「对比」） */
(function initCmpLink() {
  let ids = [];
  try {
    const m = /[?&]cmp=([^&#]+)/.exec(location.search);
    if (!m) return;
    ids = decodeURIComponent(m[1]).split(',').map((x) => x.trim()).filter(Boolean).slice(0, 8);
  } catch (e) { return; }
  if (!ids.length) return;
  let tries = 0;
  const t = setInterval(() => {
    tries++;
    if (!DATA || !DATA.count) { if (tries > 100) clearInterval(t); return; }
    clearInterval(t);
    ids.forEach((id) => { if (DATA.funds.some((f) => String(f.id) === String(id))) CMPX.add(id); });
    renderCmpBar();
    if (CMPX.ids().length >= 2) setTimeout(() => window.openCmp(), 120);
  }, 150);
})();

document.addEventListener('DOMContentLoaded', () => {
  const b = document.querySelector('.btn-refresh');
  if (b) b.addEventListener('click', () => refreshData(window.__onRefresh));
  const modal = document.querySelector('#modal');
  if (modal) modal.addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); window.closeCmp(); } });
  bindCmpChrome();
  /* 语言切换后：对比栏 + 计数/时间 + 口径说明（口径说明文字量最大，必须重绘，
     否则英文/繁体模式下仍显示简体——上一版就漏了这一处） */
  document.addEventListener('mpf:lang', () => {
    renderCmpBar();
    renderFriends();   // 友链标题/说明也是多语言文案，切换语言时一并重绘
    /* 2026-10-20：详情小窗开着时，切语言需整块重绘（否则仍是旧语言） */
    (function () {
      const m = document.querySelector('#modal');
      const t = document.querySelector('#mTitle');
      if (!m || !m.classList.contains('show') || !t || !DATA.count) return;
      const fid = t.dataset.fid;
      const f = (DATA.funds || []).find((x) => String(x.id) === String(fid)) || (DATA.funds || []).find((x) => (x.fundBase || x.fund) === t.textContent);
      if (f) window.openDetail(f.id);
    })();
    if (!DATA.count) return;
    const el = document.querySelector('.upd .t');
    if (el && DATA.updatedAt) {
      el.textContent = TQ('数据更新 {t}', { t: fmtDT(DATA.updatedAt) });   /* 2026-10-14：只显示本站更新时间 */
    }
    const cnt = document.querySelector('.upd .cnt');
    if (cnt) cnt.textContent = TQ('{n} 条基金', { n: DATA.count });
    renderSrcNote();
  });
  /* 2026-11-04：英文名表是异步到货的，到货后口径说明里的计划名要再刷一次
     （mpf:lang 那一刻表还没到，计划名会停在上一种语言） */
  document.addEventListener('mpf:names', () => { if (DATA.count) renderSrcNote(); });
});

/* ======================= 回到顶部按钮 ======================= */
/* 2026-11-01 五版：页 2 表格是内部滚动容器（每页 100 条/全部时页面本身不动），
   之前只监听 window.scrollY → 表内滚到底按钮也不出现。现在同时监听表格内滚；
   点击时窗口与表格一起回顶。 */
function initToTop() {
  const btn = document.getElementById('toTop');
  if (!btn) return;
  const tables = ['#tscroll', '#rkTscroll'].map((s) => document.querySelector(s)).filter(Boolean);
  /* 2026-11-01（6.0）：阈值降到 80px，并监听任意内部滚动容器（capture），
     避免「表内滚到底但窗口没动」时按钮不出现（用户已反馈多次） */
  const visible = () => {
    const inTable = tables.some((t) => t.scrollTop > 60);
    btn.classList.toggle('show', window.scrollY > 80 || inTable);
  };
  window.addEventListener('scroll', visible, { passive: true });
  document.addEventListener('scroll', visible, true);
  tables.forEach((t) => t.addEventListener('scroll', visible, { passive: true }));
  visible();
  btn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    document.querySelectorAll('#tscroll,#rkTscroll').forEach((t) => t.scrollTo({ top: 0, behavior: 'smooth' }));
  });
}

/* 2026-11-01 五版：页头是 sticky（63px），行情栏 sticky top 必须让位——
   把页头高度写入 CSS 变量 --hdr-h（行情栏与兜底 fixed 均引用） */
function initHdrH() {
  const set = () => {
    const h = document.querySelector('.hdr');
    if (h) document.documentElement.style.setProperty('--hdr-h', h.offsetHeight + 'px');
  };
  set();
  window.addEventListener('resize', set);
}

/* ======================= 页面切换过渡（轻微淡入 / 淡出） ======================= */
function initPageTransition() {
  const de = document.documentElement;
  de.classList.add('fx-ready');
  try {
    if (sessionStorage.getItem('mpf-fx-out')) {
      sessionStorage.removeItem('mpf-fx-out');
      de.classList.add('fx-enter');
      requestAnimationFrame(() => requestAnimationFrame(() => de.classList.remove('fx-enter')));
    }
  } catch (e) {}
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
    const href = a.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || /^(mailto|tel|javascript):/i.test(href)) return;
    if (/^https?:/i.test(href) && href.indexOf(location.origin) !== 0) return;
    e.preventDefault();
    de.classList.add('fx-leave');
    try { sessionStorage.setItem('mpf-fx-out', '1'); } catch (err) {}
    setTimeout(() => { location.href = href; }, 110);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initToTop();
  initPageTransition();
  initHdrH();
});

/* ======================= 自绘悬浮说明（.mpf-tip） =======================
 * 为什么不用浏览器原生 title：触屏没有悬停、桌面要等约 1 秒、样式不可控。
 * 机制：任何带 [data-tip] 的元素 —— 鼠标悬停（延迟 160ms，防划过表格连弹）/
 * 点击（触屏可用，再点或点空白关闭）/ 键盘聚焦 显示统一浮层；滚动与 ESC 关闭。
 */
(function () {
  let el = null, cur = null, timer = null;
  function ensure() {
    if (!el) {
      el = document.createElement('div');
      el.className = 'mpf-tip';
      el.setAttribute('role', 'tooltip');
      document.body.appendChild(el);
    }
    return el;
  }
  let mx = 0, my = 0;
  document.addEventListener('mousemove', (e) => { mx = e.clientX; my = e.clientY; }, true);
  function place(a, atCursor) {
    const box = ensure();
    box.textContent = a.getAttribute('data-tip') || '';
    box.classList.add('show');
    box.style.left = '0px';
    box.style.top = '0px';
    const w = box.offsetWidth, h = box.offsetHeight;
    if (atCursor) {
      /* 2026-10-17：优先显示在光标附近（右下 14/16px），越界自动翻转/夹紧 */
      let left = mx + 14, top = my + 16;
      if (left + w > window.innerWidth - 8) left = mx - w - 14;
      if (top + h > window.innerHeight - 8) top = my - h - 14;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
      box.style.left = left + 'px';
      box.style.top = top + 'px';
    } else {
      const r = a.getBoundingClientRect();
      let left = r.left + r.width / 2 - w / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      let top = r.top - h - 9;
      if (top < 8) top = r.bottom + 9;
      box.style.left = left + 'px';
      box.style.top = top + 'px';
    }
    cur = a;
  }
  function hide() {
    clearTimeout(timer);
    if (el) el.classList.remove('show');
    cur = null;
  }
  document.addEventListener('mouseover', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (!a || a === cur) return;
    clearTimeout(timer);
    timer = setTimeout(() => place(a, true), 160);
  });
  document.addEventListener('mouseout', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (a && a === cur) hide(); else clearTimeout(timer);
  });
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    /* 2026-11-04：表头的说明只在悬停时显示 —— 点表头是排序动作，不该顺带弹浮层 */
    if (a && a.tagName === 'TH') { hide(); return; }
    if (a) { if (cur === a) hide(); else place(a, true); } else hide();
  });
  document.addEventListener('focusin', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (a) place(a);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('scroll', hide, { passive: true, capture: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  window.mpfHideTip = hide;
})();

/* 通用提示浮窗（2026-10-17）：数据不全等说明 */
window.mpfNotice = function (title, html) {
  var old = document.getElementById('mpfNotice');
  if (old) old.remove();
  var d = document.createElement('div');
  d.id = 'mpfNotice';
  d.className = 'mpfn-mask';
  d.innerHTML = '<div class="mpfn-card" role="dialog" aria-modal="true">' +
    '<div class="mpfn-hd"><span class="mpfn-ic">!</span>' + esc(title) + '</div>' +
    '<div class="mpfn-bd">' + html + '</div>' +
    '<div class="mpfn-ft"><button type="button" class="btn primary" data-mpfn-ok>知道了</button></div></div>';
  document.body.appendChild(d);
  /* 2026-10-21：关闭时统一移除 keydown（此前用「知道了」关闭会残留监听） */
  var esc2;
  var close = function () { d.remove(); if (esc2) document.removeEventListener('keydown', esc2); };
  d.addEventListener('click', function (e) {
    if (e.target === d || (e.target.closest && e.target.closest('[data-mpfn-ok]'))) close();
  });
  esc2 = function (e) { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc2);
};

/* ==========================================================
   2026-10-20 供款（定投）计算器
   悬浮按钮（全站常驻）+ 弹层；最多 3 只基金按占比组合；
   按月取月末净值累加份额，服务端 /api/dca 计算。
   ========================================================== */
/* 2026-10-24 修 C26：拆出 build 函数 + 监听 mpf:lang 重建弹层（此前一次性 innerHTML
   固化全部标签，切繁/英后计算器仍是简体）。重建会重置表单为默认值，可接受。 */
function initDCABuild() {

  const MAXF = 10;                 /* 2026-10-20：最多 10 只基金 */
  const MIN_MONTH = '2000-01';     /* 可选最早月份 */

  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'dca-fab';
  fab.setAttribute('aria-label', TT('供款（定投）计算器'));
  fab.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="2.5" width="16" height="19" rx="2.5"/><path d="M8 7h8M8 12h2M8 16h2M14 12h2M14 16h2"/></svg><span>' + TT('供款（定投）计算器') + '</span>';
  document.body.appendChild(fab);

  /* 2026-10-31 二版（用户要求）：10 秒无交互自动缩成圆形图标（沿用配色与计算器图案），
     悬停展开为胶囊，点击才打开面板；面板打开期间不收缩。 */
  let dcaIdleTimer = null;
  function dcaResetIdle() {
    clearTimeout(dcaIdleTimer);
    fab.classList.remove('idle');
    dcaIdleTimer = setTimeout(() => { if (wrap.hidden) fab.classList.add('idle'); }, 10000);
  }
  dcaResetIdle();
  fab.addEventListener('click', dcaResetIdle);
  fab.addEventListener('mouseenter', () => fab.classList.remove('idle'));
  /* 2026-10-31 二版（用户要求）：首次 10 秒收起后，只在悬停时展开、移开立即收起 */
  fab.addEventListener('mouseleave', () => {
    if (wrap.hidden) { clearTimeout(dcaIdleTimer); fab.classList.add('idle'); }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest && (e.target.closest('.dca-wrap'))) dcaResetIdle();
  }, true);

  const wrap = document.createElement('div');
  wrap.className = 'dca-wrap';
  wrap.hidden = true;
  wrap.innerHTML =
    '<div class="dca-box" role="dialog" aria-modal="true">' +
      '<div class="dca-head"><b>' + TT('供款（定投）计算器') + '</b>' +
        '<button type="button" class="dca-x" aria-label="' + TT('关闭') + '">×</button></div>' +
      '<div class="dca-body">' +
        '<div class="dca-row">' +
          '<label>' + TT('每月供款（港元）') + '</label>' +
          '<input type="number" id="dcaAmt" aria-label="' + TT('每月供款金额（港元）') + '" min="100" step="100" value="2000">' +
          '<label>' + TT('第一次定投') + '</label>' +
          '<div class="dca-ym" id="dcaYm">' +
            '<button type="button" class="dca-ym-btn" id="dcaYmBtn" aria-expanded="false" aria-label="' + TT('开始月份') + '">' +
              '<span id="dcaYmText">2020 年 1 月</span><em>▾</em></button>' +
          '</div>' +
          '<label>' + TT('最后一次定投') + '</label>' +
          '<div class="dca-ym" id="dcaYmEnd">' +
            '<button type="button" class="dca-ym-btn" id="dcaYmEndBtn" aria-expanded="false" aria-label="' + TT('结束月份') + '">' +
              '<span id="dcaYmEndText">—</span><em>▾</em></button>' +
          '</div>' +
        '</div>' +
        /* 年月面板内联展开（放在行下方，避免被弹层裁剪）；两个选择器共用同一套渲染 */
        '<div class="dca-ym-pop" id="dcaYmPop" hidden>' +
          '<div class="dca-ym-years" id="dcaYmYears"></div>' +
          '<div class="dca-ym-months" id="dcaYmMonths"></div>' +
        '</div>' +
        '<div class="dca-ym-pop" id="dcaYmEndPop" hidden>' +
          '<div class="dca-ym-years" id="dcaYmEndYears"></div>' +
          '<div class="dca-ym-months" id="dcaYmEndMonths"></div>' +
        '</div>' +
        '<div class="dca-funds" id="dcaFunds"></div>' +
        '<div class="dca-actions">' +
          '<button type="button" class="btn ghost sm" id="dcaAdd">' + TQ('+ 添加基金（最多 {n} 只）', { n: MAXF }) + '</button>' +
          '<button type="button" class="btn sm" id="dcaGo">' + TT('开始计算') + '</button>' +
        '</div>' +
        '<p class="dca-tip">' + TT('按月内最后一个交易日的单位净值买入，不计分红再投资与费用；结果仅供示意，实际以受托人结单为准。') + '</p>' +
      '</div>' +
      '<div id="dcaWarn"></div>' +
      '<div class="dca-result" id="dcaRes"></div>' +
      /* 基金选择面板（搜索 + 类别筛选，参照走势图弹窗） */
      '<div class="dca-picker" id="dcaPicker" hidden>' +
        '<div class="dca-pk-head"><span>' + TT('选择基金') + '</span>' +
          '<button type="button" class="dca-pk-x" aria-label="' + TT('关闭') + '">×</button></div>' +
        '<input type="search" class="dca-pk-search" id="dcaPkSearch" placeholder="' + TT('搜索基金名称 / 计划 / 受托人') + '">' +
        '<div class="dca-pk-matrix">' +
          '<div class="dca-pk-left" id="dcaPkTrustees"></div>' +
          '<div class="dca-pk-right">' +
            '<div class="dca-pk-cats" id="dcaPkCats"></div>' +
            '<div class="dca-pk-list" id="dcaPkList"></div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.body.appendChild(wrap);

  /* 2026-10-20：计算中的全屏转圈（原「计算中…」小字不明显，用户反馈） */
  function showSpin(on) {
    let el = document.getElementById('dcaSpin');
    if (!el) {
      el = document.createElement('div');
      el.id = 'dcaSpin';
      el.className = 'dca-spin';
      el.innerHTML = '<div class="dca-spin-box"><i></i><span>' + TT('正在计算供款结果…') + '</span></div>';
      document.body.appendChild(el);
    }
    el.hidden = !on;
    const go = wrap.querySelector('#dcaGo');
    if (go) go.disabled = !!on;
  }

  let FUNDS = null;
  let rows = [];
  let startYM = '2020-01';          /* 定投开始月份 */
  /* 2026-10-21：定投结束月份，默认上一个月（避免「本月到底算不算」的歧义） */
  const _nowD = new Date();
  const _prev = new Date(_nowD.getFullYear(), _nowD.getMonth() - 1, 1);
  let endYM = _prev.getFullYear() + '-' + String(_prev.getMonth() + 1).padStart(2, '0');

  /* ---------------- 基金数据 ---------------- */
  function ensureFunds() {
    if (FUNDS) return Promise.resolve(FUNDS);
    const f = (typeof window.fetchJSON === 'function')
      ? window.fetchJSON('/api/funds', 'funds')
      : fetch('/api/funds').then((r) => r.json());
    return f.then((j) => { FUNDS = (j && j.funds) || []; return FUNDS; });
  }

  /* ---------------- 年月选择器（两个实例共用同一套渲染） ---------------- */
  function makeYmPicker(cfg) {
    const text = wrap.querySelector(cfg.text);
    const pop = wrap.querySelector(cfg.pop);
    const years = wrap.querySelector(cfg.years);
    const months = wrap.querySelector(cfg.months);
    const btn = wrap.querySelector(cfg.btn);
    let pickYear = parseInt(cfg.get().slice(0, 4), 10);
    let monthsOpen = true;
    const isEnd = cfg.kind === 'end';

    function yearsList() {
      const nowY = new Date().getFullYear();
      const out = [];
      for (let y = nowY; y >= 2000; y--) out.push(y);
      return out;
    }
    function render() {
      const [sy, sm] = cfg.get().split('-').map(Number);
      text.textContent = TQ('{y} 年 {m} 月', { y: sy, m: sm });
      years.innerHTML = yearsList().map((y) =>
        '<button type="button" class="dca-ym-y' + (y === pickYear ? ' on' : '') + '" data-y="' + y + '">' + y + '</button>').join('');
      if (!monthsOpen) { months.hidden = true; return; }
      months.hidden = false;
      const now = new Date();
      months.innerHTML = Array.from({ length: 12 }, (_, i) => {
        const m = i + 1;
        const disabled = (pickYear === now.getFullYear() && m > now.getMonth() + 1) || (pickYear === 2000 && m < 1);
        const on = (pickYear === sy && m === sm);
        return '<button type="button" class="dca-ym-m' + (on ? ' on' : '') + '" data-m="' + m + '"' +
          (disabled ? ' disabled' : '') + '>' + m + ' 月</button>';
      }).join('');
    }
    years.addEventListener('click', (e) => {
      const b = e.target.closest('.dca-ym-y');
      if (!b) return;
      e.stopPropagation();
      const y = parseInt(b.dataset.y, 10);
      if (y === pickYear) { monthsOpen = !monthsOpen; render(); return; }
      const curM = parseInt(cfg.get().slice(5, 7), 10) || 1;
      const now = new Date();
      const mm = (y === now.getFullYear()) ? Math.min(curM, now.getMonth() + 1) : curM;
      pickYear = y; monthsOpen = true;
      cfg.set(y + '-' + String(mm).padStart(2, '0'));
      render();
    });
    months.addEventListener('click', (e) => {
      const b = e.target.closest('.dca-ym-m');
      if (!b || b.disabled) return;
      cfg.set(pickYear + '-' + String(parseInt(b.dataset.m, 10)).padStart(2, '0'));
      pop.hidden = true;
      render();
      if (cfg.onPick) cfg.onPick();
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      /* 两个面板互斥 */
      wrap.querySelectorAll('.dca-ym-pop').forEach((el) => { if (el !== pop) el.hidden = true; });
      pop.hidden = !pop.hidden;
      if (!pop.hidden) { pickYear = parseInt(cfg.get().slice(0, 4), 10); monthsOpen = true; render(); }
    });
    return { render, pop, close() { pop.hidden = true; }, isOpen() { return !pop.hidden; } };
  }

  const ymStart = makeYmPicker({
    kind: 'start', text: '#dcaYmText', pop: '#dcaYmPop', years: '#dcaYmYears', months: '#dcaYmMonths', btn: '#dcaYmBtn',
    get: () => startYM, set: (v) => { startYM = v; },
    onPick: () => { if (endYM < startYM) { endYM = startYM; ymEnd.render(); } },
  });
  const ymEnd = makeYmPicker({
    kind: 'end', text: '#dcaYmEndText', pop: '#dcaYmEndPop', years: '#dcaYmEndYears', months: '#dcaYmEndMonths', btn: '#dcaYmEndBtn',
    get: () => endYM, set: (v) => { endYM = v; },
  });
  ymStart.render();
  ymEnd.render();
  /* 2026-10-24：document 级监听注册化，语言切换重建时先移除，防累积 */
  window.__dcaDocHandlers = window.__dcaDocHandlers || [];
  const onDocClick = (e) => {
    if (!ymStart.isOpen() && !ymEnd.isOpen()) return;
    if (e.target.closest('#dcaYm') || e.target.closest('#dcaYmPop') || e.target.closest('#dcaYmEnd') || e.target.closest('#dcaYmEndPop')) return;
    ymStart.close(); ymEnd.close();
  };
  window.__dcaDocHandlers.push({ type: 'click', fn: onDocClick });
  document.addEventListener('click', onDocClick);

  /* ---------------- 基金选择面板 ---------------- */
  const picker = wrap.querySelector('#dcaPicker');
  const pkSearch = wrap.querySelector('#dcaPkSearch');
  const pkCats = wrap.querySelector('#dcaPkCats');
  const pkList = wrap.querySelector('#dcaPkList');
  const pkTrustees = wrap.querySelector('#dcaPkTrustees');
  let pkTarget = null;      /* 正在为哪一行选基金 */
  let pkCat = '';
  let pkTrustee = '';       /* 2026-10-20：发行人筛选（与走势图选择面板同构） */

  function trusteeCounts(base) {
    const m = {};
    (base || FUNDS).forEach((x) => { const t = x.trustee || '其他'; m[t] = (m[t] || 0) + 1; });
    return m;
  }
  function catsOf(base) {
    const m = {};
    base.forEach((x) => { const k = x.type || ''; if (k) m[k] = (m[k] || 0) + 1; });
    return Object.keys(m).sort((a, b) => m[b] - m[a]).map((k) => [k, m[k]]);
  }

  function renderPicker() {
    const q = (pkSearch.value || '').trim().toLowerCase();
    /* 左列：全部发行人（计数始终按全库，切换类别时不会跳数） */
    const tc = trusteeCounts(FUNDS);
    /* 2026-11-21（用户要求）：与全站一致，按合作深度排序 */
    const tKeys = window.mpfSortTrustees ? window.mpfSortTrustees(Object.keys(tc)) : Object.keys(tc);
    pkTrustees.innerHTML =
      '<button type="button" class="dca-tside' + (pkTrustee === '' ? ' on' : '') + '" data-t="">' +
        TT('全部') + '<em>' + FUNDS.length + '</em></button>' +
      tKeys.map((t) => '<button type="button" class="dca-tside' + (pkTrustee === t ? ' on' : '') + '" data-t="' + escA(t) + '">' +
        esc(t) + '<em>' + tc[t] + '</em></button>').join('');

    /* 顶行：类别 chips（受发行人筛选影响） */
    const base = pkTrustee ? FUNDS.filter((x) => (x.trustee || '其他') === pkTrustee) : FUNDS;
    const cats = catsOf(base);
    if (pkCat && !cats.some((c) => c[0] === pkCat)) pkCat = '';   /* 换发行人后旧类别失效则回落 */
    pkCats.innerHTML = '<button type="button" class="dca-cat' + (pkCat === '' ? ' on' : '') + '" data-c="">' +
      TT('全部类别') + ' <i>' + base.length + '</i></button>' +
      cats.map(([k, n]) => '<button type="button" class="dca-cat' + (pkCat === k ? ' on' : '') +
        '" data-c="' + esc(k) + '">' + esc(typeLabel(k)) + ' <i>' + n + '</i></button>').join('');

    const list = base.filter((x) => {
      if (pkCat && x.type !== pkCat) return false;
      if (!q) return true;
      const hay = ((x.fundBase || x.fund || '') + ' ' + (x.scheme || '') + ' ' + (x.trustee || '')).toLowerCase();
      return hay.indexOf(q) >= 0;
    }).slice(0, 300);
    pkList.innerHTML = list.length
      ? list.map((x) => '<button type="button" class="dca-pk-item" data-id="' + x.id + '">' +
          '<span class="n">' + esc(x.fundBase || x.fund) + (x.unit ? '（' + esc(x.unit) + ' 类）' : '') + '</span>' +
          '<span class="s">' + esc(x.trustee || '') + ' · ' + esc(x.scheme || '') + '</span></button>').join('')
      : '<div class="dca-pk-empty">' + TT('没有符合条件的基金') + '</div>';
  }

  pkTrustees.addEventListener('click', (e) => {
    const b = e.target.closest('.dca-tside');
    if (!b) return;
    pkTrustee = b.getAttribute('data-t') || '';
    pkCat = '';
    renderPicker();
  });
  pkCats.addEventListener('click', (e) => {
    const b = e.target.closest('.dca-cat');
    if (!b) return;
    pkCat = b.dataset.c || '';
    renderPicker();
  });
  pkSearch.addEventListener('input', renderPicker);
  pkList.addEventListener('click', (e) => {
    const b = e.target.closest('.dca-pk-item');
    if (!b || !pkTarget) return;
    const f = FUNDS.find((x) => String(x.id) === b.dataset.id);
    pkTarget.id = String(b.dataset.id);
    pkTarget.btn.querySelector('.n').textContent = (f.fundBase || f.fund) + (f.unit ? '（' + f.unit + ' 类）' : '');
    pkTarget.btn.querySelector('.s').textContent = f.scheme || '';
    picker.hidden = true;
  });
  picker.querySelector('.dca-pk-x').addEventListener('click', () => { picker.hidden = true; });

  function openPicker(row) {
    pkTarget = row;
    picker.hidden = false;
    pkSearch.value = '';
    pkCat = '';
    pkTrustee = '';
    renderPicker();
    pkSearch.focus();
  }

  /* ---------------- 基金行 ---------------- */
  function addRow(fundId) {
    if (rows.length >= MAXF) return;
    const div = document.createElement('div');
    div.className = 'dca-frow';
    div.innerHTML =
      '<button type="button" class="dca-sel">' +
        '<span class="n">' + TT('选择基金') + '</span><span class="s"></span><em>▾</em></button>' +
      '<div class="dca-w"><input type="number" class="dca-wi" min="0" max="100" step="5" value="100"><span>%</span></div>' +
      '<button type="button" class="dca-del" title="' + TT('移除') + '">×</button>';
    wrap.querySelector('#dcaFunds').appendChild(div);
    const row = { div, btn: div.querySelector('.dca-sel'), wi: div.querySelector('.dca-wi'), id: '' };
    rows.push(row);
    div.querySelector('.dca-sel').addEventListener('click', () => openPicker(row));
    div.querySelector('.dca-del').addEventListener('click', () => {
      div.remove();
      rows = rows.filter((r) => r !== row);
      equalize();
      /* 2026-12-01（核验报告 B1）：删到 9 行后按钮仍是 disabled，无法补回第 10 行 */
      const addBtn = wrap.querySelector('#dcaAdd');
      if (addBtn) addBtn.disabled = rows.length >= MAXF;
    });
    if (rows.length > 1) equalize();
    /* 首只基金也要有删除按钮（用户反馈） */
    if (fundId && FUNDS) {
      const f = FUNDS.find((x) => String(x.id) === String(fundId));
      if (f) {
        row.id = String(f.id);
        row.btn.querySelector('.n').textContent = (f.fundBase || f.fund) + (f.unit ? '（' + f.unit + ' 类）' : '');
        row.btn.querySelector('.s').textContent = f.scheme || '';
      }
    }
    return row;
  }

  function equalize() {
    const n = rows.length;
    if (!n) return;
    const base = Math.floor(100 / n);
    rows.forEach((r, i) => { r.wi.value = i === n - 1 ? 100 - base * (n - 1) : base; });
  }

  function open(fundId) {
    wrap.hidden = false;
    document.body.classList.add('dca-open');
    ensureFunds().then(() => {
      if (!rows.length) addRow(fundId);
      else if (fundId && rows[0]) {
        const f = FUNDS.find((x) => String(x.id) === String(fundId));
        if (f) {
          rows[0].id = String(f.id);
          rows[0].btn.querySelector('.n').textContent = (f.fundBase || f.fund) + (f.unit ? '（' + f.unit + ' 类）' : '');
          rows[0].btn.querySelector('.s').textContent = f.scheme || '';
        }
      }
    });
  }
  function close() { wrap.hidden = true; document.body.classList.remove('dca-open'); }
  window.mpfOpenDCA = open;

  fab.addEventListener('click', () => open());
  wrap.querySelector('.dca-x').addEventListener('click', close);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  const onDocKey = (e) => {
    if (e.key !== 'Escape') return;
    if (!picker.hidden) { picker.hidden = true; return; }
    /* O4（2026-10-22 核查报告）：双月份选择器重构后 ymPop 已不存在，改为各自关闭 */
    if (ymStart.isOpen() || ymEnd.isOpen()) { ymStart.close(); ymEnd.close(); return; }
    if (!wrap.hidden) close();
  };
  window.__dcaDocHandlers.push({ type: 'keydown', fn: onDocKey });
  document.addEventListener('keydown', onDocKey);
  wrap.querySelector('#dcaAdd').addEventListener('click', () => {
    if (rows.length >= MAXF) return;
    addRow();
    if (rows.length >= MAXF) wrap.querySelector('#dcaAdd').disabled = true;
  });

  if (location.hash === '#dca' || /[?&]dca=1/.test(location.search)) open();

  /* ---------------- 计算 ---------------- */
  wrap.querySelector('#dcaGo').addEventListener('click', () => {
    const amount = parseFloat(wrap.querySelector('#dcaAmt').value) || 0;
    const res = wrap.querySelector('#dcaRes');
    const picked = rows.filter((r) => r.id);
    if (!amount) { res.innerHTML = '<div class="dca-err">' + TT('请填写每月供款额') + '</div>'; return; }
    if (!picked.length) { res.innerHTML = '<div class="dca-err">' + TT('请至少选择一只基金') + '</div>'; return; }
    const list = picked.map((r) => r.id + ':' + (parseFloat(r.wi.value) || 0)).join(',');
    /* 2026-12-01（核验报告 B1）：权重合计不是 100% 时，实际每月投入会变，
       必须明确告诉用户实际金额，不能只按比例缩水却不说。 */
    const wsum = picked.reduce((a, r) => a + (parseFloat(r.wi.value) || 0), 0);
    /* 提示放在结果区上方独立槽位，避免被随后的结果渲染覆盖 */
    const warnEl = wrap.querySelector('#dcaWarn');
    if (warnEl) {
      warnEl.innerHTML = (Math.abs(wsum - 100) > 0.01)
        ? '<div class="dca-warn">' + TQ('权重合计为 {w}%，实际每月投入为 {a} 港元（按供款额 × 权重计）。', {
          w: (Math.round(wsum * 100) / 100), a: (Math.round(amount * wsum) / 100).toLocaleString('zh-HK'),
        }) + '</div>'
        : '';
    }
    res.innerHTML = '';
    showSpin(true);
    const url = '/api/dca?amount=' + amount + '&start=' + encodeURIComponent(startYM) + '&end=' + encodeURIComponent(endYM) + '&funds=' + encodeURIComponent(list);
    const ask = (retry) => fetch(url, { cache: 'no-store' }).then((r) => r.text().then((txt) => {
      /* 2026-10-21：冷启动时网关可能返回 HTML 错误页，直接 r.json() 会抛 Unexpected token '<' */
      try { return JSON.parse(txt); } catch (e) {
        if (retry) return new Promise((ok) => setTimeout(ok, 1200)).then(() => ask(false));
        throw new Error(TT('数据服务暂时不可用（返回了非预期内容），请稍后重试'));
      }
    }));
    ask(true)
      .then((j) => {
        showSpin(false);
        const money = (v) => (v < 0 ? '-' : '') + 'HK$' + Math.abs(v).toLocaleString('en-US');
        const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');

        const renderResult = (allowPartial) => {
          const gaps = (j.gaps || []);
          const errs = (j.funds || []).filter((f) => f.error);
          let alertHTML = '';
          if (errs.length) {
            alertHTML += '<div class="dca-alert">' + TT('以下基金无法计算：') +
              errs.map((f) => '<b>' + esc(f.name || f.id) + '</b> ' + esc(f.error)).join('；') + '</div>';
          }
          /* 2026-10-21：区间内断档 → 先拦下，给「以可用月份计算」的选择 */
          if (gaps.length && !allowPartial) {
            alertHTML += '<div class="dca-alert">' +
              TT('以下基金在所选区间内缺少部分月份的日度净值，无法按完整区间计算：') + '<br>' +
              gaps.map((g) => {
                const why = g.tail
                  ? TQ('该基金 {m} 的净值尚未公布（月末价格还没出）', { m: j.end || g.firstMonth })
                  : (g.reason === 'late-launch'
                    ? TQ('该基金 {d} 才发行，因此只有 {f} 起的数据', { d: g.launch || '—', f: g.firstDate || g.firstMonth })
                    : TQ('该基金官网只提供 {f} 之后的净值（更早的未公布）', { f: g.firstDate || g.firstMonth }));
                return '<b>' + esc(g.name) + '</b>：' + why + '；所选区间 ' + esc(j.start || '') + ' ~ ' + esc(j.end || '') +
                  ' 中有 <b>' + g.gapMonths + '</b> 个月无数据。';
              }).join('<br>') +
              '<div style="margin-top:8px"><button type="button" class="btn sm" id="dcaPartial">' + TT('以可用月份计算') + '</button></div></div>';
            res.innerHTML = alertHTML;
            const pb = res.querySelector('#dcaPartial');
            if (pb) pb.addEventListener('click', () => renderResult(true));
            return;
          }
          if (!j.ok) {
            res.innerHTML = alertHTML + '<div class="dca-err">' + esc((j.funds && j.funds[0] && j.funds[0].error) || j.error || TT('该基金历史数据不足')) + '</div>';
            return;
          }
          /* 截止口径：各基金最新净值日不同时，按最早的那只截断并说明 */
          let cutNote = '';
          if (j.limitDate && j.limiter) {
            cutNote = '<div class="dca-note">' + TQ('由于「{f}」的净值只更新到 {d}，本次计算统一截止到 {d}。', { f: j.limiter, d: j.limitDate }) + '</div>';
          }
          res.innerHTML = alertHTML +
            '<div class="dca-kpis">' +
              '<div><span>' + TT('供款本金') + '</span><b>' + money(j.principal) + '</b></div>' +
              '<div><span>' + TT('当前市值') + '</span><b>' + money(j.value) + '</b></div>' +
              '<div><span>' + TT('收益金额') + '</span><b class="' + cls(j.gain) + '">' + money(j.gain) + '</b></div>' +
              '<div><span>' + TT('持仓收益率') + '</span><b class="' + cls(j.gain) + '">' + (j.rate == null ? '—' : (j.rate > 0 ? '+' : '') + j.rate + '%') + '</b></div>' +
            '</div>' +
            (function () {
              /* P1（复核报告）：各基金计价日可能不同，显示为区间而不是单日 */
              const dates = (j.funds || []).filter((f) => !f.error && f.lastDate).map((f) => f.lastDate).sort();
              const dTxt = !dates.length ? '—' : (dates[0] === dates[dates.length - 1] ? dates[0] : dates[0] + ' ~ ' + dates[dates.length - 1]);
              /* P1-b：区间终点用「所选结束月」，不再用被截断的 limitMonth */
              const bTxt = j.limitMonth || j.end || '';
              /* P2-1：多只基金时注明有几只缺期，避免误以为每只都投满 */
              const shortOnes = (j.funds || []).filter((f) => !f.error && f.gapMonths > 0).length;
              return '<div class="dca-note">' + TQ('共 {m} 期（{a} 至 {b}），净值日 {d}', {
                m: j.months, a: j.firstMonth || j.start || '', b: bTxt, d: dTxt }) +
                (shortOnes ? ' · ' + TQ('其中 {n} 只缺期，见下表', { n: shortOnes }) : '') + '</div>';
            })() +
            (j.warning ? '<div class="dca-alert">' + esc(j.warning) + '</div>' : '') +
            cutNote +
            (gaps.length ? '<div class="dca-note">' + TT('已按各基金实际可得的月份计算（部分基金存在缺月）。') + '</div>' : '') +
            /* 2026-10-23：明确口径——期末市值按「最新净值」估值，不是所选结束月份当月的净值 */
            '<div class="dca-note">' + TT('口径：每月按当月最后一个交易日的单位净值买入；期末市值按最新净值估值（不是结束月份当月净值），因此与「截至结束月」的算法会有小幅差异。') + '</div>' +
            '<table class="dca-tbl"><thead><tr><th>' + TT('基金') + '</th><th class="r">' + TT('占比') + '</th><th class="r">' + TT('供款本金') + '</th><th class="r">' + TT('当前市值') + '</th><th class="r">' + TT('收益率') + '</th></tr></thead><tbody>' +
            j.funds.map((f) => f.error
              ? '<tr><td>' + esc(f.id) + '</td><td colspan="4" class="muted">' + esc(f.error) + '</td></tr>'
              : '<tr><td>' + esc(f.name) + '<div class="dca-sub">' + esc(f.scheme) + (f.gapMonths > 0 ? ' · ' + TQ('缺 {n} 期', { n: f.gapMonths }) : '') + '</div></td>' +
                '<td class="r">' + f.weight + '%</td><td class="r">' + money(f.principal) + '</td>' +
                '<td class="r">' + money(f.value) + '</td>' +
                '<td class="r ' + cls(f.gain) + '">' + (f.rate == null ? '—' : (f.rate > 0 ? '+' : '') + f.rate + '%') + '</td></tr>').join('') +
            '</tbody></table>';
        };
        renderResult(false);
      })
      .catch((e) => {
        /* P0（2026-10-21 复核报告）：失败时必须关掉转圈，否则整页被遮罩锁死 */
        showSpin(false);
        const go = wrap.querySelector('#dcaGo');
        if (go) go.disabled = false;
        res.innerHTML = '<div class="dca-err">' + esc(e.message || e) + '</div>';
      });
  });

  ymStart.render(); ymEnd.render();

}
initDCABuild();
document.addEventListener('mpf:lang', () => {
  document.querySelectorAll('.dca-fab, .dca-wrap').forEach((n) => n.remove());
  (window.__dcaDocHandlers || []).forEach((h) => document.removeEventListener(h.type, h.fn));
  window.__dcaDocHandlers = [];
  initDCABuild();
});


/* 2026-10-28：旧的 #updBar 实现已并入 initUpdateBanner（统一一条，避免重复/冲突） */

/* ======================= 市场行情栏（2026-10-31 四版：全站共用，自 home.js 上移） =======================
 * 任何页面顶部固定可见（sticky + 旧内核 fixed 兜底）；首页点卡片跳「积金表现指数」，
 * 其他页点卡片回首页对应指数走势。 */
(function () {
  var NAMES = {
    MPFAVG: '强积金市场指数', MPF_STOCK: '股票积金', MPF_MIX: '混合积金',
    MPF_BOND: '债券积金', HSI: '恒生指数', SPX: '标普 500',
  };
  /* 2026-11-03（第三十三轮，领导要求）：强积金投向美股较多，上证指数替换为标普 500 */
  var ORDER = ['MPFAVG', 'MPF_STOCK', 'MPF_MIX', 'MPF_BOND', 'HSI', 'SPX'];
  /* 2026-11-03（第二十九轮，体检项）：英文全名太长，页头六张卡只能显示「MPF Marke…」。
     英文模式改用短名，中文/繁体仍用完整中文名。 */
  var SHORT_EN = { MPFAVG: 'MPF Index', MPF_STOCK: 'Equity', MPF_MIX: 'Mixed', MPF_BOND: 'Bond', HSI: 'HSI', SPX: 'S&P 500' };
  var LAST = null;   /* 缓存最近一次 /api/ticker 响应，供语言切换重渲染 */

  function esc(s) {
    if (window.__t2sActive && window.t2s) s = window.t2s(s);
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function TT(s) {
    /* 2026-11-01（6.0）：这里原本只走 window.t()，且行情栏只在 boot 渲染一次 →
       切繁/英后 6 张卡片仍是简体。TT 补 t2s 兜底，并在 mpf:lang 时用缓存重渲染。 */
    var v = (typeof window.t === 'function' && window.t(s, s)) || s;
    return (window.__t2sActive && window.t2s) ? window.t2s(v) : v;
  }
  function spark(series, up) {
    var w = 58, h = 24, n = series.length;
    if (n < 2) return '';
    var mn = Math.min.apply(null, series), mx = Math.max.apply(null, series);
    var rg = mx - mn || 1;
    var pts = series.map(function (v, i) {
      return (i / (n - 1) * w).toFixed(1) + ',' + (h - 3 - (v - mn) / rg * (h - 6)).toFixed(1);
    });
    var c = up ? '#d93025' : '#12996b';
    return '<svg class="tk-spark" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" aria-hidden="true">' +
      '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + c + '" stroke-width="1.6"/></svg>';
  }
  /* 2026-11-18（用户要求）：指数点位统一四舍五入保留 1 位小数，两站口径一致 */
  function fmt(v) {
    if (v == null || !isFinite(v)) return '—';
    const x = Math.round(v * 10) / 10;
    return x.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  function render(j) {
    var box = document.getElementById('mktTicker');
    if (!box || !j || !j.items) return;
    LAST = j;
    var cards = '';
    var EN = (document.documentElement.lang || '').indexOf('en') === 0;
    ORDER.forEach(function (k) {
      var it = j.items[k];
      if (!it) return;
      var up = it.chg > 0, flat = !it.chg;
      var cls = flat ? 'flat' : (up ? 'up' : 'down');
      var pct = (up ? '+' : '') + it.chg.toFixed(2) + '%';
      /* 2026-11-03（第三十一轮，用户要求）：悬浮提示里写清迷你线的时间维度（近 40 个交易日），
         否则没人知道这条小线是什么周期。 */
      /* 2026-11-03（第三十二轮）：提示文案按用户口吻润色 —— 说清这条折线是什么、数据到哪天 */
      /* 2026-11-03（第三十三轮）：数字已改区间收益，提示里写明区间与幅度，避免与单日混淆 */
      /* 2026-11-04（第三十四轮，用户要求）：说明改成「区间内涨跌幅」，并去掉「点击查看」的尾巴 */
      cards += '<button type="button" class="tk-card" data-tk="' + k + '" data-tip="' + esc(
        it.name + ' · ' + TQ('折线为近 {n} 个交易日的走势', { n: it.days || 40 }) + ' · ' +
        TQ('区间内涨跌幅 {p}', { p: (it.chg > 0 ? '+' : '') + Number(it.chg).toFixed(2) + '%' }) + ' · ' +
        TQ('数据截至 {d}', { d: it.asOf })
      ) + '">' +
        '<span class="tk-name">' + (EN && SHORT_EN[k] ? SHORT_EN[k] : TT(NAMES[k] || it.name)) + '</span>' +
        '<span class="tk-nums"><b class="tk-last">' + fmt(it.last) + '</b>' +
        '<b class="tk-chg ' + cls + '">' + pct + '</b></span>' +
        spark(it.spark, up) +
        '</button>';
    });
    box.querySelector('.tk-track').innerHTML = cards;
    box.querySelectorAll('.tk-card').forEach(function (b) {
      b.addEventListener('click', function () {
        var panel = document.getElementById('perfIdx');
        if (panel && panel.scrollIntoView) {
          panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
          if (typeof window.__piSelect === 'function') window.__piSelect(b.dataset.tk);
        } else {
          /* 非首页：回首页的「积金表现指数」并选中对应指数 */
          try { sessionStorage.setItem('piJump', b.dataset.tk); } catch (e) {}
          location.href = 'home.html#perfIdx';
        }
      });
    });
  }

  /* 旧内核 sticky 兜底：不支持 sticky 时用 fixed（引擎不支持时才启用，避免固定化导致的回流跳动） */
  function pinFallback() {
    var box = document.getElementById('mktTicker');
    if (!box) return;
    var ok = false;
    try { ok = (window.CSS && CSS.supports && (CSS.supports('position', 'sticky') || CSS.supports('position', '-webkit-sticky'))); } catch (e) { ok = true; }
    if (ok) return;
    var h = box.offsetHeight;
    window.addEventListener('scroll', function () {
      if (window.scrollY > box.offsetTop + h) { box.classList.add('pinned'); document.body.style.paddingTop = h + 'px'; }
      else { box.classList.remove('pinned'); document.body.style.paddingTop = ''; }
    }, { passive: true });
  }

  function boot() {
    var box0 = document.getElementById('mktTicker');
    if (!box0) return;
    /* 2026-11-02（第十八轮，用户要求）：左侧 × 关闭整条行情栏；不写 localStorage，刷新后自动恢复 */
    var xb = box0.querySelector('.tk-close');
    if (xb && !xb.__bound) { xb.__bound = 1; xb.addEventListener('click', function (e) { e.stopPropagation(); box0.style.display = 'none'; }); }
    pinFallback();
    fetch('/api/ticker').then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j) render(j); })
      .catch(function () { var box = document.getElementById('mktTicker'); if (box) box.style.display = 'none'; });
  }
  /* 语言切换：用缓存重渲染 6 张卡片（不重复请求接口） */
  document.addEventListener('mpf:lang', function () {
    if (LAST) render(LAST);
    /* 旧内核 fixed 兜底的高度随语言变化，重新量一次 */
    pinFallback();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

/* ======================= 自定义下拉（2026-11-01，6.0） =======================
 * 原生 <select> 的弹层由系统绘制，灰白底无法跟随站点设计语言（用户反馈）。
 * 这里保留原生 select 负责取值与 change 事件，外层用按钮 + 自绘 listbox 显示。 */
(function () {
  /* 2026-11-19：#fType/#fSub/#fTrustee 已改为多选组件（multifilter.js），不再走单选自绘下拉 */
  const IDS = ['#fRisk', '#perPage', '#rkRRisk', '#rkRTop', '#rkDimSel', '#rkRRetDim'];
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function enhance(sel) {
    if (!sel || sel.__mpfsel) return;
    sel.__mpfsel = 1;
    const wrap = document.createElement('span');
    wrap.className = 'mpfsel';
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    sel.classList.add('mpfsel-native');
    sel.setAttribute('tabindex', '-1');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mpfsel-btn';
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.innerHTML = '<span class="mpfsel-txt"></span><svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="#0866bb" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    wrap.appendChild(btn);
    const pop = document.createElement('div');
    pop.className = 'mpfsel-pop';
    pop.setAttribute('role', 'listbox');
    pop.hidden = true;
    wrap.appendChild(pop);

    const sync = () => {
      const o = sel.options[sel.selectedIndex];
      btn.querySelector('.mpfsel-txt').textContent = o ? o.textContent : '';
      btn.disabled = !!sel.disabled;
      btn.setAttribute('aria-expanded', pop.hidden ? 'false' : 'true');
    };
    /* 2026-11-02（第二十六轮）：允许代码里直接改 select.value 后刷新按钮文案（侧栏点发行人时用） */
    sel.__mpfselSync = sync;
    const isPerPage = sel.id === 'perPage' || sel.id === 'rkRTop';   /* 2026-11-02：榜单页每页显示同样支持自定义 */
    const build = () => {
      pop.innerHTML = Array.from(sel.options).map((o, i) =>
        '<button type="button" role="option" class="mpfsel-opt' + (i === sel.selectedIndex ? ' on' : '') + '" data-i="' + i + '"' + (o.disabled ? ' disabled' : '') + '>' + esc(o.textContent) + '</button>').join('');
      /* 2026-11-02（第十八轮，用户要求）：每页显示底部加「自定义条数」 */
      pop.classList.toggle('has-custom', isPerPage);
      if (isPerPage) {
        pop.insertAdjacentHTML('beforeend', '<div class="mpfsel-custom">' +
          '<input type="number" min="1" max="500" step="1" inputmode="numeric" placeholder="' + (typeof TT === 'function' ? TT('自定义') : '自定义') + '" aria-label="' + (typeof TT === 'function' ? TT('自定义每页条数') : '自定义每页条数') + '">' +
          '<button type="button" data-ok="1">' + (typeof TT === 'function' ? TT('确定') : '确定') + '</button></div>');
      }
    };
    const applyCustom = () => {
      const inp = pop.querySelector('.mpfsel-custom input');
      if (!inp) return;
      let n = parseInt(inp.value, 10);
      if (!isFinite(n) || n < 1) n = 1;
      if (n > 500) n = 500;
      let idx = Array.from(sel.options).findIndex((o) => String(o.value) === String(n));
      if (idx < 0) {
        const o = document.createElement('option');
        o.value = String(n);
        o.textContent = n + ' ' + (typeof TT === 'function' ? TT('条') : '条');
        sel.appendChild(o);
        idx = sel.options.length - 1;
      }
      sel.selectedIndex = idx;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      sync(); close(); btn.focus();
    };
    const open = () => {
      if (btn.disabled) return;
      /* 同时只允许一个下拉展开 */
      document.querySelectorAll('.mpfsel.open').forEach((w) => {
        if (w === wrap) return;
        w.classList.remove('open');
        const p2 = w.querySelector('.mpfsel-pop');
        if (p2) p2.hidden = true;
        const b2 = w.querySelector('.mpfsel-btn');
        if (b2) b2.setAttribute('aria-expanded', 'false');
      });
      build();
      pop.hidden = false;
      wrap.classList.add('open');
      const r = btn.getBoundingClientRect();
      const up = (window.innerHeight - r.bottom < 230) && r.top > 230;
      pop.classList.toggle('up', up);
      /* 2026-11-02：弹层按最长选项自适应宽度；贴右边缘时改为右对齐，避免溢出视口 */
      pop.classList.remove('align-r');
      const pr = pop.getBoundingClientRect();
      if (pr.right > window.innerWidth - 8) pop.classList.add('align-r');
      const cur = pop.querySelector('.mpfsel-opt.on');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
      btn.setAttribute('aria-expanded', 'true');
    };
    const close = () => {
      pop.hidden = true;
      wrap.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    };
    btn.addEventListener('click', (e) => { e.stopPropagation(); if (pop.hidden) open(); else close(); });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (pop.hidden) open(); }
      else if (e.key === 'Escape') close();
    });
    pop.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('.mpfsel-custom button')) { applyCustom(); return; }
      const b = e.target.closest ? e.target.closest('.mpfsel-opt') : null;
      if (!b || b.disabled) return;
      sel.selectedIndex = parseInt(b.dataset.i, 10);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      sync(); close(); btn.focus();
    });
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && e.target.closest && e.target.closest('.mpfsel-custom')) { e.preventDefault(); applyCustom(); }
    });
    document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    sel.addEventListener('change', sync);
    /* 选项被 buildFilters / 语言切换重建时，按钮文案自动跟随 */
    try { new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true }); } catch (e) {}
    sync();
  }
  function initCustomSelects() {
    IDS.forEach((s) => { const el = document.querySelector(s); if (el) enhance(el); });
  }
  window.__initCustomSelects = initCustomSelects;
  /* 2026-11-04（第三十六轮）：语言切换后按钮上的当前值要跟着变。
     applyI18n 改的是 <option> 的文本节点，MutationObserver 只监听 childList，捕不到，
     所以这里显式兜一次（曾出现英文页「Rows per page」选中的仍是「10 条」）。 */
  document.addEventListener('mpf:lang', () => {
    document.querySelectorAll('select.mpfsel-native').forEach((s) => { try { if (s.__mpfselSync) s.__mpfselSync(); } catch (e) {} });
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCustomSelects);
  else initCustomSelects();
})();

/* ======================= 简体彻底化（2026-11-01，6.0） =======================
 * 用户要求：只要当前是简体，页面上的所有字（包括基金名、计划名、受托人、持仓公司、
 * 资讯标题、下拉项、SVG 文本、placeholder/title）都必须是简体。
 * 之前只在 esc()/TT() 出口做转换，覆盖不到数据原值与第三方渲染。
 * 这里加一层 DOM 兜底：语言为 zh-Hans 时，任何新增/重绘的文本与属性统一过 t2s。
 * 说明：t2s 是「繁→简」逐字映射，对已简化的文本是幂等的；用 MutationObserver 防漏。 */
(function () {
  const ATTRS = ['placeholder', 'title', 'aria-label', 'data-tip', 'alt'];
  let busy = false, queued = false;
  function convAttrs(root) {
    if (!root.querySelectorAll) return;
    root.querySelectorAll(ATTRS.map((a) => '[' + a + ']').join(',')).forEach((el) => {
      for (const a of ATTRS) {
        const v = el.getAttribute(a);
        if (!v || !/[\u4e00-\u9fa5]/.test(v)) continue;
        const nv = window.t2s(v);
        if (nv !== v) { busy = true; el.setAttribute(a, nv); busy = false; }
      }
    });
  }
  function convText(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentNode;
        if (!p) return NodeFilter.FILTER_REJECT;
        const tag = p.nodeName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') return NodeFilter.FILTER_REJECT;
        return /[\u4e00-\u9fa5]/.test(n.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    const list = [];
    let n;
    while ((n = walker.nextNode())) list.push(n);
    for (const node of list) {
      const v = window.t2s(node.nodeValue);
      if (v !== node.nodeValue) { busy = true; node.nodeValue = v; busy = false; }
    }
  }
  function run() {
    if (!window.__t2sActive || typeof window.t2s !== 'function') return;
    convText(document.body);
    convAttrs(document.body);
  }
  function schedule() {
    if (queued || !window.__t2sActive) return;
    queued = true;
    setTimeout(() => { queued = false; run(); }, 120);
  }
  window.__applyT2S = run;
  window.__scheduleT2S = schedule;
  document.addEventListener('mpf:lang', () => setTimeout(schedule, 30));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
  try {
    new MutationObserver(() => { if (!busy) schedule(); })
      .observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  } catch (e) {}
})();

/* ==========================================================
   2026-11-04（第三十六轮）导出工作簿的「数据说明」封面
   用户要求：说明文字不要和表格挤在同一张表的前几行 —— 单独一张工作表，
   并带上公司名、网址与 LOGO；第二个工作表才是数据。
   ========================================================== */
window.loadLogoB64 = function () {
  if (window.__logoB64P) return window.__logoB64P;
  window.__logoB64P = fetch('img/logo-mark.png')
    .then((r) => (r.ok ? r.blob() : null))
    .then((b) => new Promise((res) => {
      if (!b) return res(null);
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.onerror = () => res(null);
      fr.readAsDataURL(b);
    }))
    .catch(() => null);
  return window.__logoB64P;
};

window.buildCoverSheet = function (o) {
  const opt = o || {};
  const NCOL = 6;
  const LAST = 'F';
  const rows = [];
  const merges = [];
  const site = opt.site || (location.origin + location.pathname).replace(/\/[^/]*$/, '/');
  const company = opt.company || TT('广州精研数据有限公司');
  const platform = opt.platform || TT('香港强积金数据平台');
  /* 合并列 B:F 的可用宽度（字符数）——用于按内容估算行高，避免文字被裁掉 */
  const MERGE_W = 122;
  const cjk = (v) => String(v == null ? '' : v).replace(/[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/g, 'xx').length;
  const hOf = (v, base) => {
    const lines = Math.max(1, Math.ceil(cjk(v) / MERGE_W));
    return Math.max(base || 20, lines * 17 + 6);
  };

  /* 品牌区：无 LOGO（用户 2026-11-04 要求去掉），公司名/平台/网址三行居中 */
  rows.push({ h: 30, cells: [{ v: company, s: 16 }] });
  merges.push('A1:' + LAST + '1');
  rows.push({ h: 22, cells: [{ v: platform + (opt.page ? ' · ' + opt.page : ''), s: 17 }] });
  merges.push('A2:' + LAST + '2');
  rows.push({ h: 20, cells: [{ v: site, s: 18 }] });
  merges.push('A3:' + LAST + '3');
  rows.push({ h: 10, cells: [] });

  const section = (t) => {
    const r = rows.length + 1;
    rows.push({ h: 28, cells: [{ v: t, s: 16 }] });
    merges.push('A' + r + ':' + LAST + r);
  };

  section(opt.title || TT('数据说明'));

  (opt.meta || []).forEach(([k, v]) => {
    const r = rows.length + 1;
    const val = v == null ? '' : String(v);
    rows.push({ h: hOf(val), cells: [{ v: k, s: 13 }, { v: val, s: 11 }] });
    merges.push('B' + r + ':' + LAST + r);
  });

  (opt.notes || []).forEach((txt) => {
    if (!txt) return;
    const r = rows.length + 1;
    rows.push({ h: hOf(txt), cells: [{ v: '', s: 0 }, { v: txt, s: 11 }] });
    merges.push('B' + r + ':' + LAST + r);
  });

  if (opt.columns && opt.columns.length) {
    rows.push({ h: 10, cells: [] });
    section(opt.colTitle || TT('列说明'));
    const hr = rows.length + 1;
    rows.push({ h: 24, cells: [{ v: TT('列名'), s: 2 }, { v: TT('含义 / 口径'), s: 14 }] });
    merges.push('B' + hr + ':' + LAST + hr);
    opt.columns.forEach(([n, d]) => {
      const r = rows.length + 1;
      rows.push({ h: hOf(d), cells: [{ v: n, s: 13 }, { v: d, s: 11 }] });
      merges.push('B' + r + ':' + LAST + r);
    });
  }

  rows.push({ h: 10, cells: [] });
  const r2 = rows.length + 1;
  const dis = TT('本文件由本站程序自动生成，数据来自各发行人官网与积金局公开资料，仅供研究参考，不构成投资建议；基金过往表现并非未来表现的指引，投资涉及风险。');
  rows.push({ h: hOf(dis, 30), cells: [{ v: dis, s: 19 }] });
  merges.push('A' + r2 + ':' + LAST + r2);

  return {
    name: opt.sheetName || TT('数据说明'),
    rows: rows,
    merges: merges,
    cols: [18, 24, 26, 24, 24, 24],
  };
};
