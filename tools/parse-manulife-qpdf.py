#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""解析宏利「季度基金概覽」PDF，写入 data/holdings.json（2026-12-09）

用法：
  python tools/parse-manulife-qpdf.py <pdf路径> [--write]
  不带 --write 只做匹配预览（dry run）。

PDF 每页一只基金：编号 SHKxxx、中英文名、「十大資產」表（序号 / 名称 / 百分比）。
匹配：先把基金名去空格归一，再与 funds.json 的 fund 名比对；失败则用编号比对（若 funds 有 code 字段）。
"""
import io
import json
import os
import re
import sys

import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FUNDS = os.path.join(ROOT, 'data', 'funds.json')
HOLD = os.path.join(ROOT, 'data', 'holdings.json')

CODE_RE = re.compile(r'\bSHK(\d{3})\b')
PCT_RE = re.compile(r'^(\d{1,2}(?:\.\d+)?)\s*%$')


def norm_name(s):
    s = re.sub(r'\s+', '', s or '')
    s = s.replace('（', '(').replace('）', ')')
    s = re.sub(r'[\^\*#]+$', '', s)      # 去掉脚注符号 ^ * #
    return s.lower()


def page_fund_name(text):
    """取页内第一处「宏利MPF …基金」或英文 Manulife MPF … Fund 作为基金名。"""
    for line in text.split('\n'):
        t = line.strip()
        if re.match(r'^宏利\s*MPF', t) and len(t) < 40:
            return t
    for line in text.split('\n'):
        t = line.strip()
        if re.match(r'^Manulife MPF', t) and len(t) < 60:
            return t
    return ''


def parse_page(text):
    code = CODE_RE.search(text)
    name = page_fund_name(text)
    holdings = []
    lines = [l.strip() for l in text.split('\n')]
    i = 0
    while i < len(lines) - 2:
        if re.match(r'^\d{1,2}\.$', lines[i]):
            nm = lines[i + 1]
            pv = lines[i + 2]
            m = PCT_RE.match(pv)
            if m and nm and not re.match(r'^\d', nm):
                holdings.append({'name': nm, 'weight': float(m.group(1))})
                i += 3
                continue
        i += 1
    # 去掉可能抓到「投资目标」里的序号噪声：只保留前 10 条且权重合计合理
    holdings = [h for h in holdings if 0 < h['weight'] <= 40][:10]
    return {
        'code': ('SHK' + code.group(1)) if code else '',
        'name': name,
        'top10': holdings,
    }


def main():
    if len(sys.argv) < 2:
        print('用法: parse-manulife-qpdf.py <pdf路径或URL> [--write]')
        return 1
    pdf = sys.argv[1]
    write = '--write' in sys.argv
    if pdf.startswith('http'):
        from curl_cffi import requests
        tmp = os.path.join(ROOT, 'tmp', 'manulife-q.pdf')
        os.makedirs(os.path.dirname(tmp), exist_ok=True)
        r = requests.get(pdf, impersonate='chrome', timeout=90)
        if r.status_code != 200:
            print('下载失败 HTTP %s' % r.status_code)
            return 0
        io.open(tmp, 'wb').write(r.content)
        print('已下载 %.1f MB' % (len(r.content) / 1048576.0))
        pdf = tmp

    doc = pymupdf.open(pdf)
    funds = json.load(io.open(FUNDS, encoding='utf-8'))['funds']
    by_name = {}
    by_code = {}
    for f in funds:
        by_name.setdefault(norm_name(f.get('fundBase') or f.get('fund')), f)
        for k in ('code', 'scmpfCode', 'mpfCode'):
            if f.get(k):
                by_code[str(f[k]).strip().upper()] = f

    parsed, matched, unmatched = 0, 0, []
    results = []
    for pno in range(doc.page_count):
        info = parse_page(doc[pno].get_text())
        if not info['top10']:
            continue
        parsed += 1
        target = by_code.get(info['code']) or by_name.get(norm_name(info['name']))
        if target:
            matched += 1
            results.append((target['id'], target['fund'], info))
        else:
            unmatched.append((info['code'], info['name'], len(info['top10'])))

    print('含持仓页 %d | 匹配成功 %d | 未匹配 %d' % (parsed, matched, len(unmatched)))
    for u in unmatched[:6]:
        print('  未匹配:', u)

    if not write:
        for r in results[:3]:
            print('  样例:', r[1], r[2]['code'], r[2]['top10'][:2])
        print('（dry run，未写入；加 --write 生效）')
        return 0

    h = json.load(io.open(HOLD, encoding='utf-8'))
    hl = h.get('funds', {})
    changed = 0
    for fid, fname, info in results:
        cur = hl.get(str(fid)) or {}
        if (cur.get('asOf') or '') > '2026-09-30':
            continue
        entry = dict(cur)                     # 保留 alloc / allocSum / allocTitle 等既有字段
        entry['asOf'] = '2026-09-30'
        entry['top10'] = info['top10']
        entry['src'] = '宏利季度基金概覽 PDF（2026-09-30）'
        entry['srcStatus'] = 'live'
        entry['srcNote'] = info['code']
        hl[str(fid)] = entry
        changed += 1
    h['funds'] = hl
    h['updatedAt'] = h.get('updatedAt')
    with io.open(HOLD, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(h, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print('已写入 holdings.json，更新 %d 只' % changed)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
