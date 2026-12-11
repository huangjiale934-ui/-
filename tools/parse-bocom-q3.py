# -*- coding: utf-8 -*-
"""交通銀行 Q3 便覽解析（tools/parse-bocom-q3.py）
====================================================================
2026-12-10：官方 2026Q3 便覽（2026-11-30 上傳）改为**双栏、每页两只基金**：
  · 左栏：評論 / 基金表現；右栏：資產分布 + 十大資產
  · 基金标题 = 字号 10 的「交通銀行…基金」行（每页两个，y 约 72 / 515）
  · 十大資產锚点「十大資產 Top 10 Holdings*」，行距约 8pt，权重在最右 x≈537
旧 bocom_holdings.py 按 Q2 单栏坐标（x≈387/532）解析，Q3 会串行并把 14 只写成 6 只。

用法：python tools/parse-bocom-q3.py tmp/bocom-q3.pdf [--dry]
"""
import io
import json
import os
import re
import sys

import pdfplumber

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOLD = os.path.join(BASE, "data", "holdings.json")
FUNDS = os.path.join(BASE, "data", "funds.json")
DRY = "--dry" in sys.argv
PDF = next((a for a in sys.argv[1:] if a.lower().endswith(".pdf")), "")


def titles(pg):
    """字号≈10 的基金标题行"""
    rows = {}
    for c in pg.chars:
        if abs(c["size"] - 10.0) < 0.3:
            rows.setdefault(round(c["top"]), []).append(c)
    out = []
    for y in sorted(rows):
        s = "".join(c["text"] for c in sorted(rows[y], key=lambda c: c["x0"]))
        m = re.search(r"(交通銀行[^\s]{2,20}?基金)\s*\^?$", s.strip())
        if m:
            out.append((y, m.group(1).replace(" ", "")))
    return out


def anchors(pg):
    ws = pg.extract_words(x_tolerance=2, y_tolerance=2)
    return [w for w in ws if "十大資產" in w["text"]]


def rows_between(pg, y0, y1, anchor_x):
    """在 [y0,y1) 内按行取「名称 + 权重」。
    2026-12-10：列位置因页而异（锚点 x 375~397，权重列 537~539），不能写死偏移。
    这里按行聚类，取该行最右的百分数作为权重，其左侧文字拼成名称。"""
    ws = [w for w in pg.extract_words(x_tolerance=2, y_tolerance=2)
          if y0 <= w["top"] < y1 and w["x0"] >= anchor_x - 12]
    ws.sort(key=lambda w: (w["top"], w["x0"]))
    clusters = []
    for w in ws:
        if clusters and abs(w["top"] - clusters[-1][0]) <= 4:
            clusters[-1][1].append(w)
        else:
            clusters.append([w["top"], [w]])
    out = []
    for _, line in clusters:
        line.sort(key=lambda w: w["x0"])
        pct = [w for w in line if re.match(r"^\d+(\.\d+)?%$", w["text"])]
        if not pct:
            continue
        wpct = pct[-1]
        nm = " ".join(w["text"] for w in line
                      if w["x0"] < wpct["x0"] - 4
                      and not re.match(r"^\d+(\.\d+)?%$", w["text"])
                      and not re.match(r"^\d{1,2}/\d{2}$", w["text"]))
        nm = re.sub(r"^\d{1,2}\.\s*", "", nm).strip()
        if len(nm) < 2:
            continue
        out.append({"name": nm[:60], "weight": float(wpct["text"].rstrip("%"))})
        if len(out) >= 10:
            break
    return out


def main():
    if not PDF:
        print("用法：python tools/parse-bocom-q3.py <pdf> [--dry]")
        return 2
    funds = json.load(open(FUNDS, encoding="utf-8"))["funds"]
    hld = json.load(open(HOLD, encoding="utf-8"))
    bc = [x for x in funds if "交通" in (x.get("trustee") or "") or "交通" in (x.get("scheme") or "")]
    pdf = pdfplumber.open(PDF)
    asof = "2026-09-30"
    # 不能取「第一个 dd/mm/yyyy」——首页还印着财政年度 31/12/2025，会把 asOf 拽回一年前
    # （表现为所有基金都判「asOf 倒退」而跳过）。取全册最晚日期。
    _dates = []
    for _p in pdf.pages[:3]:
        for _m in re.finditer(r"(\d{2})/(\d{2})/(20\d{2})", _p.extract_text() or ""):
            _dates.append("%s-%s-%s" % (_m.group(3), _m.group(2), _m.group(1)))
    if _dates:
        asof = max(_dates)
    ok = miss = 0
    for pno in range(1, len(pdf.pages)):
        pg = pdf.pages[pno]
        tl = titles(pg)
        an = anchors(pg)
        if not tl or not an:
            continue
        for i, a in enumerate(an):
            y0 = a["top"] + 6
            y1 = an[i + 1]["top"] if i + 1 < len(an) else min(y0 + 190, pg.height)
            name = None
            for ty, tv in tl:
                if ty < a["top"]:
                    name = tv
            if not name:
                continue
            top10 = rows_between(pg, y0, y1, a["x0"])
            core = name.replace("交通銀行", "").replace("成分基金", "").replace("基金", "").strip()
            tgt = None
            for v in bc:
                fb = v.get("fundBase") or v.get("fund") or ""
                if core and core in fb:
                    tgt = v
                    break
            if not tgt:
                print("  [?] 未匹配 %s (core=%s) top10=%d" % (name, core, len(top10)))
                miss += 1
                continue
            if len(top10) < 5:
                print("  [!] #%s %s 只解析到 %d 条，跳过" % (tgt["id"], name, len(top10)))
                miss += 1
                continue
            print("  ✔ #%s %s top10=%d" % (tgt["id"], name[:20], len(top10)), flush=True)
            if not DRY:
                cur = hld["funds"].setdefault(str(tgt["id"]), {})
                if cur.get("asOf") and cur["asOf"] > asof:
                    continue
                cur["asOf"] = asof
                cur["src"] = "交通銀行信託基金便覽 PDF（FFS %sQ%d）" % (asof[:4], (int(asof[5:7]) - 1) // 3 + 1)
                cur["top10"] = top10
            ok += 1
    if not DRY:
        import time as _t
        hld["updatedAt"] = int(_t.time() * 1000)
        with io.open(HOLD, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(hld, ensure_ascii=False, separators=(",", ":")))
        print("写入 %d 只（未匹配/不足 %d 处）" % (ok, miss))
    else:
        print("dry：可写 %d 只（未匹配/不足 %d）" % (ok, miss))
    # 一只都没认出来 → 交给旧版解析器兜底（退出码 2 便于 shell 判断）
    return 0 if ok else 2


if __name__ == "__main__":
    sys.exit(main())
