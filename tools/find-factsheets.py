#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""发行官网「季度便覽 / 成分基金」PDF 定位器（2026-12-09）

用法：
  python tools/find-factsheets.py https://www.bcthk.com --depth 2
  python tools/find-factsheets.py https://www.bcthk.com --depth 2 --match 季度

做法：同域 BFS（最多 60 页），用 curl_cffi 的 Chrome 指纹绕 Akamai，
收集所有 .pdf 链接，按关键词打分（季度/概覽/概览/fact/成分基金/holdings/portfolio），
按分数降序打印，便于挑出真正的持仓文件。
"""
import io
import re
import sys
from urllib.parse import urljoin, urlparse

from curl_cffi import requests

KEY = ['季度', '概覽', '概览', 'fact', '成分基金', 'holdings', 'portfolio', '便覽', '便览', '基金資料', 'fund-sheet']


def get(url):
    try:
        r = requests.get(url, impersonate='chrome', timeout=30,
                         headers={'Accept-Language': 'zh-HK,zh;q=0.9'})
        ct = r.headers.get('content-type', '')
        if 'html' not in ct:
            return None
        return r.text
    except Exception:
        return None


def score(u):
    s = u.lower()
    return sum(1 for k in KEY if k.lower() in s)


def crawl(start, depth=2, limit=60):
    host = urlparse(start).netloc
    seen, queue = set(), [(start, 0)]
    pdfs = {}
    while queue and len(seen) < limit:
        url, d = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        html = get(url)
        if not html:
            continue
        for m in re.finditer(r'href=["\']([^"\']+\.pdf[^"\']*)["\']', html, re.I):
            full = urljoin(url, m.group(1))
            pdfs[full] = max(pdfs.get(full, 0), score(full))
        if d >= depth:
            continue
        for m in re.finditer(r'href=["\']([^"\'#]+)["\']', html, re.I):
            nxt = urljoin(url, m.group(1))
            p = urlparse(nxt)
            if p.netloc != host or p.path.lower().endswith('.pdf'):
                continue
            if re.search(r'\.(jpg|png|css|js|zip|docx?|xlsx?)$', p.path, re.I):
                continue
            if nxt not in seen:
                queue.append((nxt, d + 1))
    return sorted(pdfs.items(), key=lambda kv: (-kv[1], kv[0]))


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(1)
    start = sys.argv[1]
    depth = int(sys.argv[sys.argv.index('--depth') + 1]) if '--depth' in sys.argv else 2
    rows = crawl(start, depth)
    hit = [r for r in rows if r[1] > 0]
    print('抓取完成：PDF 共 %d 个，其中关键词命中 %d 个' % (len(rows), len(hit)))
    for u, s in hit[:25]:
        print('  [%d] %s' % (s, u))
