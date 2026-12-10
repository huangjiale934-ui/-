# -*- coding: utf-8 -*-
"""mpf.hk 季度补仓（tools/mpfhk-q3.py）—— 只补「未到 Q3」的基金
====================================================================
背景（2026-12-10）：发行人官网仍卡在 Q2（BCT 被 CloudFront 封 IP、AMTD Drive 内容仍是
Jun-2026、MPFA 便覽 MT 系列仍 30/06）。第三方站 mpf.hk 的逐只基金页转载了供应商便覽，
数据日期已到 2026-09-30，索引覆盖 308 只（富達 23、交通 14、尚乘 16、中銀保誠 17…）。

与旧脚本 mpfhk_holdings.py 的区别（重要）：
  · 旧脚本 `hld["funds"][id] = {...}` 整对象替换，会抹掉 alloc / allocSum / allocTitle；
  · 本脚本只 merge 三个键：top10 / asOf / src，其余原样保留；
  · 只在 asOf 前进时写；asOf 倒退或不足 Q3 一律跳过；
  · 默认 dry-run，`--write` 才落盘。

用法：
  python tools/mpfhk-q3.py            # 只报告（会写 tmp/mpfhk-q3-report.json）
  python tools/mpfhk-q3.py --write    # 合并写回 holdings.json
"""
import json
import os
import re
import sys
import time

from curl_cffi import requests as cffi

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, "data")
HOLD = os.path.join(DATA, "holdings.json")
FUNDS = os.path.join(DATA, "funds.json")
IDX = os.path.join(BASE, "tmp", "mpfhk_index.json")
REPORT = os.path.join(BASE, "tmp", "mpfhk-q3-report.json")
Q3 = "2026-09-30"

WRITE = "--write" in sys.argv


def norm(s):
    return re.sub(r"[\s\-（）()【】\[\]·、,，.。]", "", s or "").replace("強積金", "").replace("基金", "")


NOISE = ["強積金", "退休集成信託", "計劃", "基金", "MPF", "BCT", "信安", "宏利", "東亞",
         "富達", "AMTD", "我的", "中銀保誠", "交通銀行", "尚乘", "景順", "安聯", "累積"]
PUNCT = re.compile(r"[\s\-–—（）()【】\[\]·、,，.。+]")


def key_of(name, scheme=""):
    """去掉计划名/受托人前缀/单位类别样式差异后取比较键。
    例：'富達退休集成信託 - 65歲後基金' 与 '65歲後基金' → '65歲後'
        '信安中國股票基金 - D類單位' 与 '信安中國股票基金 - D類單位' → '中國股票d類單位'"""
    s = name or ""
    if scheme:
        s = s.replace(scheme, "")
    for w in NOISE:
        s = s.replace(w, "")
    return PUNCT.sub("", s)


def unit_tag(s):
    m = re.search(r"([DNIA])\s*類?單位", s or "")
    return m.group(1) if m else ""


def parse_page(t):
    """返回 (asOf, top10, alloc)"""
    asof = None
    m = re.search(r"數據截至\s*(\d{4})-(\d{2})-(\d{2})", t)
    if m:
        asof = "%s-%s-%s" % (m.group(1), m.group(2), m.group(3))
    top10 = []
    i = -1
    for m in re.finditer(r'<table class="mpf-fd-tbl[^"]*"', t):
        seg0 = t[m.start():m.start() + 700]
        if "證券名稱" in seg0 or "十大" in seg0:
            i = m.start()
            break
    if i >= 0:
        seg = t[i:i + 5000]
        for row in re.findall(r"<tr>(.*?)</tr>", seg, re.S):
            cells = [re.sub(r"<[^>]+>", "", c).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
            if len(cells) < 3:
                continue
            pct = re.match(r"^(\d+(?:\.\d+)?)%$", cells[-1])
            if not pct:
                continue
            nm = re.sub(r"&amp;", "&", cells[1]).strip()
            if nm and len(nm) >= 2:
                top10.append({"name": nm[:60], "weight": float(pct.group(1))})
            if len(top10) >= 10:
                break
    return asof, top10


def load_index():
    """索引缺失时自动下载（云端 runner 的 tmp/ 是空的，不能依赖本机产物）。"""
    if os.path.exists(IDX):
        try:
            return json.load(open(IDX, encoding="utf-8"))
        except Exception:
            pass
    url = "https://mpf.hk/wp-content/uploads/mpf-search-index-zh.json"
    r = cffi.get(url, impersonate="chrome", timeout=60)
    r.raise_for_status()
    data = r.json()
    os.makedirs(os.path.dirname(IDX), exist_ok=True)
    with open(IDX, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False)
    return data


def main():
    idx = load_index()
    hld = json.load(open(HOLD, encoding="utf-8"))
    funds = json.load(open(FUNDS, encoding="utf-8"))["funds"]

    # 索引：按（计划名, 比较键）建表；sc 与我们的 scheme 同名率高
    by_scheme = {}
    by_key = {}
    for e in idx:
        sc = e.get("sc") or ""
        k = key_of(e.get("t") or "", sc)
        by_scheme.setdefault((sc, k), []).append(e)
        by_key.setdefault(k, []).append(e)

    gaps = []
    for f in funds:
        cur = hld["funds"].get(str(f["id"])) or {}
        if (cur.get("asOf") or "") and cur["asOf"] >= Q3:
            continue
        if not cur.get("asOf"):
            continue          # 官方从未披露的（新基金）不靠第三方填
        gaps.append(f)

    s = cffi.Session(impersonate="chrome")
    report = {"checkedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "gaps": len(gaps), "rows": []}
    ok = noidx = old = weak = 0
    for f in sorted(gaps, key=lambda x: x["scheme"]):
        fid = str(f["id"])
        key = key_of(f.get("fund") or "", f["scheme"])
        cands = list(by_scheme.get((f["scheme"], key), []))
        if not cands:
            # 同计划名不完全一致（mpf.hk 用「BCT 強積金 - 明智之選」等写法）→ 只按比较键
            cands = list(by_key.get(key, []))
        if not cands:
            # 退一步：去掉单位类别后再比（N 类 / 无单位）
            k2 = re.sub(r"[DNIA]類單位", "", key)
            for (sc, k), arr in by_scheme.items():
                if re.sub(r"[DNIA]類單位", "", k) == k2:
                    cands.extend(arr)
        if not cands:
            noidx += 1
            report["rows"].append({"id": fid, "scheme": f["scheme"], "fund": f["fund"], "status": "idx-miss"})
            continue
        # 同名多页时优先同计划，其次单位类别一致
        cands.sort(key=lambda e: (0 if e.get("sc") == f["scheme"] else 1,
                                  0 if unit_tag(e.get("t")) == unit_tag(f.get("fund")) else 1))
        ent = cands[0]
        row = {"id": fid, "scheme": f["scheme"], "fund": f["fund"], "url": ent.get("u"), "c": ent.get("c")}
        try:
            r = s.get(ent["u"], timeout=45)
            asof, top10 = parse_page(r.text)
        except Exception as e:
            row["status"] = "err:" + str(e)[:40]
            report["rows"].append(row)
            continue
        row["asOf"] = asof
        row["top10"] = len(top10)
        if not asof or asof < Q3:
            old += 1
            row["status"] = "still-old(%s)" % asof
        elif len(top10) < 8:
            weak += 1
            row["status"] = "weak(%d)" % len(top10)
        else:
            ok += 1
            row["status"] = "ok"
            if WRITE:
                cur = hld["funds"].setdefault(fid, {})
                cur["top10"] = top10
                cur["asOf"] = asof
                cur["src"] = "mpf.hk 基金頁（供應商基金便覽轉載，%s）" % asof
        report["rows"].append(row)
        time.sleep(0.35)

    report["summary"] = {"ok": ok, "still_old": old, "weak": weak, "idx_miss": noidx, "gaps": len(gaps)}
    json.dump(report, open(REPORT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("可补 %d / 仍旧 %d / 条数不足 %d / 索引未覆盖 %d（缺口 %d）" % (ok, old, weak, noidx, len(gaps)))
    if WRITE:
        hld["updatedAt"] = int(time.time() * 1000)
        tmp = HOLD + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(hld, ensure_ascii=False))
        os.replace(tmp, HOLD)
        print("已写入 data/holdings.json")
    else:
        print("（dry-run，报告见 tmp/mpfhk-q3-report.json）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
