# 🐙 Octopus — agent AI trên Android với Linux tích hợp

Octopus là app chat kiểu **ứng dụng Claude**, chạy agent ngay trên điện thoại. Có ba điểm chính:

- **Agent chạy trong app.** App gọi thẳng mô hình (Claude, OpenAI, Gemini, OpenRouter, DeepSeek, Groq, Ollama…)
  và hiện câu trả lời dần theo thời gian thực.
- **Linux tích hợp, không cần Termux.** App kèm sẵn `proot` (bản build Android của Termux, đóng gói thành `lib*.so`).
  Ở lần đầu, app tải **Alpine Linux** (khoảng 3–4 MB, kiểm tra SHA-256). Lệnh `bash` của agent chạy trong Linux này,
  cài phần mềm bằng `apk add python3 nodejs git…`, và bộ nhớ máy được gắn vào `/sdcard` nếu bạn cho phép.
  App có sẵn màn **Terminal** để bạn tự gõ lệnh.
- **Trình duyệt tích hợp**, giống ngăn trình duyệt của Claude. Agent mở trang, đọc, bấm, nhập liệu và chụp màn hình,
  và bạn nhìn thấy mọi thao tác.

```
┌───────────────────── App Octopus ─────────────────────┐
│ Đoạn chat kiểu Claude ── agent.js ──HTTPS stream──────┼──► Claude / OpenAI-compatible
│   bash · read/write/edit_file · list_dir              │
│        └─► LinuxEnv: proot (lib/<abi>/libproot.so)     │
│              └─► Alpine Linux rootfs (files/linux)     │   apk add python3 nodejs git…
│   browser_* ──► trình duyệt tích hợp (ngăn dưới)       │
│   web_search · web_fetch ──► HTTP gốc                  │
└────────────────────────────────────────────────────────┘
```

**Vì sao targetSdk = 28?** Từ Android 10, app có targetSdk ≥ 29 không được chạy file thực thi mà nó tải về
vào thư mục dữ liệu riêng. Termux cũng giữ targetSdk 28 vì lý do này. App vẫn chạy được trên Android 8 đến 15
nếu cài ngoài cửa hàng.

## Quyền root (máy đã root)
- App tự phát hiện `su`, Magisk, KernelSU hoặc APatch. Vào **Cài đặt › Quyền root**, bấm **Kiểm tra & xin quyền root**,
  rồi cho phép trong hộp thoại của trình quản lý root.
- Agent có công cụ `android_shell`, chạy lệnh trong shell **Android thật** (`pm`, `am`, `cmd`, `settings`, `dumpsys`,
  `input`, `screencap`…). Với `root=true`, lệnh chạy qua `su`, có toàn quyền với `/system`, `/data`, dữ liệu của
  các app khác và cài đặt hệ thống.
- Mỗi lệnh root hiện thẻ cảnh báo đỏ để bạn xác nhận. Có thể tắt bước này trong cài đặt, nhưng không khuyến khích.
- Terminal trong app có ba chế độ: **Linux** (Alpine), **Android** (shell máy, quyền của app), **Root** (`#`).

## Máy chủ model trên Kaggle (`kaggle/`)
- `octopus-si-os.ipynb` chạy llama-server (Qwen3-Next-80B) trên Kaggle với ngữ cảnh **262144** token (KV q8_0),
  tự lùi mức nếu thiếu bộ nhớ. In đầy đủ **Base URL + API key**, tự đọc hostname của Cloudflare named tunnel.
- `keepalive_proxy.py` đứng trước llama-server và làm ba việc:
  - giữ nhịp để Cloudflare không cắt kết nối;
  - **tự lược các lượt cũ khi tràn ngữ cảnh**, giữ cặp tool call ↔ kết quả và giữ tiền tố ổn định để prompt cache vẫn dùng được;
  - trả đúng mã HTTP 400 để client không "Reconnecting… 5/5". Test: `python3 kaggle/test_proxy.py`.
- `octopus-kaggle-fix.sh` (Ubuntu) đặt `context_window` của *Custom model* trong Octopus SI-OS theo ngữ cảnh thật
  của máy chủ. Mặc định là 400000 nên Octopus không bao giờ tự nén lịch sử.
- Octopus Mobile tự hỏi `/props` để biết ngữ cảnh, tự lược lịch sử và thử lại khi máy chủ báo tràn,
  và thử lại khi gặp 429 hoặc 5xx. Chỉnh tay được ở **Cài đặt › Ngữ cảnh tối đa**.

## Tính năng
- Ngăn kéo lịch sử chat, tìm kiếm, đổi tên và xoá chat. Chat được lưu trên máy.
- Chọn mô hình ngay ở ô soạn tin: **Opus 5.5 / Sonnet 5.5 / Haiku 5.5**, hoặc mô hình của provider khác.
- Công cụ hiện thành các dòng thu gọn, bấm vào để xem output terminal, diff, kết quả tìm kiếm.
- **Xin phép** trước khi chạy lệnh hoặc sửa file, với ba lựa chọn: *Cho phép*, *Luôn cho phép trong đoạn chat*, *Từ chối*.
  Có thể tắt để agent tự chạy mọi thứ.
- Nút dừng ■ giữ lại phần câu trả lời đã viết. Có nút sao chép và thử lại.
- Gõ `!lệnh` để chạy thẳng trong Linux mà không qua AI. Thư mục hiện tại được giữ giữa các lệnh.
- Màn hình luôn sáng khi đang mở app. Có thể tắt trong Cài đặt.
- Giao diện sáng/tối kiểu Claude, chữ có chân cho câu trả lời. Có nói bằng giọng và đọc to câu trả lời.
- Hướng dẫn tuỳ chỉnh và tên của bạn được đưa vào system prompt.
- Chia sẻ link hoặc văn bản từ app khác sang Octopus.

## Thiết lập trên điện thoại
1. Cài APK rồi mở app, bấm **Cài Linux (≈10 MB)**. App tải Alpine Linux và cài thêm bash, coreutils, curl.
2. Vào **Cài đặt › Mô hình AI**, nhập API key.
3. Nếu muốn agent đọc được Download, Ảnh…, vào **Cài đặt › Linux tích hợp › Truy cập bộ nhớ máy**.

## Build
- **GitHub Actions** (`.github/workflows/build.yml`): kiểm tra cú pháp JS, chạy test E2E, tải proot, build APK,
  rồi tạo Release kèm APK. Sau đó CI **chạy APK trên máy ảo Android 14** để tự kiểm tra Linux tích hợp:
  cài Alpine, chạy lệnh, timeout, mạng, cài python3.
- **Termux:** chạy `pkg install -y openjdk-17 aapt aapt2 apksigner d8 python zstd`, rồi `bash build.sh`.
  Script tự tải proot.
- **PC có Android SDK:** chạy `ANDROID_HOME=~/Android/Sdk bash build.sh`.

Dự án không cần Gradle hay thư viện ngoài.

## Kiểm thử
`python3 tests/e2e_ui.py` chạy giao diện thật trong Chromium với một máy chủ mô hình giả (SSE kiểu Anthropic và OpenAI).
Phần "Linux" trong test là **bash thật**, nhận đúng script, tham số và stdin mà `LinuxEnv` truyền cho proot.
Còn `tests/emulator_selftest.sh` chạy APK thật trên máy ảo Android.
Test kiểm tra: stream, xin phép, giữ thư mục hiện tại, edit_file, tìm kiếm, trình duyệt, nút dừng, `!lệnh`,
lưu đoạn chat, và provider OpenAI-compatible.

## Mã nguồn
| Thành phần | File |
|---|---|
| Agent loop, provider, công cụ | `app/src/main/assets/ui/agent.js` |
| Giao diện | `app/src/main/assets/ui/{index.html,app.css,app.js}` |
| Cầu nối Android | `native.js`, `JsBridge.java` |
| Linux tích hợp | `LinuxEnv.java` (tải và giải nén rootfs, chạy proot), `KeepAliveService.java`, `SelfTest.java`, `tools/fetch_proot.py` |
| Trình duyệt | `BrowserPane.java`, `BrowserController.java`, `assets/browser/oc_agent.js` |
| HTTP stream, lưu trữ | `NativeHttp.java`, `Store.java` |
| Shell Android, root | `RootShell.java`, `ProcRunner.java` |

proot (GPL-2.0, [termux/proot](https://github.com/termux/proot)) và talloc (LGPL-3.0) được đóng gói nguyên bản
từ kho gói Termux. Alpine Linux được tải trực tiếp từ alpinelinux.org.

Lấy cảm hứng từ [Octopus SI-OS](https://github.com/miuuyy/Octopus-SI-OS) (MIT).
