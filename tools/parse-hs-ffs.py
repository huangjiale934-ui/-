#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""恒生 / 滙豐 基金便覽解析 → 合并 data/holdings.json
   用途：按 PDF 每页一只基金逐页抽取十大持股与投资组合分布。
   用法：python tools/parse-hs-ffs.py [--dry] [--pdf 路径] [--scheme 计划名]

   2026-12-10（接手）：原版把 PDF 路径写成 tmp/ffs_hs.pdf / tmp/invrpt.pdf，
   并把 asOf 写死 2026-06-30。Q3 便覽（30/09/2026）已下载到 tmp/quarterly/，
   若沿用原版会把 40 只的 asOf 拽回 Q2（holdings-txn 会判「asOf 倒退」整批回滚）。
   现在：① 路径可传参并有默认新路径；② asOf 从 PDF 内页日期读取（dd/mm/yyyy）；
   ③ 只在 asOf 前进时写入；④ 写盘用 LF，避免 CRLF 破坏回归断言。
"""
import json, re, sys, os, io
import pymupdf

DRY = '--dry' in sys.argv
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HLD = os.path.join(ROOT, 'data', 'holdings.json')
FUNDS = os.path.join(ROOT, 'data', 'funds.json')

DEFAULT_PDFS = [
    ('tmp/quarterly/恒生.pdf', '恒生強積金智選計劃'),
    ('tmp/quarterly/滙豐.pdf', '滙豐強積金智選計劃'),
]
# 旧路径兜底（脚本历史位置）
LEGACY_PDFS = [
    ('tmp/ffs_hs.pdf', '恒生強積金智選計劃'),
    ('tmp/invrpt.pdf', '滙豐強積金智選計劃'),
]


def pick_pdfs():
    """--pdf 指定时只用该文件；否则优先新路径，缺失才回退旧路径。"""
    if '--pdf' in sys.argv:
        i = sys.argv.index('--pdf')
        path = sys.argv[i + 1]
        scheme = sys.argv[sys.argv.index('--scheme') + 1] if '--scheme' in sys.argv else ''
        if not scheme:
            scheme = '滙豐強積金智選計劃' if '滙豐' in path or 'invrpt' in path else '恒生強積金智選計劃'
        return [(path, scheme)]
    out = [p for p in DEFAULT_PDFS if os.path.exists(os.path.join(ROOT, p[0]))]
    if out:
        return out
    return LEGACY_PDFS


def detect_asof(t):
    """从内页读出报告日期，转 ISO。读不到返回 None。
    2026-12-10：不能用「页面第一个 dd/mm/yyyy」——那是成立日/基准日（实测有 2000-12-01、
    2019-07-01 这类），会把 asOf 拽回二十年前。便覽固定写「所載資料截至 All information as at
    dd/mm/yyyy」，以它为锚；兜底取页面里最大的日期。"""
    iso = []
    for d, mo, y in re.findall(r'(\d{1,2})/(\d{1,2})/(20\d{2})', t):
        iso.append('%s-%02d-%02d' % (y, int(mo), int(d)))
    m = re.search(r'(?:所載資料截至|所载资料截至|as at)[^0-9]{0,12}(\d{1,2})/(\d{1,2})/(20\d{2})', t, re.I)
    if m:
        return '%s-%02d-%02d' % (m.group(3), int(m.group(2)), int(m.group(1)))
    return max(iso) if iso else None


def src_label(asof):
    if not asof:
        return '滙豐／恒生強積金智選計劃基金概覽 PDF（FFS）'
    y, mo = asof[:4], int(asof[5:7])
    q = (mo - 1) // 3 + 1
    return '滙豐／恒生強積金智選計劃基金概覽 PDF（FFS %sQ%d）' % (y, q)

def norm(s):
    s = str(s or '')
    s = s.replace('•', ' ').replace('&', ' ').replace('Φ^', ' ')
    s = re.sub(r'\s+', '', s)
    return s

def parse_page(t):
    """返回 (基金名, top10[(name,weight)], alloc[(label,weight)])"""
    # 基金名：第一行，去掉英文部分与符号
    first = t.split('\n')[0].strip()
    name = re.split(r'[•&]', first)[0].strip()
    # 十大持股
    top = []
    m = re.search(r'持有量\s*Holdings\s*\(%\)', t)
    if m:
        seg = t[m.end():]
        seg = seg.split('基金表現資料')[0]
        lines = [x.strip() for x in seg.split('\n') if x.strip()]
        i = 0
        while i + 1 < len(lines) and len(top) < 12:
            a = lines[i]
            # 2026-10-23：首行常把「名称 + 权重」写在同一行（如「台灣積體電路 … 1.5」）
            inline = re.match(r'^(.*?[^\d\s])\s+(\d{1,2}\.\d)$', a)
            if inline and len(top) < 10:
                top.append((inline.group(1).strip(), float(inline.group(2))))
                i += 1
                continue
            b = lines[i + 1]
            if re.fullmatch(r'\d+(\.\d+)?', b):
                nm = re.sub(r'\s{2,}.*$', '', a)
                top.append((nm, float(b)))
                i += 2
            elif i + 2 < len(lines) and re.fullmatch(r'\d+(\.\d+)?', lines[i + 2]):
                # 2026-10-23 修（核验报告 #2）：基金名折成两行时，原实现会漏掉这一条
                nm = re.sub(r'\s{2,}.*$', '', a + ' ' + b)
                top.append((nm, float(lines[i + 2])))
                i += 3
            else:
                i += 1
    # 资产分布：pct 连续块 + 标签块
    alloc = []
    m2 = re.search(r'投資組合分布[^\n]*', t)
    if m2:
        seg = t[m2.end():]
        seg = seg.split('評論')[0]
        lines = [x.strip() for x in seg.split('\n') if x.strip()]
        pcts, labels, cur = [], [], []
        for ln in lines:
            if re.fullmatch(r'\d+(\.\d+)?%', ln):
                if labels: break
                pcts.append(float(ln.rstrip('%')))
            else:
                labels.append(ln)
        # 2026-10-23 修（核验报告 #3）：标签会被 PDF 折行拆开（如「亞太股票（中國內地╱香港╱」+「日本除外）」），
        # 原实现按下标硬配，导致括号断裂且其后标签整体错位一位。改为「先把折行拼成完整标签」。
        cand = []
        buf = ''
        for x in labels:
            if not re.match(r'[\u4e00-\u9fa5]', x):
                continue
            piece = re.sub(r'\s*[A-Za-z][A-Za-z /()\-–&]*$', '', x).strip()
            piece = re.sub(r'\s*[A-Za-z]\s*&\s*$', '', piece).strip()
            if not piece:
                continue
            buf = (buf + piece) if buf else piece
            # 括号平衡才算一个完整标签
            if buf.count('（') + buf.count('(') <= buf.count('）') + buf.count(')'):
                cand.append(buf)
                buf = ''
        if buf:
            cand.append(buf)
        for k, p in enumerate(pcts):
            lab = cand[k] if k < len(cand) else ''
            if lab:
                alloc.append((lab, p))
    return name, top, alloc


def split_funds(txt):
    """2026-12-10（用户指正）：便覽第 5–10 页上下各一只基金（共 20 只），
    原实现每页只取第一行的基金名，第二只（亞太/歐洲/增長/保證/恒指/平穩）整只丢失。
    这里按「XX基金 • English Fund」标题行切片，一片一个基金。"""
    lines = txt.split('\n')
    idxs = []
    for i, ln in enumerate(lines):
        s = ln.strip()
        if '•' not in s:
            continue
        left = s.split('•')[0].strip()
        if left.endswith('基金') and 2 <= len(left) <= 30 and re.search(r'[A-Za-z]{3,}', s):
            idxs.append(i)
    if len(idxs) <= 1:
        return [txt]
    segs = []
    for j, i in enumerate(idxs):
        end = idxs[j + 1] if j + 1 < len(idxs) else len(lines)
        segs.append('\n'.join(lines[i:end]))
    return segs

def main():
    funds = json.load(open(FUNDS, encoding='utf-8'))['funds']
    hld = json.load(open(HLD, encoding='utf-8'))
    touched = 0
    skipped_old = 0
    pdfs = pick_pdfs()
    print('PDF 清单：' + '｜'.join('%s→%s' % p for p in pdfs))
    for path, scheme in pdfs:
        full = os.path.join(ROOT, path)
        if not os.path.exists(full):
            print('  [!] 文件不存在：' + path)
            continue
        d = pymupdf.open(full)
        # 报告日期只写在封面（「所載資料截至 All information as at」），各基金页没有 →
        # 整份 PDF 只解析一次，不能逐页取（逐页会把成立日 2000-12-01 / 2019-07-01 当 asOf）。
        asof = detect_asof(d[0].get_text())
        if not asof:
            for pno in range(min(3, len(d))):
                asof = detect_asof(d[pno].get_text())
                if asof:
                    break
        print('  · %s → asOf=%s' % (path, asof or '未识别'))
        ours = [f for f in funds if f.get('scheme') == scheme]
        byn = {}
        for f in ours:
            byn.setdefault(norm(f['fund']), []).append(f)
        for pno in range(len(d)):
            txt = d[pno].get_text()
            segs = split_funds(txt)
            for seg in segs:
              name, top, alloc = parse_page(seg)
              if not top and not alloc:
                continue
              key = norm(name)
              matches = byn.get(key)
              if not matches:
                # 容错：去掉「基金」后缀再匹配
                key2 = norm(name.replace('基金', ''))
                matches = [f for f in ours if norm(f['fund']).startswith(key2) and key2]
                matches = matches[:2]
              if not matches:
                print('  [?] 未匹配页面', pno, name)
                continue
              for f in matches:
                fid = str(f['id'])
                cur = hld['funds'].setdefault(fid, {})
                old_asof = str(cur.get('asOf') or '')
                if asof and old_asof and asof < old_asof:
                    skipped_old += 1
                    print('  [skip] asOf 倒退 %s %s → %s' % (fid, old_asof, asof))
                    continue
                old_top = [x['name'] for x in (cur.get('top10') or [])][:3]
                new_top = [x[0] for x in top][:3]
                changed = old_top != new_top
                if not DRY:
                    if top:
                        cur['top10'] = [{'name': n, 'weight': w} for n, w in top]
                    if alloc:
                        cur['alloc'] = [{'label': l, 'weight': w} for l, w in alloc]
                        cur['allocSum'] = round(sum(w for _, w in alloc), 2)
                    if asof:
                        cur['asOf'] = asof
                    cur['src'] = src_label(asof)
                touched += 1
                if changed:
                    print('  修正', fid, f['fund'][:20], old_top, '→', new_top)
    if not DRY:
        with io.open(HLD, 'w', encoding='utf-8', newline='\n') as fh:
            fh.write(json.dumps(hld, ensure_ascii=False))
    print('处理基金', touched, '只', '（dry-run）' if DRY else '已写盘', '｜跳过倒退', skipped_old, '处')

if __name__ == '__main__':
    main()
