#!/usr/bin/env python3
"""Tải proot + libtalloc (bản build cho Android của Termux) và đặt vào app/src/main/jniLibs/<abi>/ dưới dạng lib*.so
để APK đóng gói như thư viện gốc → chạy được từ nativeLibraryDir. Chỉ dùng thư viện chuẩn (cần lệnh `zstd` nếu gói nén zst).

    python3 tools/fetch_proot.py

proot: GPL-2.0 (https://github.com/termux/proot), talloc: LGPL-3.0 — mã nguồn có tại kho Termux."""
import io
import os
import shutil
import subprocess
import sys
import tarfile
import urllib.request

REPOS = [
    "https://packages.termux.dev/apt/termux-main",
    "https://packages-cf.termux.dev/apt/termux-main",
    "https://grimler.se/termux/termux-main",
]
ARCHES = {"aarch64": "arm64-v8a", "arm": "armeabi-v7a", "x86_64": "x86_64"}
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "jniLibs")
PREFIX = "data/data/com.termux/files/usr/"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "octopus-build"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def packages(repo, arch):
    out, cur = {}, {}
    for line in get(f"{repo}/dists/stable/main/binary-{arch}/Packages").decode().splitlines() + [""]:
        if not line.strip():
            if cur.get("Package"):
                out[cur["Package"]] = cur
            cur = {}
        elif ":" in line and not line.startswith(" "):
            k, v = line.split(":", 1)
            cur[k] = v.strip()
    return out


def ar_members(data):
    assert data[:8] == b"!<arch>\n", "không phải file .deb"
    i, out = 8, {}
    while i + 60 <= len(data):
        name = data[i:i + 16].decode().strip().rstrip("/")
        size = int(data[i + 48:i + 58].decode().strip())
        out[name] = data[i + 60:i + 60 + size]
        i += 60 + size + (size % 2)
    return out


def data_tar(deb):
    m = ar_members(deb)
    for name, blob in m.items():
        if name.startswith("data.tar"):
            if name.endswith(".zst"):
                blob = subprocess.run(["zstd", "-dc"], input=blob, capture_output=True, check=True).stdout
                return tarfile.open(fileobj=io.BytesIO(blob), mode="r:")
            return tarfile.open(fileobj=io.BytesIO(blob), mode="r:*")
    raise RuntimeError("không thấy data.tar trong .deb")


def extract(tf, path):
    """Lấy nội dung file trong tar, đi theo symlink (tương đối)."""
    names = {m.name.lstrip("./"): m for m in tf.getmembers()}
    for _ in range(8):
        m = names.get(path)
        if m is None:
            return None
        if m.issym():
            path = os.path.normpath(os.path.join(os.path.dirname(path), m.linkname)) if not m.linkname.startswith("/") else m.linkname.lstrip("/")
            continue
        return tf.extractfile(m).read()
    return None


def main():
    last = None
    for repo in REPOS:
        try:
            for arch, abi in ARCHES.items():
                pk = packages(repo, arch)
                d = os.path.join(ROOT, abi)
                os.makedirs(d, exist_ok=True)
                proot = data_tar(get(f"{repo}/{pk['proot']['Filename']}"))
                files = {
                    "libproot.so": extract(proot, PREFIX + "bin/proot"),
                    "libproot-loader.so": extract(proot, PREFIX + "libexec/proot/loader"),
                    "libproot-loader32.so": extract(proot, PREFIX + "libexec/proot/loader32"),
                }
                # thư viện phụ thuộc của proot (đệ quy theo Depends): libtalloc, libandroid-shmem, …
                todo, seen = [d.split()[0] for d in pk["proot"].get("Depends", "").split(",") if d.strip()], set()
                while todo:
                    dep = todo.pop()
                    if dep in seen or dep not in pk:
                        continue
                    seen.add(dep)
                    todo += [d.split()[0] for d in pk[dep].get("Depends", "").split(",") if d.strip()]
                    tf = data_tar(get(f"{repo}/{pk[dep]['Filename']}"))
                    for m in tf.getmembers():
                        n = m.name.lstrip("./")
                        if not n.startswith(PREFIX + "lib/") or "/" in n[len(PREFIX + "lib/"):] or ".so" not in n:
                            continue
                        base = os.path.basename(n)
                        # tên APK phải là lib*.so: libtalloc.so.2 → libtalloc.so (LinuxEnv tạo lại libtalloc.so.2 lúc chạy)
                        out = base.split(".so")[0] + ".so"
                        blob = extract(tf, n)
                        if blob and out not in files:
                            files[out] = blob
                for name, blob in files.items():
                    if blob is None:
                        if name == "libproot-loader32.so":
                            continue
                        raise RuntimeError(f"{arch}: thiếu {name}")
                    with open(os.path.join(d, name), "wb") as f:
                        f.write(blob)
                    os.chmod(os.path.join(d, name), 0o755)
                print(f"✓ {abi}: proot {pk['proot']['Version']} (+ {', '.join(sorted(seen))}) — " + ", ".join(f"{n} {len(b) // 1024}KB" for n, b in files.items() if b))
                if shutil.which("readelf"):
                    have = {f for f in files} | {"libtalloc.so.2"}
                    for f in os.listdir(d):
                        needed = [l.split("[")[1].rstrip("]") for l in subprocess.run(["readelf", "-d", os.path.join(d, f)], capture_output=True, text=True).stdout.splitlines() if "(NEEDED)" in l]
                        missing = [x for x in needed if x not in have and x not in ("libc.so", "libdl.so", "libm.so", "liblog.so")]
                        print(f"  {f}: NEEDED {', '.join(needed) or '-'}" + (f"  ✗ THIẾU {missing}" if missing else ""))
                        if missing:
                            raise RuntimeError(f"{abi}/{f} thiếu thư viện {missing}")
            return 0
        except Exception as e:  # thử mirror kế tiếp
            last = e
            print(f"! {repo}: {e}", file=sys.stderr)
    raise SystemExit(f"Không tải được proot: {last}")


if __name__ == "__main__":
    sys.exit(main())
