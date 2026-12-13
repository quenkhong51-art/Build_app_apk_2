#!/usr/bin/env bash
# Chạy trên máy ảo Android (CI): cài APK, bật tự kiểm tra Linux tích hợp, in log + ảnh màn hình (base64) ra log CI.
#   bash tests/emulator_selftest.sh path/to/Octopus.apk outdir
set -u
APK="$1"; OUT="${2:-emu}"
mkdir -p "$OUT"
adb wait-for-device
echo "Android $(adb shell getprop ro.build.version.release) · $(adb shell getprop ro.product.cpu.abi)"
adb install -r "$APK" || exit 1
for i in $(seq 1 30); do adb shell ping -c 1 -W 2 dl-cdn.alpinelinux.org >/dev/null 2>&1 && { echo "mạng OK"; break; }; sleep 3; done
adb logcat -c
adb shell am start -W -n io.octopus.mobile/.MainActivity --ez selftest true
status=1
for i in $(seq 1 120); do
  if adb logcat -d -s OCTOPUS_SELFTEST:V | grep -q " DONE "; then status=0; break; fi
  sleep 5
done
adb logcat -d -s OCTOPUS_SELFTEST:V > "$OUT/selftest.log"
PID=$(adb shell pidof io.octopus.mobile | tr -d '\r')
adb logcat -d | grep -E "OCTOPUS_JS|AndroidRuntime|FATAL|CONSOLE" | tail -n 120 > "$OUT/app.log"
sleep 3
adb exec-out screencap -p > "$OUT/screen.png"

echo "================ SELFTEST ================"
sed 's/^.*OCTOPUS_SELFTEST: //' "$OUT/selftest.log" | head -n 300
echo "================ APP LOG (tail) ================"
cat "$OUT/app.log"
echo "================ SCREENSHOT ================"
python3 - "$OUT/screen.png" <<'PY'
import base64, sys, zlib
data = open(sys.argv[1], 'rb').read()
b = base64.b64encode(zlib.compress(data, 9)).decode()
print(f"@@SHOT@@ {len(data)} bytes")
for k in range(0, len(b), 2000):
    print("@@B64@@" + b[k:k + 2000])
print("@@END@@")
PY
if [ $status -ne 0 ]; then echo "Không thấy DONE sau 10 phút"; exit 1; fi
grep -q "DONE PASS" "$OUT/selftest.log"
