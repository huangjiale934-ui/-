# -*- coding: utf-8 -*-
"""友邦季度/月度基金表現概覽解析（aia_fpr_holdings.py）
====================================================================
背景：友邦 9 月概覽（2026-09-30）官方 PDF，21 只基金全部含 TOP TEN + 資產分布，
而本站此前停在 07-31（HANDOVER-9.0 §7 P0-1 / P1-7）。
PDF: https://www.aia.com.hk/content/dam/hk-wise/pdf/form-library/form-and-guides/
     employer/forms/aia-mpf-prime-value-choice-fund-performance-review-sep-2026.pdf
     （月份只能缩写 sep/oct/...，全称 404，见 REFERENCE-datasources 友邦行）
版式（2026-09 实测）：
  每只基金一页；页首「截至2026年9月30日 As at 30 September 2026」；
  資產分布：单行「3.67%日本股票 Japan Equities」（extract_text 可直接按行解析）；
  TOP TEN：左列名称（双语）+ 固定列百分比（p7 x≈232）；名称行内还混着票息%
  （US TREASURY N/B 4.375% 31/01/2032 → 权重列以「列位 x」区分，绝不取列外百分比）；
  偶发孤儿行（'C'、'01/09/2032'）并入相邻权重行。
名称口径与已入库 07-31 数据一致：取英文名（含票息与到期日）。
用法：python aia_fpr_holdings.py <tmp 下的文件名> [--write]
"""
import json
import os
import re
import sys
import time

import pdfplumber

BASE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(BASE, "data")
HOLD = os.path.join(DATA, "holdings.json")

SRC_NAME = "友邦強積金優選計劃基金表現概覽 PDF"


def tokens_by_row(chars, y0, y1, x_min=0):
    """字符级 token 化（行聚类阈值 4.5pt，横向 gap<6.5 合并）。chars 由调用方给出
    （重影页先按 (x, y) 去重）。"""
    cs = [c for c in chars if y0 <= c["top"] <= y1 and c["x0"] >= x_min]
    cs.sort(key=lambda c: c["top"])
    clusters = []
    for c in cs:
        if clusters and abs(c["top"] - clusters[-1][0]["top"]) <= 4.5:
            clusters[-1].append(c)
        else:
            clusters.append([c])
    out = []
    for cl in clusters:
        y = cl[0]["top"]
        scs = sorted(cl, key=lambda c: c["x0"])
        toks, cur = [], None
        for c in scs:
            if cur and c["x0"] - cur["xe"] < 6.5:
                cur["t"] += c["text"]
                cur["xe"] = c["x1"]
            else:
                if cur:
                    toks.append(cur)
                cur = {"x": c["x0"], "xe": c["x1"], "t": c["text"]}
        if cur:
            toks.append(cur)
        out.append((y, toks))
    return out


def parse_page(pg, mine):
    chars = pg.chars
    # 重影去重（p10/p11 实测：整页字形被两层内容流各画一遍，坐标完全相同；
    # extract_text/extract_words 因此出现「亞亞歐歐」）。按 (x, y, 字符) 精确键去重，
    # 对正常页无害（同位同字形即重印，本就该去重）。
    seen, dd = set(), []
    for c in chars:
        k = (round(c["x0"], 1), round(c["top"], 1), c["text"])
        if k in seen:
            continue
        seen.add(k)
        dd.append(c)
    chars = dd
    rows = tokens_by_row(chars, 0, 1e9)
    lines = [" ".join(tk["t"] for tk in toks) for _, toks in rows]
    t = "\n".join(lines)
    if "TOP TEN" not in t:
        return None, None, None, None
    m = re.search(r"截至(\d{4})年(\d{1,2})月(\d{1,2})日", t)
    asof = "%s-%02d-%02d" % (m.group(1), int(m.group(2)), int(m.group(3))) if m else None
    name = None
    for l in lines[:8]:
        ls = l.replace(" ", "").rstrip("*^#").strip()
        if ls in mine:
            name = ls
            break
    # ---- alloc：行内「3.67%日本股票 Japan Equities」 ----
    # 只取「資產分布」区块（到「基金表現」/「TOP TEN」为止），否则基金经理报告的
    # 「-1.02%回報」会被误收（9 月页实测）
    alloc = []
    a0 = t.find("資產分布")
    if a0 < 0:
        a0 = t.find("ASSET ALLOCATION")
    if a0 >= 0:
        a1 = t.find("基金表現", a0)
        a2 = t.find("TOP TEN", a0)
        ends = [x for x in (a1, a2) if x > a0]
        seg = t[a0:min(ends) if ends else a0 + 1600]
        ls_list = [l.strip() for l in seg.split("\n")]
        for i, l in enumerate(ls_list):
            m2 = re.search(r"(\d+\.\d+)%([一-鿿（)（）][^\s]*)", l)
            if m2:
                lbl = m2.group(2)
                if lbl not in [a["label"] for a in alloc]:
                    alloc.append({"label": lbl, "weight": float(m2.group(1))})
                continue
            # 跨行对：标签在上一行行尾（可混排英文）、数值在下一行（p8 實測
            # '...investments 美國債券 United States Bonds' / '(rather than...). 29.87%'）
            m_cand = re.search(r"([一-鿿]{2,8})(?:\s+[A-Za-z][A-Za-z\s]*)?$", l)
            if m_cand and "%" not in l and i + 1 < len(ls_list):
                m4 = re.search(r"(\d+\.\d+)%", ls_list[i + 1])
                if m4 and not re.search(r"[一-鿿]", ls_list[i + 1][m4.end():]):
                    lbl = m_cand.group(1)
                    if lbl not in [a["label"] for a in alloc]:
                        alloc.append({"label": lbl, "weight": float(m4.group(1))})
    # ---- top10：字符级行分组，权重=权重列 x 的百分数 ----
    hy = None
    for y, toks in rows:
        if "TOP TEN" in " ".join(tk["t"] for tk in toks):
            hy = y
            break
    top10 = []
    if hy is not None:
        y_stop = hy + 185
        for y, toks in rows:
            if y > hy and "基金經理報告" in " ".join(tk["t"] for tk in toks):
                y_stop = min(y_stop, y - 2)
        sec_rows = [r for r in rows if hy <= r[0] <= y_stop][2:]
        entries = []
        for y, toks in sec_rows:
            pcts = [tk for tk in toks if re.match(r"^\d+\.\d+%$", tk["t"])]
            if not pcts:
                entries.append({"y": y, "name": " ".join(tk["t"] for tk in toks).strip(), "w": None})
                continue
            wtok = pcts[0]
            nm = " ".join(tk["t"] for tk in toks if tk["xe"] <= wtok["x"]).strip()
            entries.append({"y": y, "name": nm, "w": float(wtok["t"].rstrip("%"))})
        fixed = []
        for e in entries:
            if e["w"] is None:
                if e["name"] and fixed:
                    fixed[-1]["name"] += " " + e["name"]
                continue
            fixed.append(e)
        for e in fixed:
            if not e["w"] or not e["name"]:
                continue
            words_n = e["name"].split()
            en = [w2 for w2 in words_n if not re.search(r"[一-鿿]", w2)]
            nm2 = " ".join(en) if en else e["name"]
            nm2 = re.sub(r"\s+", " ", nm2).strip(" -")
            if len(nm2) >= 2:
                top10.append({"name": nm2, "weight": e["w"]})
            if len(top10) >= 10:
                break
    return name, asof, top10, alloc


def main():
    fname = sys.argv[1] if len(sys.argv) > 1 else "aia-fpr.pdf"
    path = os.path.join(BASE, "tmp", fname)
    do_write = "--write" in sys.argv
    hld = json.load(open(HOLD, encoding="utf-8"))
    FN = json.load(open(os.path.join(DATA, "funds.json"), encoding="utf-8"))["funds"]
    mine = {}
    for x in FN:
        if "友邦" in (x.get("trustee") or ""):
            mine[x.get("fundBase")] = x
    pdf = pdfplumber.open(path)
    results = {}
    unmatched = []
    asof = None
    for pi, pg in enumerate(pdf.pages):
        name, asof_pg, top10, alloc = parse_page(pg, mine)
        if asof_pg:
            asof = asof_pg
        if not name or not top10 or len(top10) < 5:
            continue
        x = mine.get(name)
        if not x:
            unmatched.append((pi + 1, name))
            continue
        results[str(x["id"])] = {"name": name, "top10": top10, "alloc": alloc, "asOf": asof_pg}
    print("报告期:", asof, "| 解析出", len(results), "只；未匹配", unmatched[:4])

    if do_write:
        n_ok = 0
        for fid, r in results.items():
            old = hld["funds"].get(fid) or {}
            if (old.get("asOf") or "") > (r["asOf"] or ""):
                print("跳过 #%s（已入库 asOf 较新）" % fid)
                continue
            hld["funds"][fid] = {
                "asOf": r["asOf"],
                "src": "%s（%s）" % (SRC_NAME, r["asOf"]),
                "top10": r["top10"],
                "alloc": r["alloc"],
                "allocTitle": "資產分布",
                "allocSum": round(sum(a["weight"] for a in r["alloc"]), 2),
            }
            n_ok += 1
        hld["count"] = len(hld["funds"])
        hld["updatedAt"] = int(time.time() * 1000)
        json.dump(hld, open(HOLD, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
        print("写入 %d 只；holdings 共 %d" % (n_ok, hld["count"]))
    else:
        for fid, r in list(results.items())[:3]:
            s = sum(a["weight"] for a in r["alloc"])
            print("#%s %s top10=%d alloc=%d sum=%.2f" % (fid, r["name"], len(r["top10"]), len(r["alloc"]), s))


if __name__ == "__main__":
    main()
