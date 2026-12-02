#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""合并 28 季 + 方法 B（同比增速分位）对比（2026-12-02）

输入：tmp/mpfa-digest/parsed2.json（金额已通过 2022/2023/2024 年度校验）
输出：data/immigration/mpfa-quarterly.json（含 2019 起全部季度）
      并在终端打印「方法 A（金额分位）vs 方法 B（同比增速分位）」的对比
"""
import io
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARSED = os.path.join(ROOT, 'tmp', 'mpfa-digest', 'parsed2.json')
TARGET = os.path.join(ROOT, 'data', 'immigration', 'mpfa-quarterly.json')

KNOWN_ANNUAL = {'2022': 8021, '2023': 7261, '2024': 6596}


def pct_rank(v, arr):
    """v 在 arr 中的百分位（线性插值，0-100）"""
    if not arr:
        return None
    s = sorted(arr)
    n = len(s)
    if n < 2:
        return 50.0
    if v <= s[0]:
        return 0.0
    if v >= s[-1]:
        return 100.0
    for i in range(n - 1):
        if s[i + 1] >= v:
            a, b = s[i], s[i + 1]
            frac = 0 if b == a else (v - a) / (b - a)
            return round((i + frac) / (n - 1) * 100, 1)
    return 100.0


def main():
    parsed = json.load(io.open(PARSED, encoding='utf-8'))
    cur = json.load(io.open(TARGET, encoding='utf-8'))
    old = {r['quarter']: r for r in cur.get('quarters', [])}
    amt = parsed['amounts']            # 百万

    # 年度校验闸门
    yrs = {}
    for q, v in amt.items():
        yrs[q[:4]] = yrs.get(q[:4], 0) + v
    for y, base in KNOWN_ANNUAL.items():
        if y in yrs and abs(yrs[y] - base) > 3:
            print('年度校验失败：%s 应 %d，实得 %d，拒绝写入' % (y, base, yrs[y]))
            return 1

    # 组装季度（2019Q1 起用官方 PDF；2026 用原库）
    quarters = []
    for q in sorted(set(list(amt.keys()) + list(old.keys()))):
        if q in amt:
            amount = round(amt[q] / 100.0, 2)
            src = 'MPFA 季刊 Table II.2.3（官方 PDF，tools/mpfa_parse_v2.py）'
        else:
            amount = old[q]['amount']
            src = old[q].get('src', '')
        row = {'quarter': q, 'amount': amount}
        claims = old.get(q, {}).get('claims')
        if claims is None:
            cl = parsed['claims'].get(q)
            # 仅当数量级合理（>3000）才采信，否则留空（PDF 易被「供款表」干扰）
            if cl and cl > 3000:
                claims = cl
        if claims:
            row['claims'] = claims
        row['src'] = src
        quarters.append(row)

    annual = {}
    for r in quarters:
        y = r['quarter'][:4]
        annual.setdefault(y, {'amount': 0.0, 'claims': 0})
        annual[y]['amount'] += r['amount']
        if r.get('claims'):
            annual[y]['claims'] += r['claims']
    for y in annual:
        annual[y]['amount'] = round(annual[y]['amount'], 2)
        if not annual[y]['claims']:
            del annual[y]['claims']

    cur['quarters'] = quarters
    cur['annualCheck'] = annual
    cur['desc'] = ('积金局《強積金計劃統計摘要》季刊「以永久離開香港為由提早提取強積金」季度金额。'
                   '2026-12-02 起由官方 PDF 批量提取（tools/mpfa_parse_v2.py），覆盖 2019Q1–2026Q3；'
                   '2022–2024 年度合计与官方基准逐项校验一致。')
    cur.setdefault('sources', [])
    for note in ['MPFA 季刊 PDF 批量提取（2019Q1–2025Q4）',
                 '2026 各季沿用 HKET 统计表']:
        if note not in cur['sources']:
            cur['sources'].append(note)

    io.open(TARGET, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(cur, ensure_ascii=False, indent=1))

    print('已写入：%d 季（%s → %s）' % (len(quarters), quarters[0]['quarter'], quarters[-1]['quarter']))
    for y in sorted(annual):
        print('  %s %8.2f 亿 %s' % (y, annual[y]['amount'], annual[y].get('claims', '')))

    # ---------------- 方法对比 ----------------
    qs = [r['quarter'] for r in quarters]
    amt_yi = [r['amount'] for r in quarters]

    # 方法 A：金额的历史百分位
    a_rank = [pct_rank(v, amt_yi) for v in amt_yi]

    # 方法 B：同比增速（vs 去年同季）的百分位
    idx = {q: i for i, q in enumerate(qs)}
    yoy = []
    for i, q in enumerate(qs):
        y = int(q[:4]); n = int(q[-1])
        prev = '%dQ%d' % (y - 1, n)
        if prev in idx:
            base = amt_yi[idx[prev]]
            yoy.append(round((amt_yi[i] / base - 1) * 100, 1) if base else None)
        else:
            yoy.append(None)
    yoy_valid = [v for v in yoy if v is not None]
    b_rank = [None if v is None else pct_rank(v, yoy_valid) for v in yoy]

    print('')
    print('方法对比（最近 10 季）:')
    print('  季度      金额(亿)  同比%    A:金额分位   B:同比分位')
    for i in range(max(0, len(qs) - 10), len(qs)):
        print('  %s  %8.2f  %7s  %10s  %10s' % (
            qs[i], amt_yi[i],
            ('—' if yoy[i] is None else '%+.1f' % yoy[i]),
            ('—' if a_rank[i] is None else '%.1f' % a_rank[i]),
            ('—' if b_rank[i] is None else '%.1f' % b_rank[i])))

    print('')
    print('最新一季 %s：金额 %.2f 亿，同比 %+.1f%%，A=%.1f  B=%.1f' % (
        qs[-1], amt_yi[-1], yoy[-1] if yoy[-1] is not None else 0,
        a_rank[-1] or 0, b_rank[-1] or 0))
    return 0


if __name__ == '__main__':
    sys.exit(main())
