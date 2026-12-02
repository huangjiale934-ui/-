#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""积金局季刊 PDF · 全期稳定解析器（2026-12-02 v7）

为什么重写：extract_tables 依赖表头，但各期 PDF 结构不同（2025 有 'departure' 英文表头，
2024-03 那期没有；且有「已收供款」表干扰）。文本正则又会被空格千分位（"35 600"）骗。

本方案：**完全不用表头**。
  1. extract_words 拿所有 word（含坐标）
  2. 按 top 聚类成「行」
  3. 行首必须是 Q1..Q4 + 四位年份
  4. 其后所有数字类 word 按 x 间距合并（间距 < 6pt 视为同一数字，"35 600" 会合成 35600）
  5. 用「行内数值总和」区分两张表：
       宗数行总和 ≈ 5 万–9 万；金额行总和 ≈ 3 千–8 千万
  6. 取列：宗数 = 第 2 个值(vals[1])，金额 = 第 3 个值(vals[2])
     该索引由 2024Q1 已知值反推校准：宗数 5 700、金额 1 507（百万）

用法：
  python mpfa_parse_v2.py --test 2025-03      单期验证
  python mpfa_parse_v2.py --all               全量（扫描 tmp/mpfa-digest/*.pdf）
"""
import glob
import io
import json
import os
import re
import sys

import pdfplumber

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'tmp', 'mpfa-digest')
OUT = os.path.join(CACHE, 'parsed2.json')

ROW_HEAD = re.compile(r'^Q([1-4])$')
YEAR = re.compile(r'^(19|20)\d{2}$')
NUMCH = re.compile(r'^[\d,.§$]+$')


def merge_tokens(words):
    """把一行里相邻的数字 word 合并成一个数值（处理空格千分位）"""
    toks = []
    for w in words:
        t = w['text']
        if not NUMCH.match(t):
            continue
        if toks and (w['x0'] - toks[-1]['x1']) < 6.0:
            toks[-1]['t'] += t
            toks[-1]['x1'] = w['x1']
        else:
            toks.append({'t': t, 'x0': w['x0'], 'x1': w['x1']})
    out = []
    for tk in toks:
        s = tk['t'].replace('§', '0').replace(',', '').replace('.', '')
        d = re.sub(r'[^\d]', '', s)
        if d:
            out.append(int(d))
    return out


def parse_pdf(path):
    claims, amounts = {}, {}
    try:
        pdf = pdfplumber.open(path)
    except Exception:
        return claims, amounts

    for pg in pdf.pages:
        try:
            ws = pg.extract_words(x_tolerance=1.5, y_tolerance=2.5)
        except Exception:
            continue
        if not ws:
            continue
        ws.sort(key=lambda w: (round(w['top'], 1), w['x0']))
        rows = []
        for w in ws:
            if rows and abs(w['top'] - rows[-1]['top']) <= 3.0:
                rows[-1]['words'].append(w)
            else:
                rows.append({'top': w['top'], 'words': [w]})

        for r in rows:
            words = sorted(r['words'], key=lambda z: z['x0'])
            texts = [w['text'] for w in words]
            if len(texts) < 4:
                continue
            if not ROW_HEAD.match(texts[0]):
                continue
            if not YEAR.match(texts[1]):
                continue
            quarter = '%sQ%s' % (texts[1], texts[0][1])
            vals = merge_tokens(words[2:])
            if len(vals) < 8:
                continue
            total = sum(vals)
            if total > 20000:            # 宗数行（5 万–9 万）
                if quarter not in claims and len(vals) > 1:
                    claims[quarter] = vals[1]
            elif total > 1000:           # 金额行（3 千–8 千，单位百万）
                if quarter not in amounts and len(vals) > 2:
                    amounts[quarter] = vals[2]
    return claims, amounts


def period_of(fn):
    m = re.match(r'(march|june|september|december)_(\d{4})_issue\.pdf', os.path.basename(fn))
    return (m.group(2) + '-' + m.group(1)) if m else None


def main():
    args = sys.argv[1:]
    files = sorted(glob.glob(os.path.join(CACHE, '*_issue.pdf')))
    if '--test' in args:
        want = args[args.index('--test') + 1]
        mon = {3: 'march', 6: 'june', 9: 'september', 12: 'december'}[int(want.split('-')[1])]
        files = [f for f in files if os.path.basename(f).startswith(mon + '_' + want[:4])]

    all_c, all_a = {}, {}
    ok = 0
    for f in files:
        c, a = parse_pdf(f)
        if c or a:
            ok += 1
        for k, v in c.items():
            all_c.setdefault(k, v)
        for k, v in a.items():
            all_a.setdefault(k, v)
        print('  %-28s 宗数%2d 金额%2d' % (os.path.basename(f), len(c), len(a)))

    io.open(OUT, 'w', encoding='utf-8', newline='\n').write(
        json.dumps({'claims': all_c, 'amounts': all_a}, ensure_ascii=False, indent=1))
    print('')
    print('解析成功 %d/%d 份 | 季度并集 %d | 范围 %s ~ %s' % (
        ok, len(files), len(all_a),
        min(all_a) if all_a else '-', max(all_a) if all_a else '-'))

    yrs = {}
    for q, v in all_a.items():
        yrs[q[:4]] = yrs.get(q[:4], 0) + v
    known = {'2022': 8021, '2023': 7261, '2024': 6596}
    print('年度合计校验:')
    for y in sorted(yrs):
        flag = ''
        if y in known:
            flag = ' ✓' if abs(yrs[y] - known[y]) <= 3 else ' ✗ 基准%d' % known[y]
        print('  %s  %8.2f 亿%s' % (y, yrs[y] / 100.0, flag))
    return 0


if __name__ == '__main__':
    sys.exit(main())
