# -*- coding: utf-8 -*-
"""中银保诚 BOCI 季度便览解析（bocpt_boci_holdings.py）
====================================================================
背景：受托人站 bocpt.com 的季度 PDF 链接已全部占位化（2026-12-01 实测 3q26/2q26
均返回 66KB HTML），但投资管理人官网 BOCI 的季度文件仍可下载：
  https://www.boci-pru.com.hk/Doc/Download_C/MPF%20Factsheet%20D.pdf  = 2026Q3（簡易計劃）
  https://www.boci-pru.com.hk/Doc/Download_C/MPF%20Factsheet%20C.pdf  = 2026Q2（簡易計劃）
版式（Q2/Q3 相同，28 页，报告期在封面「匯報日 Reporting Date」）：
  每只基金一页；右栏「基金資產分佈*」是图表，文字层标签与数值交错；
  「十大資產項目」的权重列在右缘 x>=548，名称内票息%（US TREASURY 4.125%）
  不能误当权重；PDF 数字常带字距（'2 . 4 %'），extract_words 会丢 → 全部用字符级 token。
  配对规则（Q2 全 17 只经 holdings.json 真值校准）：数值在标签下方 9–24pt、|dx|<=26。
用法：python bocpt_boci_holdings.py <tmp 下的文件名> [--calibrate] [--write]
  --calibrate 必须先跑且全绿，才允许 --write。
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

SRC_NAME = {"boc-factsheet-d.pdf": "簡易強積金計劃",
            "boc-factsheet-c.pdf": "簡易強積金計劃"}


def tokens_by_row(pg, y0, y1, x_min=0):
    """字符级 token 化：行用顺序聚类（阈值 4.5pt——同一行的字形 top 有 ±2.5 抖动，
    而表格行距 >=10pt），行内横向 gap<6.5 的字符合并为 token。"""
    cs = [c for c in pg.chars if y0 <= c["top"] <= y1 and c["x0"] >= x_min]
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
                cur["chars"].append(c)
            else:
                if cur:
                    toks.append(cur)
                cur = {"x": c["x0"], "xe": c["x1"], "t": c["text"], "chars": [c]}
        if cur:
            toks.append(cur)
        out.append((y, toks))
    return out


def sub_split(tk):
    """把一个 token 按脚本类（数字/百分号、CJK、拉丁）与字符间隙 >8 再切。
    解决「同一视觉行里，甲饼块的数值与乙饼块的中文标签被合并成一个 token」：
    如 '4.7% 醫療保健'、'印度11.0%'、'挪威Norway奧地利'。"""
    out = []
    cur = None
    for c in tk["chars"]:
        ch = c["text"]
        cls = "num" if re.match(r"[0-9.%]", ch) else ("cjk" if re.match(r"[一-鿿（）()]", ch) else "lat")
        gap = (c["x0"] - cur["xe"]) if cur else 99
        if cur and gap <= 8 and cls == cur["cls"]:
            cur["t"] += ch
            cur["xe"] = c["x1"]
            cur["chars"].append(c)
        else:
            if cur:
                out.append(cur)
            cur = {"x": c["x0"], "xe": c["x1"], "t": ch, "cls": cls, "chars": [c]}
    if cur:
        out.append(cur)
    return out


def pct_val(t):
    t2 = t.replace(" ", "")
    m = re.match(r"^(\d+(?:\.\d+)?)%$", t2)
    return float(m.group(1)) if m else None


def parse_alloc(pg, words, vocab=()):
    """资产分布图表配对：
    1. 收集（token 经 sub_split 拆掉「数值粘标签」）；
    2. 词典切分——并排小标签（比利時+芬蘭）间隙过小时合并成一个 token，
       若能被该基金旧分布标签**完整切分**成 >=2 个已知词，就按字符宽度比例
       拆成子标签（配对前完成，同名子词由 used_l 天然去重）；
    3. 贪心唯一配对：数值在标签下方 9–24pt、|dx|<=30；
    4. 吸收同行无主 CJK token（電+信、現金+及其他）；
    5. 合计须落在 70–106，宁缺勿错。"""
    cands = [w for w in words if "資產分佈" in w["text"] and w["x0"] >= 250]
    if not cands:
        return []
    anchor_y = min(w["top"] for w in cands)
    rows = tokens_by_row(pg, anchor_y + 6, anchor_y + 168, x_min=80)
    labels, pcts = [], []
    for y, toks in rows:
        toks2 = []
        for tk in toks:
            has_cjk = bool(re.search(r"[一-鿿]", tk["t"]))
            has_lat = bool(re.search(r"[A-Za-z]", tk["t"]))
            needs = ("%" in tk["t"]) or (has_cjk and has_lat)
            toks2.extend(sub_split(tk) if needs else [tk])
        for tk in toks2:
            has_cjk = bool(re.search(r"[一-鿿]", tk["t"]))  # 逐 token 重算（勿沿用行末旧值）
            v = pct_val(tk["t"])
            if v is not None:
                pcts.append((tk["x"], y, v))
            elif re.match(r"^(\d+(?:\.\d+)?)%", tk["t"].replace(" ", "")):
                pcts.append((tk["x"], y, float(re.match(r"^(\d+(?:\.\d+)?)", tk["t"].replace(" ", "")).group(1))))
            elif has_cjk and not any(
                    b in tk["t"] for b in ("此成分基金", "計劃詳情", "行業分類")):
                labels.append({"x": tk["x"], "y": y, "xe": tk["xe"], "t": tk["t"].strip("*^ ")})
    if not labels or not pcts:
        return []

    # 2026-12-01：跨行标签拼接。PDF 会把长标签折成两行（实测 231：
    # 「亞洲(日本，中國內地及」在 y=508、「中國香港除外)」在 y=516、x 相差 16），
    # 原逻辑只做同行吸收，续行留在外面 → 名称被截断。此处按「括号未闭合」判定，
    # 向后找 y 差 4–14、x 相近的 CJK 标签并回主标签，直到括号配平。
    labels.sort(key=lambda b: (b["y"], b["x"]))
    merged, taken = [], set()
    for i, lb in enumerate(labels):
        if i in taken:
            continue
        txt = lb["t"]
        xe = lb["xe"]
        guard = 0
        while (txt.count("(") + txt.count("（")) > (txt.count(")") + txt.count("）")) and guard < 3:
            guard += 1
            nxt = None
            for j in range(i + 1, len(labels)):
                if j in taken:
                    continue
                cand = labels[j]
                dy = cand["y"] - lb["y"]
                dx = cand["x"] - lb["x"]
                if 4 <= dy <= 14 and -12 <= dx <= 45 and re.search(r"[一-鿿]", cand["t"]):
                    nxt = (j, cand)
                    break
                if dy > 16:
                    break
            if not nxt:
                break
            taken.add(nxt[0])
            txt += nxt[1]["t"]
            xe = max(xe, nxt[1]["xe"])
        merged.append({"x": lb["x"], "y": lb["y"], "xe": xe, "t": txt})
    labels = merged

    # 词典切分（配对前）：完整可切且 >=2 词才拆
    vs = sorted({v for v in vocab if len(v) >= 2}, key=len, reverse=True)

    def seg(w):
        w = re.sub(r"\s", "", w)
        if w in vs:
            return None
        res, i = [], 0
        while i < len(w):
            for v in vs:
                if w.startswith(v, i):
                    res.append(v)
                    i += len(v)
                    break
            else:
                return None
        return res if len(res) >= 2 else None

    new_labels = []
    for lb in labels:
        parts = seg(lb["t"])
        if not parts:
            new_labels.append(lb)
            continue
        unit = ((lb["xe"] - lb["x"]) / max(len(re.sub(r"\s", "", lb["t"])), 1)) or 8
        pos = 0
        for part in parts:
            cx = lb["x"] + (pos + len(part) / 2.0) * unit
            pos += len(part)
            new_labels.append({"x": cx, "y": lb["y"], "xe": cx, "t": part})
    labels = new_labels

    pairs = []
    for px, py, pv in pcts:
        for lb in labels:
            dx = abs(px - lb["x"])
            dy = py - lb["y"]
            if 9 <= dy <= 24 and dx <= 30:
                pairs.append((abs(dx) + abs(dy - 17.5), lb["t"], lb, px, py, pv))
    pairs.sort()
    used_l, used_p, out = set(), set(), {}
    for _, lt, lb, px, py, pv in pairs:
        if lt in used_l or (round(px), round(py)) in used_p:
            continue
        used_l.add(lt)
        used_p.add((round(px), round(py)))
        out[lt] = pv
    if not out:
        return []

    # 补配：跨两行的长标签（如「亞洲(日本，中國內地及中國香港除外)」换行）主窗口够不到
    # 自己的数值（Q3 實測 dy=40、dx=32）。对未配对标签，若窗口 9–45pt、|dx|<=36 内
    # 只剩唯一未用数值，则认领（唯一性保证不会抢别人的数值）。
    for lb in labels:
        if lb["t"] in out:
            continue
        cand = [(abs(px - lb["x"]), px, py, pv) for px, py, pv in pcts
                if (round(px), round(py)) not in used_p
                and 9 <= py - lb["y"] <= 45 and abs(px - lb["x"]) <= 36]
        if len(cand) == 1:
            _, px, py, pv = cand[0]
            used_p.add((round(px), round(py)))
            out[lb["t"]] = pv
    if not out:
        return []

    # 吸收同行未配对的相邻 CJK token（把「現金及」补全为「現金及其他」）
    for y, toks in rows:
        for tk in toks2 if False else []:
            pass
    for y, toks in rows:
        row_toks = []
        for tk in toks:
            has_cjk = bool(re.search(r"[一-鿿]", tk["t"]))
            has_lat = bool(re.search(r"[A-Za-z]", tk["t"]))
            needs = ("%" in tk["t"]) or (has_cjk and has_lat)
            row_toks.extend(sub_split(tk) if needs else [tk])
        for tk in row_toks:
            tk_t = tk["t"].strip()          # sub_split 产出的 token 带尾随空格（'芬蘭 '），
            if not re.search(r"[一-鿿]", tk_t) or tk_t in out:
                continue                    # 不 strip 会误判为「无主」而被吸收进邻居
            if any(b in tk_t for b in ("此成分基金", "計劃詳情", "行業分類")):
                continue
            best, bgap = None, 42
            for lt, lb in [(lb["t"], lb) for lb in labels if lb["t"] in out]:
                if abs(lb["y"] - y) <= 2.5:
                    gap = tk["x"] - lb["xe"] if tk["x"] >= lb["xe"] else lb["x"] - tk["xe"]
                    if 0 <= gap < bgap:
                        best, bgap = lt, gap
            if best:
                lb = [b for b in labels if b["t"] == best][0]
                newt = (best + tk_t) if tk["x"] >= lb["x"] else (tk_t + best)
                val = out.pop(best)
                out[newt] = val
                lb["t"] = newt

    total = sum(out.values())
    if not (70 <= total <= 106):
        return []
    return [(re.sub(r"\d+$", "", k.strip()), v) for k, v in out.items()]


def parse_top10(pg, words):
    """十大持仓（内容流切片）：区域内字符按**内容流顺序**拼接（实测流序即正确阅读序，
    跨行/跨基线的票息与权重都能原样还原）；以右缘 x∈[283,297] 的行号数字为切片锚点；
    每片末位的百分比串即权重（前端的票息%属名称），末位无空格匹配时用「点号收尾」回退。"""
    head = [w for w in words if w["text"] in ("十大資產項目", "Ten") or w["text"].startswith("十大")]
    if not head:
        return []
    hy = min(w["top"] for w in head)
    # 2026-12-01：y 上界收紧到「基金資產分佈 / Asset Allocation」标题之上。
    # 原 hy+195 会覆盖下方资产分布区，使第 10 行未切分时把「債券」等类别名吞进持仓名（229 实测）。
    y_end = hy + 195
    for w in words:
        if ("基金資產分佈" in w["text"] or "Asset Allocation" in w["text"]) and w["top"] > hy and w["x0"] >= 250:
            y_end = min(y_end, w["top"] - 2)
    cs = [c for c in pg.chars if hy - 2 <= c["top"] <= y_end and c["x0"] >= 280]
    chunks = []
    cur = None
    i = 0
    while i < len(cs):
        c = cs[i]
        # 2026-12-01：行号放宽到 280–306 并允许两位数（'10' 的 '0' 原落在 <300 之外，
        # 导致第 10 行不切分、名称被下一行污染）；拼接上限同步放宽到 <315。
        if c["text"].isdigit() and 280 <= c["x0"] <= 306:
            j, num = i, ""
            while j < len(cs) and cs[j]["text"].isdigit() and cs[j]["x0"] < 315:
                num += cs[j]["text"]
                j += 1
            if num and 1 <= int(num) <= 10 and j < len(cs) and not cs[j]["text"].isdigit():
                if cur:
                    chunks.append(cur)
                cur = {"s": "", "rc": ""}
                i = j
                continue
        if cur is not None:
            cur["s"] += c["text"]
            if c["x0"] >= 545:
                cur["rc"] += c["text"]
        i += 1
    if cur:
        chunks.append(cur)
    out = []
    for ch in chunks:
        s = ch["s"].strip()
        rc = ch["rc"].replace(" ", "")
        if not s:
            continue
        # 权重：只从右列（x>=545）字符取 —— 名称内的票息%在左栏，不会混入。
        # rc 可能混入下方图表的右缘文字（如 Information Technology），先清洗再按
        # 「点号收尾（19.% → 1.9，权重字形跨行）→ 直读（2.8%）→ 整数」取首个匹配。
        rc = re.sub(r"[^0-9.%]", "", rc)
        w = None
        m = re.search(r"(\d+)\.(%)", rc)
        if m:
            d = m.group(1)
            w = float(d[:-1] + "." + d[-1])
        else:
            m = re.search(r"(\d+\.\d)%", rc)
            if m:
                w = float(m.group(1))
            else:
                m = re.search(r"(\d+)%", rc)
                if m:
                    w = float(m.group(1))
        if w is None:
            continue
        # 名称 = 权重串之前的部分（chunk 以「…权重%」结尾；末位百分比属于权重列）
        m2 = (re.search(r"(\d+(?:\.\d+)?)\s*%\s*$", s)
              or re.search(r"(\d+)\.\s*%\s*$", s))
        nm = s[:m2.start()] if m2 else s
        nm = re.sub(r"^\d{1,2}", "", nm).strip()
        cjk = re.findall(r"[一-鿿][一-鿿A-Za-z0-9（）()\-\.]*", nm)
        nm2 = cjk[-1] if cjk else nm
        if len(nm2) >= 2:
            out.append({"name": nm2, "weight": w})
        if len(out) >= 10:
            break
    return out


VOCAB = [set()]


def parse_page(pg, mine=None, hld=None):
    t = pg.extract_text() or ""
    words = pg.extract_words(x_tolerance=3)
    name = None
    for l in t.split("\n")[:8]:
        m = re.match(r"^(中銀保誠[\u4e00-\u9fffA-Za-z0-9（）()]+?基金)", l.strip())
        if m:
            name = m.group(1)
            break
    top10 = parse_top10(pg, words)
    alloc = []
    if name:
        x = (mine or {}).get(name)
        old_f = ((hld or {}).get("funds") or {}).get(str(x["id"])) if x else None
        VOCAB[0] = {a["label"] for a in ((old_f or {}).get("alloc") or [])}
        alloc = parse_alloc(pg, words, VOCAB[0])
    return name, top10, alloc


def cover_asof(pdf):
    for pg in pdf.pages[:3]:
        t = pg.extract_text() or ""
        m = (re.search(r"截至\s*(?:As at\s*)?(\d{1,2})/(\d{1,2})/(\d{4})", t)
             or re.search(r"(?:Reporting Date|匯報日|報告日)\s*[:：]?\s*(\d{1,2})/(\d{1,2})/(\d{4})", t))
        if m:
            return "%s-%02d-%02d" % (m.group(3), int(m.group(2)), int(m.group(1)))
    return None


def main():
    fname = sys.argv[1] if len(sys.argv) > 1 else "boc-factsheet-d.pdf"
    path = os.path.join(BASE, "tmp", fname)
    calibrate = "--calibrate" in sys.argv
    do_write = "--write" in sys.argv
    hld = json.load(open(HOLD, encoding="utf-8"))
    FN = json.load(open(os.path.join(DATA, "funds.json"), encoding="utf-8"))["funds"]
    mine = {}
    for x in FN:
        if x.get("scheme") == "中銀保誠簡易強積金計劃":
            mine[x.get("fundBase")] = x
    pdf = pdfplumber.open(path)
    asof = cover_asof(pdf)
    if not asof:
        print("X 封面无报告期，退出")
        return
    print("报告期:", asof, "| 文件:", fname)
    results = {}
    unmatched = []
    for pi, pg in enumerate(pdf.pages):
        name, top10, alloc = parse_page(pg, mine, hld)
        if not name or len(top10) < 5:
            continue
        x = mine.get(name)
        if not x:
            unmatched.append((pi + 1, name))
            continue
        results[str(x["id"])] = {"id": str(x["id"]), "name": name, "top10": top10,
                                 "alloc": [{"label": a, "weight": v} for a, v in alloc],
                                 "asOf": asof}
    print("解析出 %d 只；未匹配 %d %s" % (len(results), len(unmatched), unmatched[:4]))

    if calibrate:
        bad_alloc = bad_top = 0
        for fid, r in results.items():
            old = hld["funds"].get(fid) or {}
            if (old.get("asOf") or "") > asof:
                continue
            oa = {a["label"]: a["weight"] for a in (old.get("alloc") or [])}
            na = {a["label"]: a["weight"] for a in r["alloc"]}
            diff = {}
            for k in sorted(set(oa) | set(na)):
                if abs(oa.get(k, -1) - na.get(k, -1)) > 0.05:
                    diff[k] = (oa.get(k), na.get(k))
            # top10 以「权重多重集合」比对（名称措辞允许跨官方文件差异）
            ow = sorted(a["weight"] for a in (old.get("top10") or []))
            nw = sorted(a["weight"] for a in r["top10"])
            tbad = len(ow) != len(nw) or any(abs(a - b) > 0.05 for a, b in zip(ow, nw))
            if diff:
                bad_alloc += 1
                print("≠A #%s %s alloc差=%s" % (fid, r["name"][:16], diff))
            if tbad:
                bad_top += 1
                print("≠T #%s %s top10权重 old=%s new=%s" % (fid, r["name"][:16], ow, nw))
        print("校准结果：%d 只 | alloc 不一致 %d | top10 权重不一致 %d" % (len(results), bad_alloc, bad_top))
        return

    if do_write:
        n_ok = 0
        for fid, r in results.items():
            old = hld["funds"].get(fid) or {}
            if (old.get("asOf") or "") > asof:
                print("跳过 #%s（已入库 asOf %s 较新）" % (fid, old.get("asOf")))
                continue
            q = (int(asof[5:7]) - 1) // 3 + 1
            hld["funds"][fid] = {
                "asOf": asof,
                "src": "中銀保誠「%s」季度基金便覽 PDF（BOCI 官网 %sQ%d）" % (SRC_NAME.get(fname, "簡易強積金計劃"), asof[:4], q),
                "top10": r["top10"],
                "alloc": r["alloc"],
                "allocTitle": "資產分佈（行業）",
                "allocSum": round(sum(a["weight"] for a in r["alloc"]), 2),
            }
            n_ok += 1
        hld["count"] = len(hld["funds"])
        hld["updatedAt"] = int(time.time() * 1000)
        json.dump(hld, open(HOLD, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
        print("写入 %d 只；holdings 共 %d" % (n_ok, hld["count"]))
    else:
        for fid, r in list(results.items())[:3]:
            print("#%s %s top10=%d alloc=%s" % (fid, r["name"], len(r["top10"]),
                  [(a["label"], a["weight"]) for a in r["alloc"]][:4]))


if __name__ == "__main__":
    main()
