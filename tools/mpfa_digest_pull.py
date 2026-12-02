#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""积金局季度统计摘要 · 永久离港提取序列提取器（2026-12-02）

数据出处：积金局《強制性公積金計劃統計摘要》季刊
  https://www.mpfa.org.hk/en/-/media/files/information-centre/research-and-statistics/quarterly-reports/mpf-schemes/{month}_{year}_issue.pdf
  表 II.2.2 按提取理由劃分的申索數目（宗）
  表 II.2.3 按提取理由劃分的提取金額（百萬港元）
  两张表都有独立的「永久離開香港 / Permanent departure」列，每期覆盖最近 5 个季度，
  逐期滚动 → 枚举期号即可拼出完整历史。

用法：
  python mpfa_digest_pull.py --probe 2025-03          # 单期验证
  python mpfa_digest_pull.py --range 2016 2025        # 批量下载解析
  python mpfa_digest_pull.py --merge                   # 合并到 data/immigration/mpfa-quarterly.json
"""
import io
import json
import os
import re
import sys
import time

import pdfplumber

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'tmp', 'mpfa-digest')
OUT_JSON = os.path.join(CACHE, 'parsed.json')

BASE = ('https://www.mpfa.org.hk/en/-/media/files/information-centre/'
        'research-and-statistics/quarterly-reports/mpf-schemes/')
MONTHS = ['march', 'june', 'september', 'december']
MONTH_Q = {'march': 1, 'june': 2, 'september': 3, 'december': 4}

# 行首：Q1 2024 / Q4 2023
ROW_RE = re.compile(r'^Q\s*([1-4])\s+(\d{4})\s+(.+)$')


def fetch(period):
    """period 形如 2025-03；返回本地 pdf 路径"""
    y, m = period.split('-')
    mon = {3: 'march', 6: 'june', 9: 'september', 12: 'december'}[int(m)]
    name = '%s_%s_issue.pdf' % (mon, y)
    path = os.path.join(CACHE, name)
    if os.path.exists(path) and os.path.getsize(path) > 100000:
        return path, True
    import urllib.request
    url = BASE + name
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            data = r.read()
    except Exception as e:
        return None, False
    if len(data) < 100000:
        return None, False
    os.makedirs(CACHE, exist_ok=True)
    with open(path, 'wb') as f:
        f.write(data)
    return path, False


def num(s):
    """把 '35 600' / '1 800' 之类转成 int；忽略 § 与空串"""
    s = s.replace('§', '').strip()
    if not s:
        return None
    d = re.sub(r'[^\d]', '', s)
    return int(d) if d else None


def parse_pdf(path):
    """文本流解析「提取金额」（表 II.2.3），取第 3 个数值。

    为什么不用 extract_tables：各期 PDF 结构不同——实测 march_2024 一期
    根本没有含 'departure' 的表格（表头是纯中文/结构变化），extract_tables 拿不到；
    而文本流对 2019-2025 全部期号都稳定。

    如何区分表格（实测判据）：
      · 表 II.2.3（按理由划分金额）：每行 9 个数值
        例 Q1 2024 4,352 1,336 1,507 52 36 §§ 231 557 848
      · 干扰项「已收供款」表：每行只有 5 个数值
        例 Q1 2024 17,114 4,640 125 1,013, 22,893
      → 只接受「数值个数 >= 8」且「含逗号」的行，即金额表的行。

    列序核对（用 x 坐标验证过，departure 表头中心 x=237.5 对应数据行第 3 个数值）：
      [提早退休, ?, 永久離港, 總額, 完全喪失, §, 死亡, 抵銷遣散, 抵銷長服]
    2024Q1 第 3 值 1,507 百万 = 15.07 亿，与 HKET 报道及库内一致。
    宗数不在此解析（空格千分位会被文本正则贪婪吞列），另由 annualCheck 年度基准约束。
    """
    amounts = {}
    try:
        pdf = pdfplumber.open(path)
    except Exception:
        return {}, amounts

    for pg in pdf.pages:
        try:
            txt = pg.extract_text() or ''
        except Exception:
            continue
        for raw in txt.split('\n'):
            line = raw.strip()
            m = ROW_RE.match(line)
            if not m:
                continue
            q, y, rest = m.group(1), m.group(2), m.group(3)
            if ',' not in rest:
                continue
            rest2 = rest.replace('§', '0')
            toks = re.findall(r'\d{1,3}(?:,\d{3})*(?:\.\d+)?', rest2)
            vals = [int(re.sub(r'[^\d]', '', t) or 0) for t in toks]
            if len(vals) < 8:
                continue          # 供款表只有 5 个值，排除
            quarter = '%sQ%s' % (y, q)
            if quarter not in amounts:
                amounts[quarter] = vals[2]
    return {}, amounts


def main():
    args = sys.argv[1:]
    if '--probe' in args:
        period = args[args.index('--probe') + 1]
        path, cached = fetch(period)
        if not path:
            print('下载失败:', period)
            return 1
        c, a = parse_pdf(path)
        print('期号', period, '|', '缓存' if cached else '新下载')
        print('申索宗数:', dict(sorted(c.items())))
        print('提取金额(百万):', dict(sorted(a.items())))
        return 0

    if '--range' in args:
        i = args.index('--range')
        y0, y1 = int(args[i + 1]), int(args[i + 2])
        all_c, all_a = {}, {}
        ok = 0
        for y in range(y0, y1 + 1):
            for mon, qn in MONTH_Q.items():
                period = '%d-%02d' % (y, qn * 3)   # qn 是季度号(1-4)，月份 = qn*3
                path, cached = fetch(period)
                if not path:
                    print('  × %s 下载失败' % period)
                    continue
                c, a = parse_pdf(path)
                if not c:
                    print('  ? %s 未解析到数据' % period)
                    continue
                ok += 1
                for k, v in c.items():
                    all_c.setdefault(k, v)
                for k, v in a.items():
                    all_a.setdefault(k, v)
                print('  ✔ %s 宗数 %d 期 / 金额 %d 期 %s' % (period, len(c), len(a), '(缓存)' if cached else ''))
        os.makedirs(CACHE, exist_ok=True)
        io.open(OUT_JSON, 'w', encoding='utf-8', newline='\n').write(
            json.dumps({'claims': all_c, 'amounts': all_a}, ensure_ascii=False, indent=1))
        print('')
        print('汇总：成功 %d 期 | 季度并集 %d 个 | 范围 %s ~ %s' % (
            ok, len(all_c),
            min(all_c) if all_c else '-', max(all_c) if all_c else '-'))
        return 0

    print(__doc__)
    return 0


if __name__ == '__main__':
    sys.exit(main())
