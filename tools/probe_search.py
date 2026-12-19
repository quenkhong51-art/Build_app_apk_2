"""Thăm dò các nguồn tìm kiếm web (chỉ in thông tin, không làm hỏng bản dựng): mã trả về, tiêu đề trang, các dấu hiệu cấu trúc."""
import re, urllib.request, urllib.parse, ssl, gzip
UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36'
q = 'tin công nghệ mới nhất hôm nay'
enc = urllib.parse.quote(q)
H = {'User-Agent': UA, 'Accept-Language': 'vi,en;q=0.8', 'Accept': 'text/html,application/xhtml+xml', 'Accept-Encoding': 'gzip'}
src = [
  ('ddg-get', 'GET', 'https://html.duckduckgo.com/html/?q=' + enc, None, {}),
  ('ddg-post', 'POST', 'https://html.duckduckgo.com/html/', 'q=' + enc + '&b=', {'Content-Type': 'application/x-www-form-urlencoded', 'Referer': 'https://html.duckduckgo.com/', 'Origin': 'https://html.duckduckgo.com'}),
  ('ddg-lite', 'POST', 'https://lite.duckduckgo.com/lite/', 'q=' + enc, {'Content-Type': 'application/x-www-form-urlencoded', 'Referer': 'https://lite.duckduckgo.com/', 'Origin': 'https://lite.duckduckgo.com'}),
  ('bing', 'GET', 'https://www.bing.com/search?q=' + enc + '&setlang=vi', None, {}),
  ('bing-en', 'GET', 'https://www.bing.com/search?q=technology+news+today', None, {}),
  ('mojeek', 'GET', 'https://www.mojeek.com/search?q=' + enc, None, {}),
  ('ddg-get-en', 'GET', 'https://html.duckduckgo.com/html/?q=technology+news+today', None, {}),
]
MARK = ['result__a', 'result__snippet', 'result-link', 'result-snippet', 'b_algo', 'b_caption', 'results-standard', 'class="title"', '<h2', 'anomaly', 'captcha', 'challenge', 'cf-', 'noscript']
for name, m, url, body, extra in src:
    try:
        req = urllib.request.Request(url, data=body.encode() if body else None, method=m, headers=dict(H, **extra))
        r = urllib.request.urlopen(req, timeout=20); st = r.status; raw = r.read()
        if r.headers.get('Content-Encoding') == 'gzip': raw = gzip.decompress(raw)
    except urllib.error.HTTPError as e:
        st = e.code; raw = e.read()
    except Exception as e:
        print(f'### {name}: lỗi {e}'); continue
    t = raw.decode('utf-8', 'replace')
    title = (re.search(r'<title[^>]*>(.*?)</title>', t, re.S) or [None, ''])[1].strip()[:120]
    print(f'### {name}: HTTP {st} len={len(t)} title={title!r}')
    print('   ' + ' '.join(f'{k}={t.count(k)}' for k in MARK))
    if name.startswith('bing'):
        u = re.sub(r'<link[^>]*>|<script.*?</script>|<style.*?</style>', '', t, flags=re.S)
        for m in list(re.finditer(r'<li class="b_algo"', u))[:2]:
            print('   BING-LI: ' + re.sub(r'\s+', ' ', u[m.start():m.start() + 2500]))
    k = min([i for i in (t.find('result__a'), t.find('result-link'), t.find('b_algo'), t.find('results-standard')) if i >= 0] or [-1])
    ex = t[max(0, k - 300):k + 1500] if k >= 0 else re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', t))[:800]
    print('   ---\n   ' + re.sub(r'\s+', ' ', ex)[:1800])
