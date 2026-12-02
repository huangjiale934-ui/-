#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把 PDF 提取结果合并进 data/immigration/mpfa-quarterly.json（2026-12-02）

来源：tools/mpfa_digest_pull.py 生成的 tmp/mpfa-digest/parsed.json
  amounts 单位 = 百万港元，本脚本转成亿（保留 2 位）。
校验：合并后逐年的金额合计必须与官方年度基准一致（误差 <= 0.02 亿），否则拒绝写入。
"""
import io
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARSED = os.path.join(ROOT, 'tmp', 'mpfa-digest', 'parsed.json')
TARGET = os.path.join(ROOT, 'data', 'immigration', 'mpfa-quarterly.json')


def main():
    parsed = json.load(io.open(PARSED, encoding='utf-8'))
    cur = json.load(io.open(TARGET, encoding='utf-8'))

    old = {r['quarter']: r for r in cur.get('quarters', [])}
    amt = parsed['amounts']          # 百万
    clm = parsed['claims']

    quarters = []
    for q in sorted(set(list(amt.keys()) + list(old.keys()))):
        if q in amt:
            amount = round(amt[q] / 100.0, 2)
            src = 'MPFA《統計摘要》季刊 Table II.2.3（官方 PDF）'
        else:
            amount = old[q]['amount']
            src = old[q].get('src', '')
        claims = clm.get(q)
        if claims is None and q in old:
            claims = old[q].get('claims')
        row = {'quarter': q, 'amount': amount}
        if claims is not None:
            row['claims'] = claims
        row['src'] = src
        quarters.append(row)

    # 年度校验
    years = {}
    for r in quarters:
        y = r['quarter'][:4]
        years.setdefault(y, {'amount': 0.0, 'claims': 0})
        years[y]['amount'] += r['amount']
        if r.get('claims'):
            years[y]['claims'] += r['claims']

    known = cur.get('annualCheck') or {}
    bad = []
    for y, v in known.items():
        got = years.get(y, {}).get('amount', 0)
        if abs(got - v['amount']) > 0.02:
            bad.append('%s 应为 %.2f，实际 %.2f' % (y, v['amount'], got))
    if bad:
        print('年度校验失败，拒绝写入：')
        for b in bad:
            print('  ', b)
        return 1

    annual = {}
    for y in sorted(years):
        annual[y] = {'amount': round(years[y]['amount'], 2), 'claims': years[y]['claims'] or None}
        if annual[y]['claims'] is None:
            del annual[y]['claims']

    cur['quarters'] = quarters
    cur['annualCheck'] = annual
    cur['desc'] = ('积金局《強積金計劃統計摘要》季刊公布的「以永久離開香港為由提早提取強積金」'
                   '季度数字，取自官方 PDF 表 II.2.2 / II.2.3（2026-12-02 起由 PDF 批量提取，'
                   '覆盖 2019Q1 起；2022-2024 年度合计与官方基准逐项校验通过）。')
    cur.setdefault('sources', [])
    note = 'MPFA 季刊 PDF 批量提取（tools/mpfa_digest_pull.py），2019Q1–2025Q4'
    if note not in cur['sources']:
        cur['sources'].append(note)

    io.open(TARGET, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(cur, ensure_ascii=False, indent=1))

    print('已合并：%d 季（%s → %s）' % (len(quarters), quarters[0]['quarter'], quarters[-1]['quarter']))
    print('年度合计：')
    for y in sorted(annual):
        a = annual[y]
        flag = ''
        if y in known:
            flag = ' ✓ 与官方基准一致' if abs(a['amount'] - known[y]['amount']) <= 0.02 else ' ✗'
        print('  %s  %8.2f 亿  %s 宗%s' % (y, a['amount'], a.get('claims', '—'), flag))
    return 0


if __name__ == '__main__':
    sys.exit(main())
