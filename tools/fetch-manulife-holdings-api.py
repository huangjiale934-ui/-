#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""宏利持仓：直接走官网 funddetail JSON 接口（2026-12-09）

为什么不再用 PDF：
  · 便覽 PDF 按計劃分文件（環球精選 / 退休精選 各一份），换计划就要换 URL；
  · 官网接口 funddetail?id=SHKxxx 的 asOfDate 已推进到 2026-09-30（probe 实测），
    同一份数据、结构化返回，覆盖全部计划，且能每天跑。

用法：
  python tools/fetch-manulife-holdings-api.py [--write] [--limit N]
  不带 --write 只预览。
"""
import io
import json
import os
import re
import sys

from curl_cffi import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IDS = os.path.join(ROOT, 'data', 'manulife-ids.json')
HOLD = os.path.join(ROOT, 'data', 'holdings.json')
API = 'https://scmpf.manulife.com.hk/bin/funds/funddetail'

REQ_HEADERS = {
    'Referer': 'https://www.manulife.com.hk/zh-hk/individual/products/mpf/fund-price.html',
    'Accept': 'application/json, text/plain, */*',
}


def _norm(x):
    x = re.sub(r'\s+', '', x or '')
    x = x.replace('（', '(').replace('）', ')')
    x = re.sub(r'[\^\*#]+$', '', x)
    return x.lower()


def load_ids():
    """manulife-ids.json 结构：{updatedAt, note, gs: {基金名: SHK码}, rc: {...}}
       这里把「基金名」映射到 funds.json 的 id，再与 SHK 码配对。"""
    with io.open(IDS, encoding='utf-8') as f:
        doc = json.load(f)
    gs = doc.get('gs') or {}
    rc = doc.get('rc') or {}
    with io.open(os.path.join(ROOT, 'data', 'funds.json'), encoding='utf-8') as f:
        funds = json.load(f)['funds']
    by_name = {}
    for f in funds:
        for key in ('fundBase', 'fund'):
            n = _norm(f.get(key))
            if n:
                by_name.setdefault(n, f['id'])
        # 带单位的写法：rc 的键是「基金名 - 單位X」
        base = f.get('fundBase') or f.get('fund') or ''
        unit = f.get('unit') or ''
        if unit and '單位' not in base and '单位' not in base:
            by_name.setdefault(_norm(base + ' - 單位' + unit), f['id'])
    pairs, miss = [], []
    for name, code in gs.items():
        fid = by_name.get(_norm(name))
        if fid:
            pairs.append((fid, code))
        else:
            miss.append(name)
    for name, code in rc.items():
        fid = by_name.get(_norm(name))
        if fid:
            pairs.append((fid, code))
    if miss:
        print('  未匹配基金名 %d 个（示例：%s）' % (len(miss), miss[:2]))
    return pairs


def fetch(code):
    r = requests.get(API, params={'id': code, 'productLine': 'mpf', 'overrideLocale': 'zh_Hant_HK'},
                     impersonate='chrome', timeout=45)
    if r.status_code != 200:
        return None
    try:
        return r.json()
    except Exception:
        return None


def _rows(node):
    """node 可能是 {data:[...], asOfDate:...} 或直接是数组。"""
    if isinstance(node, dict):
        return node.get('data') or node.get('holdings') or []
    return node if isinstance(node, list) else []


def extract(payload):
    d = (payload or {}).get('details') or {}
    fb = d.get('fundHoldingBreakdowns') or {}
    top = fb.get('top10Holdings') or {}
    alloc = fb.get('portfolioAllocation') or {}
    asof = str(top.get('asOfDate') or '')[:10]

    top10 = []
    for it in _rows(top):
        nm = it.get('name') or it.get('securityName') or it.get('holdingName')
        w = it.get('weight') if it.get('weight') is not None else it.get('percentage')
        try:
            w = round(float(w), 2)
        except Exception:
            continue
        if nm:
            top10.append({'name': nm, 'weight': w})

    al = []
    for it in _rows(alloc):
        nm = it.get('name') or it.get('type') or it.get('label')
        w = it.get('weight') if it.get('weight') is not None else it.get('percentage')
        try:
            w = round(float(w), 2)
        except Exception:
            continue
        if nm:
            al.append({'name': nm, 'weight': w})

    return asof, top10[:10], al


def main():
    write = '--write' in sys.argv
    limit = None
    if '--limit' in sys.argv:
        limit = int(sys.argv[sys.argv.index('--limit') + 1])
    pairs = load_ids()
    if not pairs:
        print('未从 data/manulife-ids.json 读到 名称→代码 映射')
        return 0
    if limit:
        pairs = pairs[:limit]

    h = json.load(io.open(HOLD, encoding='utf-8'))
    hl = h.get('funds', {})
    ok = skipped = 0
    changed = 0
    sample = []
    for fid, code in pairs:
        data = fetch(code)
        if not data:
            skipped += 1
            continue
        asof, top, alloc = extract(data)
        if not asof or not top:
            skipped += 1
            continue
        ok += 1
        if not sample:
            sample.append((code, top))
        cur = hl.get(str(fid)) or {}
        if (cur.get('asOf') or '') >= asof:
            continue
        entry = dict(cur)
        entry['asOf'] = asof
        entry['top10'] = top
        if alloc:
            entry['alloc'] = alloc
        entry['src'] = '宏利官網 funddetail 接口（%s）' % asof
        entry['srcStatus'] = 'live'
        entry['srcNote'] = code
        hl[str(fid)] = entry
        changed += 1
        if write and changed % 10 == 0:
            print('  ...已处理 %d 只' % changed)

    print('接口命中 %d | 跳过 %d | 更新 %d' % (ok, skipped, changed))
    if not write and sample:
        print('  样例:', sample[0][0], sample[0][1][:2])
    if not write:
        print('（dry run，未写入；加 --write 生效）')
        return 0
    h['funds'] = hl
    with io.open(HOLD, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(h, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print('已写入 holdings.json')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
