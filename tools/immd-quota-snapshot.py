#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""入境处预约配额 —— 每日快照累积器（2026-12-03）

背景：预约系统只暴露「此刻各办事处最早可约日期」，没有历史接口。
要用它做趋势，只能从今天起每天存一份。技术部的 immd_quota_to_excel.py
提供了可用的取数与解析（ENDPOINT = eservices.es2.immd.gov.hk/surgecontrolgate），
本脚本复用它，把结果落成我们自己的 JSON 序列。

产物：
  data/immigration/quota/YYYY-MM-DD.json   当日原始 payload
  data/immigration/quota-index.json        逐日摘要（各办事处最早可约日 + 等待天数）

用法：python tools/immd-quota-snapshot.py [--svc 579]
失败静默退出（退出码 0），不阻断 daily.sh。
"""
import io
import json
import os
import sys
from datetime import datetime, timedelta, timezone

HKT = timezone(timedelta(hours=8))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'data', 'immigration', 'quota')
IDX = os.path.join(ROOT, 'data', 'immigration', 'quota-index.json')

# 技术部脚本所在目录（可用 MPF_IMMD_DIR 覆盖）
CAND_DIRS = [
    os.environ.get('MPF_IMMD_DIR', ''),
    os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'tools', 'vendor'),
    os.path.join(os.path.expanduser('~'), 'Desktop'),
]


def load_module():
    for d in CAND_DIRS:
        if d and os.path.exists(os.path.join(d, 'immd_quota_to_excel.py')):
            sys.path.insert(0, d)
            import immd_quota_to_excel as m
            return m
    return None


def main():
    svc = '579'
    if '--svc' in sys.argv:
        svc = sys.argv[sys.argv.index('--svc') + 1]

    m = load_module()
    if not m:
        print('[quota] 未找到 immd_quota_to_excel.py，跳过', file=sys.stderr)
        return 0

    today = datetime.now(HKT).date()
    url = m.ENDPOINT + '?svcId=' + svc + '&t=' + str(int(datetime.now().timestamp() * 1000)) \
        + '&_=' + str(int(datetime.now().timestamp() * 1000))

    try:
        payload = m.read_payload(None, url=url)
        rows = m.build_rows(payload)
    except Exception as e:  # noqa: BLE001
        print('[quota] 抓取失败（不阻断）：%s' % e, file=sys.stderr)
        return 0
    if not rows:
        print('[quota] 无记录，跳过', file=sys.stderr)
        return 0

    os.makedirs(OUT_DIR, exist_ok=True)
    with io.open(os.path.join(OUT_DIR, '%s.json' % today), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(payload, f, ensure_ascii=False)

    # 各办事处最近可约日（只看今天以后、且有名额）
    earliest = {}
    for day, office_id, office_name, regular, extended, reg_code, ext_code in rows:
        if day < today:
            continue
        key = office_name or office_id
        if reg_code in ('quota-g', 'quota-y') or ext_code in ('quota-g', 'quota-y'):
            cur = earliest.get(key)
            if cur is None or day < cur[0]:
                earliest[key] = (day, regular if reg_code in ('quota-g', 'quota-y') else extended)

    offices = [{
        'office': k,
        'earliest': v[0].isoformat(),
        'days': (v[0] - today).days,
        'status': v[1],
    } for k, v in earliest.items()]

    idx = {'updatedAt': today.isoformat(), 'days': []}
    if os.path.exists(IDX):
        try:
            with io.open(IDX, encoding='utf-8') as f:
                idx = json.load(f)
        except Exception:  # noqa: BLE001
            pass
    idx['updatedAt'] = today.isoformat()
    idx['days'] = [d for d in idx.get('days', []) if d.get('date') != today.isoformat()]
    waits = [o['days'] for o in offices]
    idx['days'].append({
        'date': today.isoformat(),
        'records': len(rows),
        'offices': len(offices),
        'minWait': min(waits) if waits else None,
        'maxWait': max(waits) if waits else None,
        'detail': offices,
    })
    idx['days'].sort(key=lambda d: d['date'])
    with io.open(IDX, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(idx, f, ensure_ascii=False, indent=1)
        f.write('\n')

    print('[quota] %s｜记录 %d｜办事处 %d｜最短等待 %s 天｜累计 %d 天'
          % (today, len(rows), len(offices), min(waits) if waits else '-', len(idx['days'])))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
