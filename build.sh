#!/usr/bin/env bash
# Build Octopus Mobile APK không cần Gradle / Android Studio.
#
# ▶ Trên điện thoại (Termux):
#     pkg install -y openjdk-17 aapt aapt2 apksigner d8 python zstd
#     bash build.sh
#   APK ra ở build/Octopus.apk — cài bằng:  termux-open build/Octopus.apk
#
# ▶ Trên Linux/macOS có Android SDK:
#     ANDROID_HOME=~/Android/Sdk bash build.sh
#
# Có thể ghi đè từng công cụ: AAPT2, D8, APKSIGNER, ZIPALIGN, ANDROID_JAR, KEYSTORE, KS_PASS.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
SRC="$ROOT/app/src/main"
B="$ROOT/build"
OUT="${OUT:-$B/Octopus.apk}"
MIN_SDK=26
TARGET_SDK=28   # 28 như Termux: Android 10+ chặn app target ≥29 chạy file thực thi tự tải về
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-0.2.0}"

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mLỗi:\033[0m %s\n' "$*" >&2; exit 1; }

# ── tìm công cụ ────────────────────────────────────────────────
BT=""
if [ -n "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ]; then
  SDK="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
  BT="$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1 || true)"
  : "${ANDROID_JAR:=$(ls "$SDK"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1 || true)}"
fi
pick() { for c in "$@"; do [ -n "$c" ] && command -v "$c" >/dev/null 2>&1 && { command -v "$c"; return; }; [ -n "$c" ] && [ -x "$c" ] && { echo "$c"; return; }; done; echo ""; }
AAPT2="${AAPT2:-$(pick "$BT/aapt2" aapt2)}"
D8="${D8:-$(pick "$BT/d8" d8)}"
APKSIGNER="${APKSIGNER:-$(pick "$BT/apksigner" apksigner)}"
ZIPALIGN="${ZIPALIGN:-$(pick "$BT/zipalign" zipalign)}"
if [ -z "${ANDROID_JAR:-}" ] && [ -n "${PREFIX:-}" ]; then
  ANDROID_JAR="$(find "$PREFIX/share" -name android.jar 2>/dev/null | head -1 || true)"
fi
[ -n "$AAPT2" ] || die "không thấy aapt2 (Termux: pkg install aapt2)"
[ -n "$D8" ] || die "không thấy d8 (Termux: pkg install d8)"
[ -n "$APKSIGNER" ] || die "không thấy apksigner (Termux: pkg install apksigner)"
[ -f "${ANDROID_JAR:-}" ] || die "không thấy android.jar — đặt ANDROID_JAR=/đường/dẫn/android.jar (Termux: pkg install aapt  → \$PREFIX/share/aapt/android.jar)"
command -v javac >/dev/null || die "không thấy javac (Termux: pkg install openjdk-17)"
say "aapt2=$AAPT2"; say "d8=$D8"; say "android.jar=$ANDROID_JAR"

rm -rf "$B"; mkdir -p "$B"/{res,gen,classes,dex}

say "aapt2 compile"
"$AAPT2" compile --dir "$SRC/res" -o "$B/res/res.zip"

say "aapt2 link"
"$AAPT2" link -o "$B/base.apk" -I "$ANDROID_JAR" \
  --manifest "$SRC/AndroidManifest.xml" \
  --java "$B/gen" \
  --min-sdk-version $MIN_SDK --target-sdk-version $TARGET_SDK \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
  -A "$SRC/assets" \
  "$B/res/res.zip"

say "javac"
javac -nowarn -encoding UTF-8 --release 8 -classpath "$ANDROID_JAR" \
  -d "$B/classes" $(find "$SRC/java" "$B/gen" -name '*.java') 2>&1 | grep -v -E 'bootstrap class path|source value 8|target value 8|To suppress warnings|^warning: \[options\]|^[0-9]+ warnings?$' || true
[ -f "$B/classes/io/octopus/mobile/MainActivity.class" ] || die "javac thất bại"

say "d8"
"$D8" --release --min-api $MIN_SDK --lib "$ANDROID_JAR" --output "$B/dex" $(find "$B/classes" -name '*.class')

say "đóng gói"
cp "$B/base.apk" "$B/unaligned.apk"
if ! ls "$SRC"/jniLibs/*/libproot.so >/dev/null 2>&1; then
  say "chưa có proot trong jniLibs → tải từ kho Termux"
  python3 "$ROOT/tools/fetch_proot.py" || die "không tải được proot (Linux tích hợp cần nó)"
fi
python3 - "$B/unaligned.apk" "$B/dex/classes.dex" "$SRC/jniLibs" <<'PY'
import os, sys, zipfile
apk, dex, jni = sys.argv[1:4]
with zipfile.ZipFile(apk, 'a', zipfile.ZIP_DEFLATED) as z:
    z.write(dex, 'classes.dex')
    for abi in sorted(os.listdir(jni)) if os.path.isdir(jni) else []:
        for f in sorted(os.listdir(os.path.join(jni, abi))):
            if f.endswith('.so'):
                z.write(os.path.join(jni, abi, f), f'lib/{abi}/{f}')
                print(f'   + lib/{abi}/{f}')
PY
if [ -n "$ZIPALIGN" ]; then
  "$ZIPALIGN" -f -p 4 "$B/unaligned.apk" "$B/aligned.apk"
else
  python3 "$ROOT/tools/zipalign.py" "$B/unaligned.apk" "$B/aligned.apk"
fi

say "ký APK"
KEYSTORE="${KEYSTORE:-$ROOT/keystore/octopus.jks}"
KS_PASS="${KS_PASS:-octopus123}"
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -keystore "$KEYSTORE" -storepass "$KS_PASS" -keypass "$KS_PASS" -alias octopus \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Octopus Mobile, O=Octopus, C=VN" >/dev/null 2>&1
fi
"$APKSIGNER" sign --ks "$KEYSTORE" --ks-pass "pass:$KS_PASS" --ks-key-alias octopus --out "$OUT" "$B/aligned.apk"
"$APKSIGNER" verify "$OUT" && say "Xong: $OUT ($(du -h "$OUT" | cut -f1))"
