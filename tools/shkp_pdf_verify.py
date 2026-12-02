#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""新地计划月度价格 PDF 解析 + 与本地序列交叉校验（2026-12-02）

背景：新地計劃 10 只成分基金的官方 PDF 含最近 12 个月逐交易日单位价格
（https://www.shkp.com/Html/MPF/Fund%20Price%20and%20FFS%20for%20SHKPESS.pdf）。
它的价值有两个：
  1) 官方权威值，可用来校验我们从 HKET 抓的序列（发现错值/跳点）；
  2) 若本地序列缺这些日期，可直接补进去。

用法：
  python shkp_pdf_verify.py tmp/shkp.pdf [--write]
  --write 时把 PDF 中晚于本地末点或本地缺失的日期补进 data/hist/<id>.json
"""
import io
import json
import os
import re
import sys
from datetime import date

import pdfplumber

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # 项目根，不是 tools/
HIST = os.path.join(ROOT, 'data', 'hist')
FUNDS = os.path.join(ROOT, 'data', 'funds.json')

# PDF 表头代码 → 本地基金 id（按新地計劃）
CODE_MAP = {
    'SHKGFE': '459',   # 宏利在職平均回報保證基金 - 新地
    'SHKCPF': '466',   # 景順強積金保守基金
    'SHKRBF': '815',   # 安聯精選均衡基金
    'SHKDRE': '464',   # 安聯精選穩定增長基金
    'SHKFBA': '460',   # 富達均衡基金
    'SHKFGW': '463',   # 富達穩定增長基金
    'SHKINV': '462',   # 新地強積金基金
    'SHKIGS': '1399',  # 景順環球穩定基金
    'SHK65': '1498',   # 施羅德 65 歲後基金
    'SHKCA': '1497',   # 施羅德核心累積基金
}

MONTHS = {m: i + 1 for i, m in enumerate(
    ['January', 'February', 'March', 'April', 'May', 'June',
     'July', 'August', 'September', 'October', 'November', 'December'])}


def parse_pdf(path):
    """返回 {code: {'YYYY-MM-DD': price}}"""
    out = {}
    pdf = pdfplumber.open(path)
    for pg in pdf.pages:
        txt = pg.extract_text() or ''
        m = re.search(r'\((January|February|March|April|May|June|July|August|September|'
                      r'October|November|December)\s+(\d{4})\)', txt)
        if not m:
            continue
        mon, yr = MONTHS[m.group(1)], int(m.group(2))
        # 每行：DD/MM/YYYY 后跟 10 个价格
        for line in txt.split('\n'):
            dm = re.match(r'^(\d{2})/(\d{2})/(\d{4})\s+(.+)$', line.strip())
            if not dm:
                continue
            dd, mm, yy = int(dm.group(1)), int(dm.group(2)), int(dm.group(3))
            if yy != yr or mm != mon:
                continue
            nums = re.findall(r'\d+\.\d+', dm.group(4))
            if len(nums) != len(CODE_MAP):
                continue
            iso = '%04d-%02d-%02d' % (yy, mm, dd)
            for code, val in zip(CODE_MAP.keys(), nums):
                out.setdefault(code, {})[iso] = float(val)
    return out


def load_hist(fid):
    p = os.path.join(HIST, fid + '.json')
    if not os.path.exists(p):
        return None, None
    j = json.load(io.open(p, encoding='utf-8'))
    return p, j


def main():
    if len(sys.argv) < 2:
        print('用法: python shkp_pdf_verify.py <pdf> [--write]')
        return 1
    write = '--write' in sys.argv
    pdf_data = parse_pdf(sys.argv[1])

    total_cmp = 0
    diffs = []
    fillable = {}
    for code, series in pdf_data.items():
        fid = CODE_MAP[code]
        path, j = load_hist(fid)
        if not j:
            print('  ! %s (%s) 本地无 hist 文件' % (code, fid))
            continue
        pts = j.get('series') or j.get('points') or j.get('data') or []
        local = {p[0]: p[1] for p in pts} if isinstance(pts, list) else {}
        new_dates = []
        for iso, v in series.items():
            total_cmp += 1
            if iso in local:
                if abs(local[iso] - v) > 0.0051:
                    diffs.append((fid, iso, local[iso], v))
            else:
                new_dates.append(iso)
        if new_dates:
            fillable[fid] = (code, sorted(new_dates))

    print('PDF 覆盖基金 %d 只，交易日样本 %d 个' % (len(pdf_data), total_cmp))
    print('与本地重叠但值不一致：%d 条' % len(diffs))
    for d in diffs[:12]:
        print('   #%s %s 本地=%s PDF=%s' % d)
    print('PDF 有、本地缺的日期：')
    if not fillable:
        print('   无（PDF 区间与本地完全重叠）')
    for fid, (code, ds) in fillable.items():
        print('   #%s %s 缺 %d 天：%s … %s' % (fid, code, len(ds), ds[0], ds[-1]))

    if write and fillable:
        for fid, (code, ds) in fillable.items():
            path, j = load_hist(fid)
            pts = j.get('series') or j.get('points') or j.get('data')
            merged = {p[0]: p[1] for p in pts}
            for iso in ds:
                merged[iso] = pdf_data[code][iso]
            arr = [[k, merged[k]] for k in sorted(merged)]
            j['series' if 'series' in j else ('points' if 'points' in j else 'data')] = arr
            io.open(path, 'w', encoding='utf-8', newline='\n').write(
                json.dumps(j, ensure_ascii=False, separators=(',', ':')))
            print('   已写入 #%s（%d 点）' % (fid, len(arr)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
