#!/usr/bin/env bash
# Cho Octopus SI-OS (Ubuntu) biết ngữ cảnh THẬT của máy chủ model trên Kaggle.
#
# Vì sao: provider "Custom OpenAI-compatible" của Octopus khai báo model `custom-model` có context_window = 400000,
# nên Octopus (Codex app-server bên dưới) không bao giờ tự nén lịch sử → prompt lớn dần tới khi máy chủ báo
#   exceed_context_size_error: request (69040 tokens) exceeds the available context size (65536 tokens)
# Script này hỏi máy chủ ngữ cảnh thật (/props) rồi đặt context_window cho khớp (chừa ~15% an toàn), sao lưu file cũ,
# và khởi động lại Octopus.
#
#   bash octopus-kaggle-fix.sh https://llm.ten-mien.com/v1 'API_KEY'          # tự hỏi ngữ cảnh
#   bash octopus-kaggle-fix.sh https://llm.ten-mien.com/v1 'API_KEY' 131072   # hoặc chỉ định
#   OCTOPUS_HOME=/duong/dan/.octopus bash octopus-kaggle-fix.sh …             # Home khác ~/.octopus
#   bash octopus-kaggle-fix.sh --restore                                       # trả lại file gốc (bản sao lưu mới nhất)
#
# Chạy lại sau khi đổi mức ngữ cảnh trên Kaggle hoặc sau khi cập nhật Octopus (bản cập nhật có thể ghi đè file).
set -euo pipefail
HOME_DIR="${OCTOPUS_HOME:-$HOME/.octopus}"

if [ "${1:-}" = "--restore" ]; then
  python3 - "$HOME_DIR" <<'PY'
import glob, os, shutil, sys
home = sys.argv[1]
for f in glob.glob(os.path.join(home, "registry/interface/world_provider_custom/interface.json")):
    baks = sorted(glob.glob(f + ".bak-*"))
    if baks:
        shutil.copy2(baks[0], f)
        print("Đã khôi phục", f, "từ", baks[0])
    else:
        print("Không có bản sao lưu cho", f)
PY
  exit 0
fi

URL="${1:-}"; KEY="${2:-}"; MANUAL_CTX="${3:-}"
if [ -z "$URL" ]; then read -r -p "Base URL (kết thúc bằng /v1): " URL; fi
if [ -z "$KEY" ]; then read -r -s -p "API key: " KEY; echo; fi

python3 - "$URL" "$KEY" "$HOME_DIR" "$MANUAL_CTX" <<'PY'
import glob, json, os, shutil, sys, time, urllib.request, urllib.error

url, key, home, manual = sys.argv[1:5]
base = url.rstrip("/")
root = base[:-3] if base.endswith("/v1") else base

def get(u):
    req = urllib.request.Request(u, headers={"Authorization": f"Bearer {key}", "User-Agent": "octopus-kaggle-fix"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

n_ctx = int(manual) if manual else None
if not n_ctx:
    for u in (root + "/props", base + "/props"):
        try:
            j = get(u)
            n_ctx = int((j.get("default_generation_settings") or {}).get("n_ctx") or j.get("n_ctx") or 0) or None
            if n_ctx:
                print(f"Máy chủ báo ngữ cảnh: {n_ctx} token ({u})")
                break
        except urllib.error.HTTPError as e:
            if e.code == 401:
                sys.exit("✕ Sai API key (401).")
        except Exception as e:
            print(f"  không đọc được {u}: {type(e).__name__}")
if not n_ctx:
    sys.exit("✕ Không lấy được ngữ cảnh từ máy chủ. Chạy lại kèm số token, vd: bash octopus-kaggle-fix.sh URL KEY 131072")

window = int(n_ctx * 0.85)          # Octopus/Codex tự nén ở ~90% của window → còn ~23% đệm cho lượt mới + bản tóm tắt
files = glob.glob(os.path.join(home, "registry/interface/world_provider_custom/interface.json"))
if not files:
    sys.exit(f"✕ Không thấy {home}/registry/interface/world_provider_custom/interface.json — đặt OCTOPUS_HOME nếu Home ở chỗ khác.")

def patch(obj, out):
    if isinstance(obj, dict):
        if "slug" in obj and "context_window" in obj:
            out.append((obj.get("slug"), obj["context_window"]))
            obj["context_window"] = window
            obj["effective_context_window_percent"] = 95
        for v in obj.values():
            patch(v, out)
    elif isinstance(obj, list):
        for v in obj:
            patch(v, out)

for f in files:
    data = json.load(open(f, encoding="utf-8"))
    changed = []
    patch(data, changed)
    if not changed:
        print("  (không có model_catalog trong", f, ")")
        continue
    if not glob.glob(f + ".bak-*"):
        shutil.copy2(f, f + ".bak-" + time.strftime("%Y%m%d-%H%M%S"))
    tmp = f + ".tmp"
    with open(tmp, "w", encoding="utf-8") as o:
        json.dump(data, o, ensure_ascii=False, indent=2)
        o.write("\n")
    os.replace(tmp, f)
    for slug, old in changed:
        print(f"✓ {slug}: context_window {old} → {window}  ({f})")
print(f"\nOctopus sẽ tự nén lịch sử khi chạm ~{int(window * 0.9)} token (máy chủ cho tối đa {n_ctx}).")
PY

if command -v octopus >/dev/null 2>&1; then
  echo "Khởi động lại Octopus…"
  octopus --home "$HOME_DIR" restart || echo "→ Hãy tự khởi động lại Octopus (octopus restart hoặc mở lại app)."
else
  echo "→ Khởi động lại Octopus để áp dụng (./octopus restart trong thư mục Octopus, hoặc mở lại app)."
fi
echo "Lưu ý: 'octopus packages check' sẽ báo file này 'modified' — đó là thay đổi có chủ đích; chạy lại script sau mỗi lần cập nhật."
