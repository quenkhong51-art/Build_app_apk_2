#!/usr/bin/env python3
"""Sinh app/src/main/assets/ui/i18n.js từ keys.json + các tệp dịch *.txt (định dạng "số|bản dịch").

keys.json: danh sách câu gốc tiếng Việt (chữ hiện trên giao diện). "{}" là chỗ giá trị thay đổi.
Mỗi tệp <lang>.txt: mỗi dòng "chỉ_số|bản dịch"; dùng {} theo thứ tự hoặc {0},{1} để đổi thứ tự.
Chạy:  python3 tools/i18n/gen.py
"""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(ROOT, 'app', 'src', 'main', 'assets', 'ui', 'i18n.js')
LANGS = ['en', 'zh', 'ja', 'ko', 'es']


def unent(s):
    return s.replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>').replace('&quot;', '"').replace('&#39;', "'")


def main():
    keys = [unent(k) for k in json.load(open(os.path.join(HERE, 'keys.json'), encoding='utf-8'))]
    dicts, problems = {}, []
    for lang in LANGS:
        d = {}
        for ln, line in enumerate(open(os.path.join(HERE, lang + '.txt'), encoding='utf-8'), 1):
            line = line.rstrip('\n')
            if not line.strip():
                continue
            i, t = line.split('|', 1)
            i = int(i)
            k = keys[i]
            if k.count('{}') != len(re.findall(r'\{\d*\}', t)):
                problems.append(f'{lang}.txt:{ln} số chỗ {{}} không khớp: {k!r} -> {t!r}')
            d[k.strip()] = unent(t).strip()
        dicts[lang] = d
    if problems:
        print('\n'.join(problems), file=sys.stderr)
        sys.exit(1)
    rt = open(os.path.join(HERE, 'runtime.js'), encoding='utf-8').read()
    blob = json.dumps(dicts, ensure_ascii=False, separators=(',', ':'), sort_keys=True)
    marker = '/*DICT*/{}/*END*/'
    assert marker in rt
    out = '/* TỆP SINH TỰ ĐỘNG bởi tools/i18n/gen.py — đừng sửa tay. */\n' + rt.replace(marker, blob)
    open(OUT, 'w', encoding='utf-8').write(out)
    print(f'i18n.js: {len(keys)} câu gốc, ' + ', '.join(f'{l}={len(dicts[l])}' for l in LANGS) + f', {len(out)//1024} KB')


if __name__ == '__main__':
    main()
