# -*- coding: utf-8 -*-
"""积金局「基金风险标记(%)」抓取（tools/mpfa-risk-indicator.py）
====================================================================
背景（2026-12-10 用户指出）：积金局基金资讯表的「基金风险标记（%）」默认隐藏
（表头旁有「按此以顯示風險標記」的开关），列表 HTML 里没有该列；但每只基金的
详情页 `cf_detail.jsp?cf_id=<id>` 里明确印着「基金風險標記  x.xx%」。

做法：按 funds.json 的 id（= cf_id）逐只取详情页，抽取风险标记，写入
`riskInd`（数值，%）与 `riskIndAsOf`（积金局最新数据日）。只在缺失或数据日
前进时抓，避免每天 453 次请求。

用法：
  python tools/mpfa-risk-indicator.py            # 只补缺失/过期的
  python tools/mpfa-risk-indicator.py --force    # 全量重抓
  python tools/mpfa-risk-indicator.py --dry
"""
import io
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor

from curl_cffi import requests as cffi

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FUNDS = os.path.join(BASE, "data", "funds.json")
FORCE = "--force" in sys.argv
DRY = "--dry" in sys.argv
BASE_URL = "https://mfp.mpfa.org.hk/tch/cf_detail.jsp?cf_id="


def parse_indicator(html):
    i = html.find("基金風險標記")
    if i < 0:
        return None
    seg = html[i:i + 1200]
    txt = re.sub(r"<[^>]+>", " ", seg)
    m = re.search(r"(\d+(?:\.\d+)?)\s*%", txt)
    if not m:
        return None
    v = float(m.group(1))
    if not (0 <= v <= 100):
        return None
    return v


def fetch_one(fid):
    try:
        r = cffi.get(BASE_URL + str(fid), impersonate="chrome", timeout=45,
                     headers={"Referer": "https://mfp.mpfa.org.hk/tch/mpp_list.jsp",
                              "Accept": "text/html,application/xhtml+xml"})
        if r.status_code != 200:
            return fid, None
        return fid, parse_indicator(r.text)
    except Exception:
        return fid, None


def main():
    data = json.load(open(FUNDS, encoding="utf-8"))
    funds = data.get("funds") or []
    asof = data.get("dataAsOf") or ""
    todo = [f for f in funds
            if FORCE or f.get("riskInd") is None or (asof and f.get("riskIndAsOf") != asof)]
    print("待抓 %d 只（总 %d，数据日 %s）" % (len(todo), len(funds), asof or "-"))
    if DRY:
        return 0
    ok = bad = 0
    res = {}
    with ThreadPoolExecutor(max_workers=4) as ex:
        for fid, v in ex.map(fetch_one, [f["id"] for f in todo]):
            if v is None:
                bad += 1
            else:
                res[str(fid)] = v
                ok += 1
    for f in funds:
        v = res.get(str(f["id"]))
        if v is not None:
            f["riskInd"] = v
            f["riskIndAsOf"] = asof
    data["riskIndUpdatedAt"] = int(__import__("time").time() * 1000)
    with io.open(FUNDS, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(data, ensure_ascii=False))
    print("写入 %d 只，失败 %d 只；样例 %s" % (ok, bad, list(res.items())[:3]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
