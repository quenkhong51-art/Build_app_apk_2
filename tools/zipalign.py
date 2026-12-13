#!/usr/bin/env python3
"""zipalign tối giản: căn lề 4 byte cho các mục lưu không nén (resources.arsc…), 4096 cho .so.
Dùng khi không có công cụ zipalign:  python3 zipalign.py in.apk out.apk"""
import sys
import zipfile


def main(src, dst):
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w") as zout:
        for info in zin.infolist():
            data = zin.read(info.filename)
            ni = zipfile.ZipInfo(info.filename, date_time=info.date_time)
            ni.compress_type = info.compress_type
            ni.external_attr = info.external_attr
            ni.create_system = info.create_system
            ni.extra = b""
            if info.compress_type == zipfile.ZIP_STORED:
                align = 4096 if info.filename.endswith(".so") else 4
                name_len = len(info.filename.encode("utf-8"))
                offset = zout.fp.tell() + 30 + name_len
                pad = (-offset) % align
                ni.extra = b"\x00" * pad
            zout.writestr(ni, data)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
