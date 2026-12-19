"""E2E: chạy giao diện thật trong Chromium (viewport điện thoại), giả lập window.Native.
- Mô hình: máy chủ SSE giả (Anthropic /v1/messages và OpenAI /chat/completions) với kịch bản định sẵn.
- Linux tích hợp: lệnh được chạy THẬT bằng bash (bash -c script octopus args…, stdin) giống hệt cách LinuxEnv gọi proot.
Chạy:  python3 tests/e2e_ui.py   (cần: pip install playwright; playwright install chromium hoặc có Chrome)"""
import json, os, subprocess, sys, tempfile, threading, time
from functools import partial
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
SHOTS = os.environ.get("SHOTS", "/tmp/octopus-shots")
os.makedirs(SHOTS, exist_ok=True)
HOME = tempfile.mkdtemp(prefix="termux-home-")
GEMSIG = []
MOCK = 18901
fails = 0


def check(cond, msg):
    global fails
    print(("  ✓ " if cond else "  ✗ FAIL: ") + msg, flush=True)
    if not cond:
        fails += 1


def wait_idle(pg, timeout=20000):
    # chờ agent chạy xong hẳn (kể cả lượt tự-kiểm-tra chạy ngầm) trước khi lấy mẫu REQS
    pg.wait_for_function("Object.keys(runs).length === 0", timeout=timeout)


# ───────────── kịch bản mô hình ─────────────
def a_text(i, text, parts=3):
    step = max(1, len(text) // parts)
    ev = [{"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}}]
    ev += [{"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": text[k:k + step]}} for k in range(0, len(text), step)]
    return ev + [{"type": "content_block_stop", "index": i}]


def a_tool(i, tid, name, inp):
    js = json.dumps(inp, ensure_ascii=False); h = len(js) // 2
    return [{"type": "content_block_start", "index": i, "content_block": {"type": "tool_use", "id": tid, "name": name, "input": {}}},
            {"type": "content_block_delta", "index": i, "delta": {"type": "input_json_delta", "partial_json": js[:h]}},
            {"type": "content_block_delta", "index": i, "delta": {"type": "input_json_delta", "partial_json": js[h:]}},
            {"type": "content_block_stop", "index": i}]


def a_msg(blocks, stop):
    ev = [{"type": "message_start", "message": {"id": "m", "role": "assistant", "content": [], "usage": {"input_tokens": 10, "output_tokens": 1}}}]
    for b in blocks:
        ev += b
    return ev + [{"type": "message_delta", "delta": {"stop_reason": stop}, "usage": {"output_tokens": 20}}, {"type": "message_stop"}]


ANTH = [
    a_msg([a_text(0, "Mình sẽ tạo thư mục và file thử nghiệm trong Termux."),
           a_tool(1, "t1", "bash", {"command": "mkdir -p proj && cd proj && echo 'xin chao' > a.txt && pwd"})], "tool_use"),
    a_msg([a_tool(0, "t2", "bash", {"command": "cat a.txt; pwd"})], "tool_use"),
    a_msg([a_tool(0, "t3", "edit_file", {"path": "a.txt", "old_str": "xin chao", "new_str": "xin chào Octopus"}),
           a_tool(1, "t4", "read_file", {"path": "a.txt"})], "tool_use"),
    a_msg([a_tool(0, "t5", "web_search", {"query": "tin công nghệ"}),
           a_tool(1, "t6", "browser_navigate", {"url": "example.com"}),
           a_tool(2, "t7", "browser_read", {})], "tool_use"),
    a_msg([a_text(0, "## Xong rồi 🎉\n\nĐã sửa file **a.txt**:\n\n| Bước | Kết quả |\n|---|---|\n| tạo | ok |\n| sửa | ok |\n\n```bash\ncat ~/proj/a.txt\n```\nNguồn: https://example.com", 6)], "end_turn"),
    # lượt chậm để thử nút dừng
    "SLOW",
    # lệnh root qua android_shell
    a_msg([a_text(0, "Kiểm tra bằng quyền root."), a_tool(1, "r1", "android_shell", {"command": "echo root-ok; id -u", "root": True})], "tool_use"),
    a_msg([a_text(0, "Đã chạy với quyền root ✓")], "end_turn"),
]
OAI_TOOL = [{"choices": [{"delta": {"role": "assistant", "tool_calls": [{"index": 0, "id": "c1", "type": "function", "function": {"name": "bash", "arguments": "{\"comm"}}]}}]},
            {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": "and\":\"echo openai-ok\"}"}}]}, "finish_reason": "tool_calls"}]}]
OAI_FINAL = [{"choices": [{"delta": {"content": "OpenAI: "}}]}, {"choices": [{"delta": {"content": "lệnh chạy xong ✓"}, "finish_reason": "stop"}]}]
# lượt 1: OpenAI thường · lượt 2: maxSteps=1 (dừng sau 1 bước) · lượt 3: không giới hạn
OAI = [OAI_TOOL, OAI_FINAL, OAI_TOOL, OAI_TOOL, OAI_FINAL]
REQS = []
FLAKY = {"n": 0}
SELFCHECK = []   # phản hồi kịch bản cho lượt tự-kiểm-tra (rỗng → trả "Đã xong.")
SMALL_CTX = 4096   # "token" = ký tự / 4 (giống llama-server với ngữ cảnh nhỏ)


class Mock(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")

    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.send_header("Content-Length", "0"); self.end_headers()

    def reply(self, code, body, ctype="application/json"):
        b = body.encode() if isinstance(body, str) else body
        self.send_response(code); self.cors(); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def sse(self, events, delay=0.02):
        self.send_response(200); self.cors(); self.send_header("Content-Type", "text/event-stream"); self.send_header("Connection", "close"); self.end_headers()
        try:
            for e in events:
                data = e if isinstance(e, str) else json.dumps(e, ensure_ascii=False)
                name = f"event: {e['type']}\n" if isinstance(e, dict) and "type" in e else ""
                self.wfile.write(f"{name}data: {data}\n\n".encode()); self.wfile.flush(); time.sleep(delay)
        except (BrokenPipeError, ConnectionResetError):
            pass
        self.close_connection = True

    def do_GET(self):
        if self.path == "/small/props":
            return self.reply(200, json.dumps({"default_generation_settings": {"n_ctx": SMALL_CTX}}))
        if self.path.startswith("/ddg"):
            html = "".join(f'<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnews{k}.example.com%2F">Tin số {k}</a><a class="result__snippet">Tóm tắt {k}</a></div>' for k in range(1, 4))
            return self.reply(200, f"<html><body>{html}</body></html>", "text/html; charset=utf-8")
        self.reply(404, "{}")

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.path in ("/exec", "/android"):
            if "uiautomator" in body["script"]:
                xml = ('<?xml version="1.0"?><hierarchy>'
                       '<node bounds="[0,0][1080,200]" text="" class="android.widget.FrameLayout" clickable="false"/>'
                       '<node bounds="[40,300][1040,380]" text="Bạn đang nghĩ gì?" resource-id="com.app:id/status" class="android.widget.EditText" clickable="true"/>'
                       '<node bounds="[800,900][1040,1000]" text="Đăng" resource-id="com.app:id/post" class="android.widget.Button" clickable="true"/>'
                       '</hierarchy>')
                return self.reply(200, json.dumps({"stdout": xml, "stderr": "", "exitCode": 0, "timedOut": False, "truncated": False, "cancelled": False}))
            args = ["bash", "-c", body["script"], "octopus"] + body["args"]
            env = dict(os.environ, HOME=HOME, OCTO_SH="bash")
            wd = body.get("cwd") if os.path.isdir(body.get("cwd") or "") and os.access(body.get("cwd"), os.X_OK | os.W_OK) else HOME
            stdin = body.get("stdin")
            try:
                p = subprocess.run(args, cwd=wd, env=env, capture_output=True, timeout=body.get("timeout") or 60,
                                   input=stdin.encode() if stdin is not None else b"")
                out = {"stdout": p.stdout.decode(), "stderr": p.stderr.decode(), "exitCode": p.returncode, "timedOut": False, "truncated": False, "cancelled": False}
            except subprocess.TimeoutExpired:
                out = {"stdout": "", "stderr": "", "exitCode": 124, "timedOut": True, "truncated": False, "cancelled": False}
            return self.reply(200, json.dumps(out))
        REQS.append((self.path, body, {k.lower(): v for k, v in self.headers.items()}))
        # lượt TÓM TẮT (nén lịch sử): nhận diện qua system prompt, trả tóm tắt canned, KHÔNG rút kịch bản / không áp luật tràn
        if "bộ nén ngữ cảnh" in json.dumps(body, ensure_ascii=False) or "context compressor" in json.dumps(body, ensure_ascii=False):
            canned = "- Mục tiêu: nhiệm vụ nhiều bước\n- Đã làm: vài bước, có kết quả quan trọng"
            if self.path.endswith("/v1/messages"):
                return self.sse(a_msg([a_text(0, canned)], "end_turn"))
            return self.sse([{"choices": [{"delta": {"content": canned}, "finish_reason": "stop"}]}, "[DONE]"])
        # lượt tự-kiểm-tra (tin cuối chứa "[Tự kiểm tra]"): trả lời xác nhận, KHÔNG rút kịch bản
        selfcheck = "[Tự kiểm tra]" in json.dumps(body.get("messages", []), ensure_ascii=False) and \
            "[Tự kiểm tra]" in json.dumps(body["messages"][-1], ensure_ascii=False)
        if self.path.endswith("/v1/messages"):
            if selfcheck:
                return self.sse(SELFCHECK.pop(0) if SELFCHECK else a_msg([a_text(0, "Đã xong.")], "end_turn"))
            turn = ANTH.pop(0) if ANTH else a_msg([a_text(0, "Đã xong.")], "end_turn")
            if turn == "SLOW":
                # nội dung dài nhưng ĐA DẠNG (không lặp) để không kích hoạt bộ chống-lặp
                slow = "Đây là một câu trả lời rất dài đang được viết từng chữ một. " + " ".join(
                    f"Ý số {i}: nội dung khác nhau phần {i} để kéo dài câu trả lời mà không lặp lại đoạn nào." for i in range(14))
                return self.sse(a_msg([a_text(0, slow, 60)], "end_turn"), delay=0.15)
            return self.sse(turn)
        if self.path.startswith("/gemsig/"):
            # giống Gemini: lệnh gọi công cụ ĐẦU của mỗi lượt trợ lý phải kèm extra_content.google.thought_signature
            for i, m in enumerate(body.get("messages", [])):
                tcs = m.get("tool_calls") or []
                if m.get("role") == "assistant" and tcs and not ((tcs[0].get("extra_content") or {}).get("google") or {}).get("thought_signature"):
                    return self.reply(400, json.dumps([{"error": {"code": 400, "message": f"Function call is missing a thought_signature in functionCall parts. function call `default_api:{tcs[0]['function']['name']}`, position {i}.", "status": "INVALID_ARGUMENT"}}]))
            GEMSIG.append([((tc.get("extra_content") or {}).get("google") or {}).get("thought_signature") for m in body.get("messages", []) if m.get("role") == "assistant" for tc in (m.get("tool_calls") or [])])
            if not any(m.get("role") == "tool" for m in body.get("messages", [])):
                return self.sse([{"choices": [{"delta": {"role": "assistant", "tool_calls": [{"index": 0, "id": "g1", "type": "function", "function": {"name": "plan_write", "arguments": "{\"steps\":[\"a\"]}"}, "extra_content": {"google": {"thought_signature": "SIG-REAL-1"}}}]}}]},
                                 {"choices": [{"delta": {"tool_calls": [{"index": 1, "id": "g2", "type": "function", "function": {"name": "web_search", "arguments": "{}"}}]}, "finish_reason": "tool_calls"}]}, "[DONE]"])
            return self.sse([{"choices": [{"delta": {"content": "OK"}, "finish_reason": "stop"}]}, "[DONE]"])
        if self.path.startswith("/daily/"):
            return self.reply(429, json.dumps([{"error": {"code": 429, "message": "You exceeded your current quota.", "status": "RESOURCE_EXHAUSTED", "details": [{"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaMetric": "generativelanguage.googleapis.com/generate_content_free_tier_requests", "quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}]))
        if self.path.startswith("/quota/"):
            return self.reply(429, json.dumps([{"error": {"code": 429, "message": "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.", "status": "RESOURCE_EXHAUSTED"}}]))
        if self.path.startswith("/oaquota/"):
            return self.reply(429, json.dumps({"error": {"message": "You exceeded your current quota, please check your plan and billing details.", "type": "insufficient_quota", "code": "insufficient_quota"}}))
        if self.path.startswith("/minute/"):
            return self.reply(429, json.dumps([{"error": {"code": 429, "message": "You exceeded your current quota.", "status": "RESOURCE_EXHAUSTED", "details": [{"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaId": "GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}]}, {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "90s"}]}}]))
        if self.path.startswith("/hang/"):   # trả header 200 rồi im lặng (giống API treo)
            self.send_response(200); self.cors(); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
            try:
                self.wfile.flush(); time.sleep(12)
            except Exception:
                pass
            return
        if self.path.startswith("/badkey/"):
            return self.reply(401, json.dumps({"error": {"message": "API key not valid. Please pass a valid API key.", "code": 401}}))
        if self.path.startswith("/down/"):
            return self.reply(503, json.dumps({"error": {"message": "quota exhausted", "code": 503}}))
        if self.path.startswith(("/srvA/", "/srvB/", "/srvC/")):
            seg = self.path.split("/")[1]
            if "plain_tools_marker" in json.dumps(body, ensure_ascii=False):
                pass
            return self.sse([{"choices": [{"delta": {"content": "from " + seg}, "finish_reason": "stop"}]}, "[DONE]"])
        if self.path.startswith("/gemstrict/"):
            # giống Gemini OpenAI-compat: từ chối tham số lạ bằng 400 dạng mảng JSON
            bad = next((k for k in ("frequency_penalty", "presence_penalty") if k in body), None)
            if bad:
                return self.reply(400, json.dumps([{"error": {"code": 400, "message": f"Invalid JSON payload received. Unknown name \"{bad}\": Cannot find field.", "status": "INVALID_ARGUMENT"}}]))
            return self.sse([{"choices": [{"delta": {"content": "OK"}, "finish_reason": "stop"}]}, "[DONE]"])
        if self.path.startswith(("/small/", "/noprops/", "/flaky/")):
            toks = len(json.dumps(body["messages"], ensure_ascii=False)) // 4
            if self.path.startswith("/flaky/") and FLAKY["n"] == 0:
                FLAKY["n"] += 1
                return self.reply(429, json.dumps({"error": {"message": "rate limited", "code": 429}}))
            if toks > SMALL_CTX:
                err = {"code": 400, "message": f"request ({toks} tokens) exceeds the available context size ({SMALL_CTX} tokens), try increasing it",
                       "type": "exceed_context_size_error", "n_prompt_tokens": toks, "n_ctx": SMALL_CTX}
                self.send_response(200); self.cors(); self.send_header("Content-Type", "text/event-stream"); self.send_header("Connection", "close"); self.end_headers()
                self.wfile.write(("error: " + json.dumps(err) + "\n\n").encode()); self.wfile.flush(); self.close_connection = True
                return
            return self.sse([{"choices": [{"delta": {"content": f"Vừa ngữ cảnh ✓ ({toks} token)"}, "finish_reason": "stop"}]}, "[DONE]"])
        if self.path.endswith("/chat/completions"):
            if selfcheck:
                return self.sse([{"choices": [{"delta": {"content": "Đã xong."}, "finish_reason": "stop"}]}, "[DONE]"])
            frames = OAI.pop(0) if OAI else [{"choices": [{"delta": {"content": "Đã xong."}, "finish_reason": "stop"}]}]
            return self.sse(frames + ["[DONE]"])
        self.reply(404, "{}")


ThreadingHTTPServer.daemon_threads = True
threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", MOCK), Mock).serve_forever, daemon=True).start()
threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", MOCK + 1), partial(SimpleHTTPRequestHandler, directory=ROOT)).serve_forever, daemon=True).start()

NATIVE = """
(() => {
const M = 'http://127.0.0.1:%(mock)d', HOME = %(home)s;
const fix = u => u.replace('https://api.anthropic.com', M).replace(/^https:\\/\\/html\\.duckduckgo\\.com\\/html\\//, M + '/ddg');
const store = {}; window.__store = store; window.__calls = [];
window.Native = {
  http(id, m, url, h, b) { fetch(fix(url), {method: m, headers: JSON.parse(h || '{}'), body: b || undefined}).then(async r => __native.http(id, r.status, await r.text(), {url, contentType: r.headers.get('content-type')})).catch(e => __native.http(id, 0, String(e), {})); },
  httpStream(id, m, url, h, b) {
    const ac = new AbortController(); (window.__ac = window.__ac || {})[id] = ac;
    fetch(fix(url), {method: m, headers: JSON.parse(h || '{}'), body: b, signal: ac.signal}).then(async r => {
      if (r.status >= 400) return __native.end(id, r.status, await r.text());
      const rd = r.body.getReader(), dec = new TextDecoder();
      for (;;) { const {value, done} = await rd.read(); if (done) break; __native.chunk(id, dec.decode(value, {stream: true})); }
      __native.end(id, 200, '');
    }).catch(e => __native.end(id, ac.signal.aborted ? -1 : 0, String(e)));
  },
  httpCancel(id) { const a = window.__ac[id]; if (a) a.abort(); },
  linuxStatus() { return JSON.stringify({installed: window.__lxInstalled, installing: false, proot: true, abi: 'arm64-v8a', arch: 'aarch64', home: HOME, shell: '/bin/bash', release: '3.22.2', storage: true}); },
  linuxExec(id, script, args, cwd, timeout, stdin) { window.__calls.push(['exec', script, args]);
    fetch(M + '/exec', {method: 'POST', body: JSON.stringify({script, args: JSON.parse(args), cwd, timeout, stdin})}).then(r => r.json()).then(j => setTimeout(() => __native.exec(id, j), 30)); },
  linuxCancel() {}, linuxReset() {}, requestStorage() {},
  rootStatus() { return JSON.stringify({rooted: true, su: '/system/bin/su', manager: 'Magisk', granted: !!window.__rootGranted, info: 'uid=0(root) gid=0(root)'}); },
  rootRequest(id) { setTimeout(() => { window.__rootGranted = true; __native.root(id, {ok: true, output: 'uid=0(root) gid=0(root)'}); }, 200); },
  rootRevoke() { window.__rootGranted = false; }, keepScreen(on) { window.__keepScreen = on; },
  androidExec(id, script, args, cwd, timeout, stdin, root) { window.__calls.push(['android', script, root]);
    fetch(M + '/android', {method: 'POST', body: JSON.stringify({script, args: JSON.parse(args), cwd, timeout, stdin})}).then(r => r.json()).then(j => setTimeout(() => __native.exec(id, j), 30)); },
  linuxInstall() { let k = 0; const t = setInterval(() => { k += 25; __linuxProgress({stage: 'download', pct: k, msg: 'Đang tải Alpine Linux… ' + k + '%%'});
    if (k >= 100) { clearInterval(t); window.__lxInstalled = true; __linuxDone({ok: true}); } }, 150); },
  browserCmd(id, cmd, args) { window.__calls.push(['browser', cmd, args]);
    const res = cmd === 'read' ? {url: 'https://example.com/', title: 'Example Domain', text: 'Example Domain\\nThis domain is for use in examples.', truncated: false, elements: [{i: 0, tag: 'a', text: 'More information...', href: 'https://iana.org'}], scroll: {y: 0, height: 900}}
      : {url: 'https://example.com/', title: 'Example Domain'};
    setTimeout(() => __native.browser(id, {ok: true, result: res}), 50); },
  storeRead(n) { return n in store ? store[n] : null; }, storeWrite(n, t) { store[n] = t; return true; }, storeDelete(n) { delete store[n]; return true; }, storeList() { return '[]'; },
  storeAppend(n, t) { store[n] = (store[n] || '') + t; return true; }, storeTail(n, mb) { return (store[n] || '').slice(-mb); },
  notify(title, text) { window.__notif = (window.__notif || []); window.__notif.push([title, text]); },
  scheduleSync(json) { window.__sched = JSON.parse(json); return true; }, pendingScheduled() { return null; },
  overlay(show, status) { window.__ov = { show, status }; }, canOverlay() { return true; }, requestOverlay() {},
  info() { return JSON.stringify({device: 'Test Phone', android: '14', sdk: 34, version: '0.2.0', night: %(night)s}); },
  setTheme() {}, keepAwake() {}, copy(t) { window.__copied = t; }, toast() {}, browser(m) { window.__bm = m; }, browserOpen(u) { window.__opened = u; },
  browserState() { return '{"url":"about:blank"}'; }, termuxOpen() {}, termuxRequestPermission() {}, openExternal() {}, speak() {}, stopSpeaking() {}, listen() {}
};
window.confirm = () => true; window.prompt = (a, b) => b; window.__lxInstalled = %(installed)s;
})();
"""

with sync_playwright() as p:
    try:
        browser = p.chromium.launch()
    except Exception:
        browser = p.chromium.launch(channel="chrome")
    errors = []

    DIALOG = {"action": "dismiss", "msgs": []}   # xử lý hộp confirm() (vd xác nhận nút dừng)

    def _dlg(d):
        DIALOG["msgs"].append(d.message)
        (d.accept if DIALOG["action"] == "accept" else d.dismiss)()

    def page(night):
        pg = browser.new_page(viewport={"width": 392, "height": 830}, device_scale_factor=2, locale="vi-VN")
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        pg.on("dialog", _dlg)
        pg.add_init_script(NATIVE % {"mock": MOCK, "home": json.dumps(HOME), "night": "true" if night else "false", "installed": "false" if night is None else "true"})
        pg.goto(f"http://127.0.0.1:{MOCK + 1}/ui/index.html")
        pg.wait_for_timeout(500)
        # App mặc định prompt tiếng Việt; test kiểm tra nội dung prompt bản tiếng Anh → ép 'en' cho các assert ấy.
        pg.evaluate("settings.promptLang='en'; saveSettings()")
        return pg

    print("== Giao diện chào (sáng) + cài Linux tích hợp")
    pg = page(None)
    check(pg.locator(".hello h1").inner_text().startswith("Chào"), "lời chào hiển thị")
    check(pg.locator(".card", has_text="Kết nối mô hình AI").count() == 1, "nhắc nhập API key khi chưa có")
    check(pg.locator(".card", has_text="Cài Linux tích hợp").count() == 1, "nhắc cài Linux tích hợp khi chưa có")
    pg.screenshot(path=f"{SHOTS}/01_hello_light.png")
    pg.click("[data-lx=install]")
    pg.wait_for_selector(".lx-prog .bar i", timeout=3000)
    pg.wait_for_timeout(350)
    check("Đang tải Alpine" in pg.locator(".lx-prog").inner_text(), "thanh tiến độ cài Linux")
    pg.screenshot(path=f"{SHOTS}/01b_installing.png")
    pg.wait_for_timeout(900)
    check(pg.locator(".card", has_text="Cài Linux tích hợp").count() == 0, "cài xong → thẻ cài đặt biến mất")
    pg.close()

    print("== Đoạn chat Anthropic (stream + công cụ Linux thật)")
    pg = page(True)
    pg.evaluate("window.__pA = upsertProfile({provider:'anthropic', model:'claude-sonnet-5-5', key:'sk-ant-test'}, true).id; settings.name='Minh'; saveSettings(); render()")
    pg.screenshot(path=f"{SHOTS}/02_hello_dark.png")
    pg.fill("#input", "Tạo thư mục proj và file a.txt rồi sửa nội dung")
    pg.click("#btn-send")
    pg.wait_for_selector(".card.ask", timeout=15000)
    check("chạy lệnh này" in pg.locator(".card.ask").inner_text(), "hỏi quyền trước khi chạy bash")
    pg.screenshot(path=f"{SHOTS}/03_permission.png")
    pg.click("[data-ap=always]")
    pg.wait_for_selector(".card.ask:has-text('sửa file')", timeout=15000)
    check(True, "bash không hỏi lại (luôn cho phép) — edit_file vẫn hỏi")
    pg.click("[data-ap=once]")
    pg.wait_for_selector(".acts", timeout=20000)
    pg.wait_for_timeout(300)
    txt = pg.locator("#thread").inner_text()
    check("Xong rồi" in txt, "câu trả lời cuối được stream và hiển thị")
    check(pg.locator(".a table").count() == 1 and pg.locator(".cb").count() == 1, "markdown: bảng + khối code")
    with open(os.path.join(HOME, "work", "proj", "a.txt"), encoding="utf-8") as f:
        check(f.read() == "xin chào Octopus\n", "edit_file sửa file thật (ghi qua stdin)")
    bodies = [b for (path, b, h) in REQS if path.endswith("/v1/messages")]
    r2 = json.dumps(bodies[1]["messages"][-1], ensure_ascii=False)
    check(HOME + "/work/proj" in r2, "kết quả bash trả về mô hình (pwd)")
    r3 = json.dumps(bodies[2]["messages"][-1], ensure_ascii=False)
    check("xin chao" in r3 and r3.count(HOME + "/work/proj") >= 1, "thư mục hiện tại được giữ giữa các lệnh (cd proj)")
    r4 = json.dumps(bodies[3]["messages"][-1], ensure_ascii=False)
    check("xin chào Octopus" in r4 and "1\\t" in r4, "read_file trả nội dung có số dòng")
    r5 = json.dumps(bodies[4]["messages"][-1], ensure_ascii=False)
    check("news1.example.com" in r5 and "[0] <a> More information" in r5, "web_search + browser_read trả kết quả")
    check(REQS[0][2].get("x-api-key") == "sk-ant-test" and REQS[0][2].get("anthropic-version"), "header Anthropic đúng")
    check(bodies[0]["stream"] is True and any(t["name"] == "bash" for t in bodies[0]["tools"]), "gọi stream + khai báo công cụ")
    check("Minh" in bodies[0]["system"] and "Alpine" in bodies[0]["system"] and "/sdcard" in bodies[0]["system"], "system prompt có Linux tích hợp + /sdcard + tên người dùng")
    check(pg.locator(".tg .tr").count() == 7, f"7 dòng công cụ được hiển thị ({pg.locator('.tg .tr').count()})")
    pg.locator(".tr .trh").first.click()
    pg.wait_for_timeout(200)
    check("$ mkdir -p proj" in pg.locator(".tr.open .term").inner_text(), "mở rộng dòng công cụ → thấy terminal output")
    pg.evaluate("document.querySelector('#scroll').scrollTop=0")
    pg.screenshot(path=f"{SHOTS}/04_tools.png")
    pg.evaluate("document.querySelector('#scroll').scrollTop=1e9")
    pg.wait_for_timeout(150)
    pg.screenshot(path=f"{SHOTS}/05_answer.png")
    pg.click(".acts [data-act=copy]")
    check("Xong rồi" in (pg.evaluate("window.__copied") or ""), "nút sao chép câu trả lời")

    print("== Nút dừng khi đang stream")
    pg.fill("#input", "viết dài")
    pg.click("#btn-send")
    pg.wait_for_timeout(1500)
    check(pg.locator("#btn-send.stop").count() == 1, "đang chạy → nút gửi thành nút dừng")
    pg.screenshot(path=f"{SHOTS}/06_streaming.png")
    # bấm dừng → hiện hộp xác nhận TRONG APP (không phải popup hệ thống)
    pg.click("#btn-send")
    pg.wait_for_selector(".cfm-mask", timeout=3000)
    check("Dừng nhiệm vụ" in pg.locator(".cfm-msg").inner_text(), "bấm nút dừng hiện hộp xác nhận trong app (chống ấn nhầm)")
    # CHỌN HỦY → KHÔNG dừng
    pg.click("#cfm-cancel")
    pg.wait_for_timeout(300)
    check(pg.locator("#btn-send.stop").count() == 1 and pg.locator(".cfm-mask").count() == 0, "bấm Huỷ hộp thoại → chưa dừng (còn chạy), hộp đóng")
    # bấm dừng và ĐỒNG Ý → dừng thật
    pg.click("#btn-send")
    pg.wait_for_selector(".cfm-mask", timeout=3000)
    pg.click("#cfm-ok")
    pg.wait_for_timeout(800)
    check(pg.locator("#btn-send.stop").count() == 0 and pg.locator(".card.err").count() == 0, "xác nhận dừng → dừng sạch, không báo lỗi")
    check("rất dài đang được viết" in pg.locator("#thread").inner_text(), "giữ phần câu trả lời đã viết khi dừng")

    print("== Chạy lệnh trực tiếp (!)")
    pg.fill("#input", "!echo truc-tiep && ls")
    pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('.direct .term') && document.querySelector('.direct .term').innerText.includes('a.txt')", timeout=10000)
    check(True, "!lệnh chạy trong Linux không qua AI (giữ thư mục proj)")

    print("== Ngăn kéo + lưu trữ")
    pg.click("#btn-menu")
    pg.wait_for_timeout(350)
    check(pg.locator(".dr-i").count() == 1, "đoạn chat được lưu và liệt kê")
    pg.screenshot(path=f"{SHOTS}/07_drawer.png")
    pg.click("#dr-new")
    pg.wait_for_timeout(300)
    pg.click("#btn-menu"); pg.wait_for_timeout(300)
    pg.click(".dr-i[data-open]")
    pg.wait_for_timeout(300)
    check("Xong rồi" in pg.locator("#thread").inner_text(), "mở lại đoạn chat cũ từ bộ nhớ")

    print("== Provider OpenAI-compatible")
    pg.evaluate("window.__pC = upsertProfile({provider:'custom', name:'Máy chủ riêng', baseUrl:'http://127.0.0.1:%d/v1', model:'m', key:'k2'}, true).id; settings.permission='auto'; saveSettings(); chat=newChat(); render()" % MOCK)
    pg.fill("#input", "chạy echo")
    pg.click("#btn-send")
    pg.wait_for_selector(".acts", timeout=15000)
    check("lệnh chạy xong ✓" in pg.locator("#thread").inner_text(), "vòng lặp OpenAI stream + tool_calls hoàn tất")
    ob = [b for (path, b, h) in REQS if path.endswith("/chat/completions")]
    roles = [m["role"] for m in ob[1]["messages"]]
    check(roles[0] == "system" and roles[-2:] == ["assistant", "tool"] and "openai-ok" in ob[1]["messages"][-1]["content"], f"chuyển đổi tin nhắn OpenAI ({roles})")
    check([h for (path, b, h) in REQS if path.endswith('/chat/completions')][0].get("authorization") == "Bearer k2", "Bearer key")
    # công cụ lỗi (is_error) phải được báo rõ cho model kiểu OpenAI (vốn không có trường is_error)
    oai_err = pg.evaluate("""() => {
      const msgs = [{role:'assistant', content:[{type:'tool_use', id:'t1', name:'x', input:{}}]},
                    {role:'user', content:[{type:'tool_result', tool_use_id:'t1', content:'28 do', is_error:true}]}];
      const o = Agent.toOpenAI('sys', msgs);
      return o.find(m => m.role === 'tool').content;
    }""")
    check("CÔNG CỤ LỖI" in oai_err and "28 do" in oai_err, "toOpenAI báo rõ công cụ lỗi cho model")

    print("== Model lặp text vô hạn → KHÔNG tự dừng (vẫn tiếp tục/kết thúc bình thường)")
    sentence = "Gọi lệnh curl với thành phố HCM để kiểm tra kết nối và dữ liệu. "
    frames = [{"choices": [{"delta": {"content": sentence}}]} for _ in range(25)]
    frames.append({"choices": [{"delta": {}, "finish_reason": "stop"}]})
    OAI[0:0] = [frames]
    pg.evaluate("setActive(window.__pC); chat=newChat(); render()")
    pg.fill("#input", "thử lặp"); pg.click("#btn-send")
    wait_idle(pg)
    _t = pg.locator("#thread").inner_text()
    check("kẹt lặp" not in _t and "tự dừng" not in _t, "model lặp text vô hạn KHÔNG còn tự dừng/báo lỗi")
    lb = [b for (p_, b, h) in REQS if p_.endswith("/chat/completions")][-1]
    check(bool(lb.get("max_tokens")) and lb.get("frequency_penalty") is not None, "request OpenAI có max_tokens + frequency_penalty")

    print("== Máy chủ kiểu Gemini từ chối frequency_penalty → tự bỏ tham số và gửi lại")
    n0 = len(REQS)
    gr = pg.evaluate("""async () => { const msgs=[{role:'user',content:[{type:'text',text:'hi'}]}];
      const cfg={base:'http://127.0.0.1:%d/gemstrict/v1', model:'g', provider:'custom', wire:'openai', maxTokens:100};
      const r1 = await streamOpenAI(cfg,'S',msgs,[],()=>{},{}); const r2 = await streamOpenAI(cfg,'S',msgs,[],()=>{},{});
      return {t1: r1.blocks.map(b=>b.text).join(''), d1: r1.dropped||[], t2: r2.blocks.map(b=>b.text).join(''), d2: r2.dropped||[]}; }""" % MOCK)
    check(gr["t1"] == "OK" and sorted(gr["d1"]) == ["frequency_penalty", "presence_penalty"], "lỗi 400 Unknown name → tự bỏ đúng tham số rồi trả lời được")
    gq = [b for (p_, b, h) in REQS[n0:] if p_.startswith("/gemstrict/")]
    check(gr["t2"] == "OK" and gr["d2"] == [] and len(gq) == 4 and "frequency_penalty" not in gq[-1], "lần gọi sau nhớ đã bỏ (không gửi lại tham số, không thử lại)")
    n0 = len(REQS)
    gem = pg.evaluate("""async () => { const r = await streamOpenAI({base:'http://127.0.0.1:%d/gemstrict/v1beta/openai', model:'gemini', provider:'gemini', wire:'openai', maxTokens:100},'S',[{role:'user',content:[{type:'text',text:'hi'}]}],[],()=>{},{}); return (r.dropped||[]).length; }""" % MOCK)
    gq = [b for (p_, b, h) in REQS[n0:] if p_.startswith("/gemstrict/")]
    check(gem == 0 and len(gq) == 1 and "frequency_penalty" not in gq[0] and "presence_penalty" not in gq[0], "provider Gemini: không gửi frequency/presence_penalty ngay từ đầu")

    print("== Gemini: giữ thought_signature của lệnh gọi công cụ và gửi trả lại")
    gs = pg.evaluate("""async () => { const B='http://127.0.0.1:%d/gemsig/v1beta/openai';
      const cfg={base:B, model:'gemini-3.5-flash-lite', provider:'gemini', wire:'openai', maxTokens:100};
      const msgs=[{role:'user',content:[{type:'text',text:'tìm tin'}]}];
      const r1 = await streamOpenAI(cfg,'S',msgs,[],()=>{},{});
      const asst = JSON.parse(JSON.stringify({role:'assistant', content:r1.blocks}));   // như lưu ra đĩa rồi đọc lại
      const tr = {role:'user', content: asst.content.filter(b=>b.type==='tool_use').map(b=>({type:'tool_result', tool_use_id:b.id, content:'xong'}))};
      const r2 = await streamOpenAI(cfg,'S',[...msgs, asst, tr],[],()=>{},{});
      // lượt cũ do model KHÁC tạo (không có chữ ký) → Gemini vẫn nhận nhờ chữ ký giả
      const other = {role:'assistant', content:[{type:'tool_use', id:'o1', name:'plan_write', input:{}}]};
      const r3 = await streamOpenAI(cfg,'S',[msgs[0], other, {role:'user',content:[{type:'tool_result',tool_use_id:'o1',content:'ok'}]}],[],()=>{},{});
      // máy chủ KHÁC không nhận extra_content của Gemini
      const o = toOpenAI('S',[...msgs, asst, tr], false, {base:'https://api.openai.com/v1'});
      return {n1: r1.blocks.filter(b=>b.type==='tool_use').length, t2: r2.blocks.map(b=>b.text).join(''), t3: r3.blocks.map(b=>b.text).join(''),
              leak: JSON.stringify(o).includes('SIG-REAL-1') || JSON.stringify(o).includes('extra_content')}; }""" % MOCK)
    check(gs["n1"] == 2 and gs["t2"] == "OK", "lượt sau gửi lại đúng chữ ký Gemini → không còn lỗi 400 thiếu thought_signature")
    check(len(GEMSIG) >= 3 and GEMSIG[-2] == ["SIG-REAL-1", None], "chữ ký gửi lại NGUYÊN VĂN, chỉ ở lệnh gọi đầu (lệnh song song thứ 2 không kèm)")
    check(gs["t3"] == "OK" and GEMSIG[-1] == ["skip_thought_signature_validator"], "lịch sử do model khác tạo: dùng chữ ký giả Google cho phép")
    check(not gs["leak"], "không gửi extra_content của Gemini sang máy chủ khác")

    print("== Nhóm API: dự phòng khi lỗi và xoay vòng")
    ndown0 = sum(1 for (pp, b, h) in REQS if "/down/" in pp)
    grp = pg.evaluate("""async () => {
      SETTINGS = settings; const M='http://127.0.0.1:%d';
      const mk = (id, seg, name) => upsertProfile({id, name, provider:'custom', model:'m-'+seg, baseUrl:M+'/'+seg+'/v1', key:'k'});
      const keepActive = settings.activeProfile;
      mk('gpD','down','Down'); mk('gpA','srvA','A'); mk('gpB','srvB','B'); mk('gpC','srvC','C'); mk('gpK','badkey','Key hỏng'); mk('gpY','daily','Hết ngày'); mk('gpM','minute','Hết phút'); mk('gpQ','quota','Hết hạn mức'); mk('gpO','oaquota','OpenAI hết hạn mức');
      settings.activeProfile = keepActive;
      const g1 = upsertGroup({id:'gF', name:'Dự phòng', mode:'failover', members:['gpD','gpA','gpB']});
      const g2 = upsertGroup({id:'gR', name:'Xoay', mode:'roundrobin', members:['gpA','gpB','gpC']});
      const msgs=[{role:'user',content:[{type:'text',text:'hi'}]}];
      const call = async gid => { settings.activeProfile = gid; const c = apiCfg(settings); const r = await callModel(c,'S',msgs,[],()=>{},{}); return [r.servedBy, r.blocks.map(b=>b.text).join('')]; };
      const f = []; for (let i=0;i<4;i++) f.push(await call('gF'));
      const st1 = {fails: Object.assign({}, g1.fails), disabled: Object.keys(g1.disabled), cool: Object.keys(g1.cool||{})};
      const r = []; for (let i=0;i<4;i++) r.push(await call('gR'));
      // xoay vòng có API hỏng: lần gọi tới API hỏng thì chuyển sang API kế
      upsertGroup({id:'gR2', name:'Xoay2', mode:'roundrobin', members:['gpA','gpD','gpB']});
      const r2 = []; for (let i=0;i<3;i++) r2.push((await call('gR2'))[0]);
      // tất cả hỏng → báo lỗi rõ
      upsertGroup({id:'gX', name:'Hỏng', mode:'failover', members:['gpD','gpD2']});
      let allErr=''; try { await call('gX'); } catch(e) { allErr = e.message; }
      // lỗi sai key → tắt hẳn (đỏ)
      const gh = upsertGroup({id:'gH', name:'Key', mode:'failover', members:['gpK','gpA']});
      const h1 = (await call('gH'))[0];
      const hard = {disabled: Object.keys(gh.disabled), hardFlag: !!(gh.disabled.gpK||{}).hard, cool: Object.keys(gh.cool||{})};
      // hết lượt trong ngày → tắt hẳn; giới hạn theo phút → tạm nghỉ
      const gq = upsertGroup({id:'gQ', name:'Lượt', mode:'failover', members:['gpY','gpM','gpA']});
      const q1 = (await call('gQ'))[0];
      const quota = {by: q1, daily: !!(gq.disabled.gpY||{}).daily, minuteCool: !!(gq.cool||{}).gpM, minuteOff: !!gq.disabled.gpM};
      // "exceeded your current quota" không ghi theo phút (Gemini) và insufficient_quota (OpenAI) → tắt hẳn, lý do ngắn
      const gb = upsertGroup({id:'gB', name:'Hạn mức', mode:'failover', members:['gpQ','gpO','gpA']});
      const b1 = (await call('gB'))[0];
      const evs = (inspOf(chat).events||[]).filter(e => e.kind === 'api');
      const bill = {by: b1, q: !!gb.disabled.gpQ, o: !!(gb.disabled.gpO||{}).daily, cool: Object.keys(gb.cool||{}), short: (gb.cool.gpQ||{}).short, raw: /ai\.google\.dev/.test((gb.cool.gpQ||{}).reason||''),
        qlog: evs.some(e => /quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier/.test(e.detail || '')), nolog: evs.some(e => /không có quotaId/.test(e.detail || ''))};
      const coolSec = {down: Math.round((g1.cool.gpD.until - g1.cool.gpD.t)/1000), minute: Math.round((gq.cool.gpM.until - gq.cool.gpM.t)/1000)};
      // mọi API đang nghỉ → chờ API sớm nhất rồi gọi tiếp, không báo lỗi
      const gw = upsertGroup({id:'gWt', name:'Chờ', mode:'failover', members:['gpA']});
      gw.cool = {gpA: {until: Date.now() + 1500, reason: 'thử'}};
      const waits = []; const t0 = Date.now(); settings.activeProfile = 'gWt';
      const rw = await callModel(apiCfg(settings),'S',msgs,[],()=>{},{onWait: m => waits.push(m)});
      const wait = {ms: Date.now() - t0, by: rw.servedBy, msg: waits.find(m => m && m.startsWith('⏳')) || '', cleared: waits[waits.length-1] === null};
      settings.activeProfile = 'gF'; const cfg = apiCfg(settings);
      const ev = (inspOf(chat).events||[]).filter(e=>e.kind==='api').map(e=>e.text);
      return {f, st1, r, r2, allErr, ev, h1, hard, wait, quota, bill, coolSec, cfgGroup: cfg.group, cfgModel: cfg.model, active: (activeProfile(settings)||{}).id};
    }""" % MOCK)
    check([x[0] for x in grp["f"]] == ["A", "A", "A", "A"] and grp["f"][0][1] == "from srvA", "dự phòng: API đầu lỗi → dùng API kế (A) và trả lời được")
    check(grp["st1"]["disabled"] == [] and grp["st1"]["cool"] == ["gpD"], "lỗi tạm (503 quá tải): thử lại 1 lần vẫn lỗi → API tạm nghỉ, KHÔNG tắt hẳn")
    check(grp["h1"] == "A" and grp["hard"]["disabled"] == ["gpK"] and grp["hard"]["hardFlag"] and not grp["hard"]["cool"], "lỗi sai key (401): tắt hẳn API, dùng API kế")
    check(grp["quota"] == {"by": "A", "daily": True, "minuteCool": True, "minuteOff": False}, "hết lượt trong ngày (Gemini PerDay) → tắt hẳn; giới hạn theo phút → chỉ tạm nghỉ: " + str(grp["quota"]))
    check(grp["bill"] == {"by": "A", "q": False, "o": True, "cool": ["gpQ"], "short": "vượt hạn mức theo phút", "raw": True, "qlog": True, "nolog": True}, "\"exceeded your current quota\" không ghi theo ngày → chỉ tạm nghỉ; OpenAI insufficient_quota → tắt; quotaId gốc ghi vào Kiểm tra: " + str(grp["bill"]))
    check(grp["coolSec"] == {"down": 30, "minute": 90}, "tạm nghỉ mặc định 30 giây; máy chủ bảo chờ lâu hơn (retryDelay 90s) thì chờ theo máy chủ: " + str(grp["coolSec"]))
    check(grp["wait"]["by"] == "A" and grp["wait"]["ms"] >= 1000 and "đang tạm nghỉ" in grp["wait"]["msg"] and grp["wait"]["cleared"], f"mọi API đang nghỉ → chờ API sớm nhất ({grp['wait']['ms']} ms) rồi gọi tiếp, có dòng chờ trong chat")
    ndown = sum(1 for (pp, b, h) in REQS if "/down/" in pp) - ndown0
    check(ndown == 6, f"mỗi lần gặp API hỏng chỉ gọi 2 lần (1 lần + thử lại 1 lần) rồi tắt, ở cả hai chế độ: {ndown} lần cho 3 nhóm")
    check(any(t.startswith("↻") for t in grp["ev"]) and any(t.startswith("⏸") for t in grp["ev"]) and any("Đã TẮT" in t for t in grp["ev"]), "trang Kiểm tra ghi lần thử lại, lúc API tạm nghỉ và lúc tắt API")
    check([x[0] for x in grp["r"]] == ["A", "B", "C", "A"], "xoay vòng: mỗi lần gọi đổi sang API kế tiếp")
    check(grp["r2"][:2] == ["A", "B"], "xoay vòng gặp API hỏng → chuyển sang API kế")
    check("Mọi API trong nhóm" in grp["allErr"] or "không còn API nào bật" in grp["allErr"], "mọi API đều hỏng → báo lỗi rõ ràng: " + grp["allErr"][:80])
    check(grp["cfgGroup"] == "gF" and grp["cfgModel"] == "m-srvA" and grp["active"] == "gpA", "nhóm đang dùng: cấu hình theo API đầu tiên còn bật")

    print("== API treo: chuyển ngay sang API kế, nút Dừng vẫn dừng ngay")
    nh0 = sum(1 for (pp, b, h) in REQS if "/hang/" in pp)
    stall = pg.evaluate("""async () => {
      SETTINGS = settings; const M='http://127.0.0.1:%d', keep = settings.activeProfile;
      upsertProfile({id:'gpH', name:'Treo', provider:'custom', model:'m-hang', baseUrl:M+'/hang/v1', key:'k'});
      settings.activeProfile = keep;
      const g = upsertGroup({id:'gS', name:'Treo', mode:'failover', members:['gpH','gpA']});
      const msgs=[{role:'user',content:[{type:'text',text:'hi'}]}];
      settings._stallMs = 2500; settings.activeProfile = 'gS';
      const waits = []; const t0 = Date.now();
      const r = await callModel(apiCfg(settings),'S',msgs,[],()=>{},{onWait: m => waits.push(m)});
      const ms = Date.now() - t0;
      // bấm Dừng khi API đang treo: phải dừng ngay, không chờ hết giờ
      settings._stallMs = 60000; settings.activeProfile = 'gpH';
      const ctl = {}; let stopErr = null; const t1 = Date.now();
      const pr = streamOpenAI(apiCfg(settings),'S',msgs,[],()=>{},ctl).catch(e => { stopErr = e; });
      setTimeout(() => { ctl.stopped = true; ctl.cancel(); }, 600);
      await pr;
      const stopMs = Date.now() - t1;
      delete settings._stallMs; settings.activeProfile = keep;
      const ev = (inspOf(chat).events||[]).filter(e => e.kind === 'api').map(e => e.detail || '').join(' | ');
      return {by: r.servedBy, ms, cool: Object.keys(g.cool||{}), short: (g.cool.gpH||{}).short, msg: waits.find(m => m && m.startsWith('API 1')) || '',
        stopAborted: !!(stopErr && stopErr.aborted), stopMs, logged: /không phản hồi trong/.test(ev)};
    }""" % MOCK)
    nh = sum(1 for (pp, b, h) in REQS if "/hang/" in pp) - nh0
    check(stall["by"] == "A" and stall["ms"] < 12000, f"API treo → huỷ sau giới hạn chờ và chuyển sang API kế ({stall['ms']} ms)")
    check(stall["cool"] == ["gpH"] and stall["short"] == "không phản hồi (treo)", "API treo được cho tạm nghỉ, lý do ngắn 'không phản hồi (treo)': " + str(stall["short"]))
    check(nh == 2, f"API treo KHÔNG thử lại cùng API trong nhóm (1 lần ở nhóm + 1 lần ở bài thử Dừng): {nh}")
    check("đang thử API" not in stall["msg"], "khung chat KHÔNG hiện chữ 'đang thử API 2', vẫn chỉ 'Đang suy nghĩ…': " + stall["msg"][:80])
    check(stall["stopAborted"] and stall["stopMs"] < 5000, f"bấm Dừng khi API treo vẫn dừng ngay ({stall['stopMs']} ms)")
    check(stall["logged"], "trang Kiểm tra ghi lý do API treo")
    th = pg.evaluate("""(() => { runs[chat.id] = {live: null, toolsRunning: new Set(), approval: null, callT0: Date.now() - 65000}; render();
      const el = document.querySelector('#thread .thinking .tk-t'); const t = el ? el.textContent : ''; delete runs[chat.id]; render(); return t; })()""")
    check(th == "1:05", "'Đang suy nghĩ' hiện thời gian đã chờ: " + repr(th))
    tick = pg.evaluate("""(async () => { runs[chat.id] = {live: null, toolsRunning: new Set(), approval: null, callT0: Date.now() - 10000}; render();
      const el = document.querySelector('#thread .thinking .tk-t'); const t1 = el ? el.textContent : '';
      await new Promise(r => setTimeout(r, 2300)); const t2 = el ? el.textContent : ''; const bg = BG.running();
      delete runs[chat.id]; render(); return [t1, t2, bg]; })()""")
    check(tick[0] == "0:10" and tick[1] in ("0:11", "0:12", "0:13") and not tick[2], "đồng hồ 'Đang suy nghĩ' tự chạy mỗi giây khi không có lệnh nền: " + repr(tick))
    cfgst = pg.evaluate("""(() => { SETTINGS = settings; const g = upsertGroup({id:'gT', name:'Chờ', mode:'failover', members:['gpA']});
      const a = streamIdleMs({group:'gT'}); g.stallOff = true; const b = streamIdleMs({group:'gT'}); const h = readTimeoutHeader({group:'gT'})['X-Octo-Read-Timeout'];
      g.stallOff = false; g.stallSec = 600; const c = streamIdleMs({group:'gT'}); const d = streamIdleMs({model:'m'}); const e = readTimeoutHeader({model:'m'})['X-Octo-Read-Timeout'];
      deleteGroup('gT'); return [a, b, h, c, d, e]; })()""")
    check(cfgst == [180000, 0, "0", 600000, 0, "0"], "thời gian chờ chỉ cho nhóm API: mặc định 3 phút, tắt được, đổi được; API thường không có thời gian chờ: " + str(cfgst))
    check(pg.evaluate("(() => { openSettings(); const x = !!document.querySelector('#s-stall, #s-stallon'); closeAll(); return x; })()") == False, "Cài đặt chung không còn mục thời gian chờ API")
    ps = pg.evaluate("""(() => {
      const c = newChat(); c.plan = {title: 'T', steps: [{text: 'a', done: true}, {text: 'b', done: false}, {text: 'c', done: false}]};
      const lab = TOOLS.find(x => x.name === 'plan_step').label;
      return {lab0: lab({done: true}), lab1: lab({step: '3', done: true}), alias: planStepIndex({step_index: '2'}), none: planStepIndex({done: true})};
    })()""")
    check(ps == {"lab0": "bước ? ✓", "lab1": "bước 3 ✓", "alias": 2, "none": 0}, "plan_step: nhận step/step_index/chuỗi số, nhãn không còn 'undefined': " + str(ps))
    pg.evaluate("deleteGroup('gS'); deleteProfile('gpH')")
    pg.evaluate("chat=newChat(); render(); updateComposer()")
    check(pg.locator("#model-name").inner_text().startswith("⇄"), "ô chọn mô hình hiện tên nhóm")
    check(pg.locator("#model-name .gcnt.part").inner_text() == "2/3", "khung chat hiện số API dùng được trên tổng (2/3, màu vàng khi có API tắt)")
    pg.fill("#input", "chào nhóm"); pg.click("#btn-send"); wait_idle(pg)
    gm = pg.evaluate("(() => { const a = chat.messages.filter(m => m.role==='assistant'); return a.length ? a[a.length-1].model : ''; })()")
    gev = pg.evaluate("(inspOf(chat).events||[]).filter(e=>e.kind==='api').map(e=>e.text)")
    check(gm == "m-srvA" and any("trả lời bởi A" in t for t in gev), "agent chạy qua nhóm: tin ghi đúng model đã trả lời, trang Kiểm tra ghi API đã trả lời")
    check(pg.locator("#model-name .gnum").inner_text() == "2", "khung chat hiện số thứ tự API vừa trả lời (A là API số 2 trong nhóm)")
    check("trả lời bởi" not in pg.locator("#toast").inner_text(), "không còn thông báo nổi 'trả lời bởi'")
    pg.evaluate("openSettings('groups')"); pg.wait_for_timeout(300)
    check(pg.locator("#grp-list .grp-row[data-gid='gF'] .gm.cool").count() == 1 and "Tạm nghỉ, tự bật lại lúc" in pg.locator("#grp-list").inner_text(), "Cài đặt: API tạm nghỉ hiện màu vàng kèm giờ tự bật lại")
    check(pg.evaluate("(() => { const c = document.querySelector('#grp-list .grp-row[data-gid=\\'gH\\']'); return c.querySelectorAll('.gm.off').length === 1 && c.textContent.includes('Tắt vì lỗi cần bạn sửa'); })()"), "Cài đặt: API sai key hiện đỏ kèm lý do")
    gw = pg.evaluate("(() => { const c = document.querySelector('#grp-list .grp-row[data-gid=\\'gF\\']'), m = c.querySelector('.gm'); return [c.getBoundingClientRect().width, m.getBoundingClientRect().width]; })()")
    check(gw[1] > gw[0] * 0.85, f"hàng API trong nhóm rộng gần hết thẻ ({int(gw[1])}/{int(gw[0])} px)")
    gfold0 = pg.evaluate("document.querySelector('#grp-list .grp-row[data-gid=\\'gR\\']').classList.contains('fold')")
    pg.locator("#grp-list [data-gfold='gR']").click(); pg.wait_for_timeout(150)
    check(gfold0 and pg.locator("#grp-list .grp-row[data-gid='gR'] .gm").first.is_visible() and pg.evaluate("groups().find(g=>g.id==='gR').fold") is False, "nhóm không dùng thu gọn sẵn; chạm ⌄ để mở, nhớ trạng thái")
    pg.locator("#grp-list [data-gfold='gR']").click(); pg.wait_for_timeout(150)
    check(not pg.locator("#grp-list .grp-row[data-gid='gR'] .gm").first.is_visible() and pg.evaluate("settings.activeProfile") == "gF", "chạm ⌄ lần nữa để thu gọn, không đổi nhóm đang dùng")
    pg.screenshot(path=os.path.join(SHOTS, "api_groups.png"))
    pg.locator("#grp-list [data-gtog='gF|gpD']").click(); pg.wait_for_timeout(200)
    check(pg.evaluate("!!(groups().find(g=>g.id==='gF').disabled||{}).gpD") and "Bạn đã tắt API này" in pg.locator("#grp-list").inner_text(), "gạt công tắc → tắt tay API trong nhóm")
    pg.locator("#grp-list [data-gtog='gF|gpD']").click(); pg.wait_for_timeout(200)
    check(pg.evaluate("(() => { const g = groups().find(g=>g.id==='gF'); return !Object.keys(g.disabled||{}).length && !Object.keys(g.cool||{}).length; })()"), "gạt lại → API bật và hết tạm nghỉ")
    # xem nhanh trong bảng chọn mô hình: nhóm đang dùng mở sẵn, bật/tắt từng API mà bảng không đóng
    pg.evaluate("closeAll(); updateComposer()"); pg.click("#btn-model"); pg.wait_for_timeout(300)
    check(pg.locator("#sheet .gq.open[data-gq='gF'] .gm").count() == 3 and "3/3" in pg.locator("#sheet .gq[data-gq='gF'] .gq-c").inner_text(), "bảng chọn mô hình: nhóm đang dùng mở sẵn danh sách API (3/3)")
    pg.locator("#sheet [data-keep='t:gF|gpA']").click(); pg.wait_for_timeout(200)
    check(pg.evaluate("document.querySelector('#sheet').classList.contains('on')") and "2/3" in pg.locator("#sheet .gq[data-gq='gF'] .gq-c").inner_text() and pg.locator("#model-name .gcnt").inner_text() == "2/3", "tắt nhanh một API: bảng vẫn mở, số API cập nhật cả ở khung chat")
    pg.locator("#sheet [data-keep='x:gR']").click(); pg.wait_for_timeout(150)
    check(pg.locator("#sheet .gq.open[data-gq='gR']").count() == 1, "chạm ⌄ để mở xem nhanh nhóm khác")
    pg.screenshot(path=os.path.join(SHOTS, "api_group_quick.png"))
    pg.locator("#sheet [data-keep='t:gF|gpA']").click(); pg.wait_for_timeout(200)
    check(pg.locator("#model-name .gcnt.ok").inner_text() == "3/3", "bật lại → khung chat hiện 3/3")
    # nhóm API nằm trên mô hình đã lưu; danh sách mô hình đã lưu gập / mở được và nhớ trạng thái
    check(pg.evaluate("(() => { const g = document.querySelector('#sheet .gq'), f = document.querySelector('#sheet .pfq'); return !!(g && f && (g.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING)); })()"), "bảng chọn mô hình: nhóm API ở trên mô hình đã lưu")
    pg.locator("#sheet [data-keep='pf:fold']").click(); pg.wait_for_timeout(150)
    check(pg.evaluate("document.querySelector('#sheet').classList.contains('on') && !document.querySelector('#sheet .pfq').classList.contains('open') && settings.pickerPfFold === true"), "gập mô hình đã lưu: bảng vẫn mở, nhớ trạng thái")
    pg.evaluate("closeAll()"); pg.click("#btn-model"); pg.wait_for_timeout(300)
    check(pg.locator("#sheet .pfq.open").count() == 0, "mở lại bảng: mô hình đã lưu vẫn gập")
    pg.locator("#sheet [data-keep='pf:fold']").click(); pg.wait_for_timeout(150)
    check(pg.locator("#sheet .pfq.open").count() == 1 and pg.evaluate("settings.pickerPfFold") is False, "mở lại danh sách mô hình đã lưu")
    pg.evaluate("closeAll()")
    # bảng sửa nhóm: mỗi API một hàng, chạm để chọn, ↑↓ đổi thứ tự, đổi chế độ bằng nút gạt
    pg.set_viewport_size({"width": 380, "height": 830})
    pg.evaluate("closeAll(); editGroup('gF')"); pg.wait_for_timeout(350)
    nprof = pg.evaluate("profiles().length")
    check(pg.locator("#gf-mem .gfr").count() == nprof and pg.locator("#gf-mem .gfr.on").count() == 3, "bảng sửa nhóm: mỗi mô hình một hàng, đã chọn sẵn 3 API")
    boxes = pg.evaluate("[...document.querySelectorAll('#gf-mem .gfr')].map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width), e.querySelector('.gfr-t b').getBoundingClientRect().height]; })")
    check(len({b[0] for b in boxes}) == 1 and len({b[1] for b in boxes}) == 1 and all(b[2] < 24 for b in boxes), "các hàng thẳng cột, cùng bề rộng, tên một dòng (màn 380)")
    pg.screenshot(path=os.path.join(SHOTS, "api_group_editor.png"))
    pg.locator("#gf-mem [data-gup='gpB']").click(); pg.wait_for_timeout(100)
    pg.locator("#gf-mode [data-gm='roundrobin']").click()
    pg.locator("#gf-mem [data-gp='gpC']").click(); pg.wait_for_timeout(100)
    check(pg.locator("#gf-count").inner_text().startswith("4"), "chạm hàng để thêm API, đếm số đã chọn")
    check(pg.locator("#gf-cool").input_value() == "30", "bảng sửa nhóm: thời gian tạm nghỉ mặc định 30 giây")
    check(pg.locator("#gf-stall").input_value() == "180" and pg.locator("#gf-stallon.on").count() == 1, "bảng sửa nhóm: thời gian chờ API mặc định 180 giây, đang bật")
    pg.fill("#gf-stall", "240")
    pg.fill("#gf-cool", "45")
    pg.locator("#gf-save").click(); pg.wait_for_timeout(200)
    gsv = pg.evaluate("(() => { const g = groups().find(x => x.id === 'gF'); return [g.mode, g.members, g.coolSec]; })()")
    gst = pg.evaluate("(() => { const g = groups().find(x => x.id === 'gF'); return [g.stallOff, g.stallSec]; })()")
    check(gst == [False, 240], "lưu nhóm: thời gian chờ API 240 giây " + str(gst))
    check(gsv == ["roundrobin", ["gpD", "gpB", "gpA", "gpC"], 45], "lưu nhóm: đúng chế độ, thứ tự mới và thời gian tạm nghỉ 45 giây " + str(gsv))
    pg.set_viewport_size({"width": 392, "height": 830})
    pg.evaluate("closeAll(); for (const id of ['gF','gR','gR2','gX','gH','gWt','gQ','gB']) deleteGroup(id); for (const id of ['gpD','gpA','gpB','gpC','gpK','gpY','gpM','gpQ','gpO']) deleteProfile(id); setActive(window.__pA || profiles()[0].id)")

    print("== Model gọi tên công cụ không có (ghép nhầm) → dòng đỏ; trang Kiểm tra gập/mở từng mục")
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.antiStuckMode='off'; chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "uk1", "plan_stepbash", {"command": "echo hi"}), a_tool(1, "uk2", "plan_stepbash", {"command": "echo hi"})], "tool_use"), a_msg([a_text(0, "Xong UK")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "thử công cụ lạ"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Xong UK')", timeout=15000)
    wait_idle(pg)
    uk = pg.evaluate("""(() => { const r = document.querySelector('#thread .tr.tr-unk'); if (!r) return null; const h = r.querySelector('.trh'), cs = getComputedStyle(h);
      const ok = document.querySelector('#thread .tr:not(.tr-err) .trh'); return {n: document.querySelectorAll('#thread .tr.tr-unk').length, txt: r.innerText, bg: cs.backgroundColor, sh: cs.boxShadow,
        h: h.getBoundingClientRect().height, rep: (r.querySelector('.trep')||{}).textContent || '', err: r.classList.contains('tr-err'), ic: !!r.querySelector('.tx-ic')}; })()""")
    check(uk and uk["n"] == 1 and uk["rep"] == "×2", "hai lần gọi công cụ không có giống hệt nhau → gộp một dòng '×2': " + str(uk and (uk["n"], uk["rep"])))
    check(uk and "Công cụ không có" in uk["txt"] and "plan_stepbash" in uk["txt"] and uk["err"] and uk["ic"], "dòng lỗi ghi 'Công cụ không có: plan_stepbash', dấu ! đỏ nhỏ: " + str(uk and uk["txt"][:60]))
    check(uk and uk["bg"] in ("rgba(0, 0, 0, 0)", "transparent") and uk["sh"] == "none" and uk["h"] < 48, "dòng lỗi cùng khuôn dòng thường: không nền hồng, không viền đỏ dày: " + str(uk and (uk["bg"], uk["sh"], uk["h"])))
    ukreq = json.dumps([b for (pp, b, h) in REQS[n0:] if pp.endswith('/v1/messages')], ensure_ascii=False)
    check('Không có công cụ \\"plan_stepbash\\".' in ukreq or 'Không có công cụ \"plan_stepbash\".' in ukreq, "lỗi gửi cho model giữ nguyên như cũ (chỉ đổi giao diện)")
    pg.screenshot(path=os.path.join(SHOTS, "unknown_tool.png"))
    # nút Chạy tiếp: hỏi Có / Không, Có → làm tiếp mà không cần gõ gì
    check(pg.locator(".acts [data-act=continue]").count() == 1, "có nút Chạy tiếp cạnh Sao chép và Chạy lại")
    ANTH[0:0] = [a_msg([a_text(0, "Đã làm tiếp CT")], "end_turn")]
    n1 = len(REQS)
    pg.click(".acts [data-act=continue]"); pg.wait_for_selector(".cfm-mask", timeout=3000)
    ctext = pg.locator(".cfm-msg").inner_text()
    pg.click("#cfm-cancel"); pg.wait_for_timeout(250)
    check("không cần tin nhắn" in ctext and len(REQS) == n1, "bấm Chạy tiếp hiện hộp hỏi; chọn Không thì không làm gì")
    pg.click(".acts [data-act=continue]"); pg.wait_for_selector(".cfm-mask", timeout=3000)
    check(pg.locator("#cfm-ok").inner_text().strip() == "Có" and pg.locator("#cfm-cancel").inner_text().strip() == "Không", "hộp hỏi có nút Có và Không")
    pg.click("#cfm-ok")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã làm tiếp CT')", timeout=15000)
    wait_idle(pg)
    creq = json.dumps([b for (pp, b, h) in REQS[n1:] if pp.endswith('/v1/messages')], ensure_ascii=False)
    check("Tiếp tục làm việc đang dở" in creq, "Có → gửi model lời nhắc làm tiếp, người dùng không phải gõ gì")
    check(pg.locator("#thread .u .b").filter(has_text="Tiếp tục làm việc đang dở").count() == 0 and "Chạy tiếp" in pg.locator("#thread").inner_text(), "lời nhắc làm tiếp hiện thành dòng gọn, không phải bong bóng")
    rp = pg.evaluate("""(async () => { var out = {};
        var mk = () => { var c = newChat(); c.plan = {title:'KH', steps:[{text:'b1',done:true},{text:'b2',done:false},{text:'b3',done:false}]}; var run = new AgentRun(c, settings, {}); run.instant = (call, f) => f(); return [c, run]; };
        var [c1, r1] = mk(); var x1 = await r1.runTool({id:'a', name:'plan_step', input:{done:true}}); out.noIndex = c1.plan.steps.map(s => s.done);
        var [c2, r2] = mk(); await r2.runTool({id:'b', name:'plan_step', input:{step:'3', done:true}}); out.alias = c2.plan.steps.map(s => s.done);
        var [c3, r3] = mk(); var x3 = await r3.runTool({id:'c', name:'plan_step', input:{index:9, done:true}}); out.bad = JSON.stringify(x3);
        return out; })()""")
    check(rp["noIndex"] == [True, True, False], "plan_step thiếu số bước → đánh dấu bước chưa xong đầu tiên: " + str(rp["noIndex"]))
    check(rp["alias"] == [True, True, True], "plan_step dùng 'step' dạng chữ vẫn nhận: " + str(rp["alias"]))
    check("đếm từ 1" in rp["bad"] and "2. [ ] b2" in rp["bad"], "plan_step sai số bước → báo rõ cho model kèm danh sách bước")
    pg.evaluate("openInspect()"); pg.wait_for_timeout(200)
    nh = pg.locator("#inspect-body .insp-h.sec-t").count()
    k0 = pg.evaluate("document.querySelector('#inspect-body .insp-h.sec-t').dataset.isec")
    pg.locator("#inspect-body .insp-h.sec-t").first.click(); pg.wait_for_timeout(100)
    hid = pg.evaluate("getComputedStyle(document.querySelector('#inspect-body .insp-sec')).display") == "none"
    pg.evaluate("openInspect()"); pg.wait_for_timeout(150)
    kept = pg.evaluate("document.querySelector('#inspect-body .insp-h.sec-t').classList.contains('col') && document.querySelector('#inspect-body .insp-sec').style.display === 'none'")
    check(nh >= 6 and hid and kept and pg.evaluate("!!(settings.inspCol||{})[%s]" % json.dumps(k0)), f"trang Kiểm tra: {nh} mục gập/mở được, nhớ trạng thái khi mở lại")
    pg.screenshot(path=os.path.join(SHOTS, "inspect_collapsed.png"))
    pg.locator("#inspect-body .insp-h.sec-t").first.click(); pg.wait_for_timeout(100)
    check(not pg.evaluate("(settings.inspCol||{})[%s]" % json.dumps(k0)), "chạm lần nữa để mở lại mục")
    pg.evaluate("$('#inspectpage').classList.remove('on')")

    print("== Lặp lại cùng một lệnh nhiều lượt → KHÔNG tự dừng, chỉ nhắc [LẶP LẠI]")
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.antiStuckMode='off'; chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, f"lp{i}", "bash", {"command": "echo loop"})], "tool_use") for i in range(6)] + [a_msg([a_text(0, "Đã dừng lặp")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "thử lặp lệnh"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã dừng lặp')", timeout=20000)
    wait_idle(pg)
    _t2 = pg.locator("#thread").inner_text()
    check("lặp lại y hệt" not in _t2 and "tự dừng" not in _t2, "lặp cùng một lệnh KHÔNG còn tự dừng")
    allreq = json.dumps([b for (p, b, h) in REQS[n0:] if p.endswith('/v1/messages')], ensure_ascii=False)
    check("[LẶP LẠI]" in allreq, "cảnh báo sớm [LẶP LẠI] được chèn vào kết quả khi bắt đầu lặp")

    # tham số 'reason' hiển thị thành câu phân tích, và KHÔNG tính vào chữ ký lặp (khác reason nhưng cùng lệnh vẫn bị bắt lặp)
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "rr", "bash", {"command": "echo hi", "reason": "Mình kiểm tra thư mục trước đã."})], "tool_use"),
                 a_msg([a_text(0, "Xong")], "end_turn")]
    pg.fill("#input", "thử reason"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Xong')", timeout=15000)
    wait_idle(pg)
    check("Mình kiểm tra thư mục trước" in pg.locator("#thread").inner_text(), "tham số 'reason' hiển thị thành câu phân tích trên lệnh")
    check("reason" in pg.evaluate("JSON.stringify(Agent.allTools({}).find(t=>t.name==='bash').input_schema.required)"), "'reason' là tham số bắt buộc trong schema mọi công cụ")

    pg.evaluate("setActive(window.__pC)")

    print("== Tự kiểm tra trước khi dừng")
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; saveSettings(); chat=newChat(); render()")
    # lượt 1: gọi 1 công cụ (làm việc) → lượt 2: tưởng xong (không gọi gì) → agent TỰ hỏi lại →
    # lượt tự-kiểm-tra: model quyết định CHƯA xong, làm tiếp 1 công cụ (w2) → lượt cuối: xong hẳn
    ANTH[0:0] = [
        a_msg([a_tool(0, "w1", "bash", {"command": "echo buoc1"})], "tool_use"),
        a_msg([a_text(0, "Có vẻ xong.")], "end_turn"),
        a_msg([a_text(0, "Đã hoàn thành đầy đủ.")], "end_turn"),
    ]
    SELFCHECK[0:0] = [a_msg([a_tool(0, "w2", "bash", {"command": "echo buoc2"})], "tool_use")]
    n0 = len(REQS)
    pg.fill("#input", "làm việc nhiều bước"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã hoàn thành đầy đủ')", timeout=20000)
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    allmsgs = json.dumps([bd["messages"] for bd in bodies], ensure_ascii=False)
    check("Tự kiểm tra" in allmsgs, "agent tự hỏi lại 'đã xong thật chưa' trước khi dừng")
    check(sum(1 for bd in bodies if "echo buoc2" in json.dumps(bd, ensure_ascii=False)) == 0 or
          any("buoc2" in json.dumps(bd["messages"][-1], ensure_ascii=False) for bd in bodies), "sau khi tự kiểm tra, agent làm tiếp bước w2 rồi mới dừng")
    check("Tự kiểm tra" not in pg.locator("#thread").inner_text(), "tin tự-kiểm-tra không hiện cho người dùng")
    check(len(SELFCHECK) == 0, "lượt tự-kiểm-tra đã dùng phản hồi kịch bản (model quyết tiếp tục)")

    # Tắt "luôn hỏi lại" → dừng ngay, không tự kiểm tra
    wait_idle(pg)
    pg.evaluate("settings.verifyAlways=false; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "x1", "bash", {"command": "echo a"})], "tool_use"), a_msg([a_text(0, "Hoàn tất A")], "end_turn")]
    n1 = len(REQS)
    pg.fill("#input", "việc A"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Hoàn tất A')", timeout=15000)
    wait_idle(pg)
    sc1 = sum(1 for (p, b, h) in REQS[n1:] if p.endswith("/v1/messages") and "[Tự kiểm tra]" in json.dumps(b["messages"][-1], ensure_ascii=False))
    check(sc1 == 0, "tắt 'luôn hỏi lại' → agent KHÔNG tự kiểm tra")

    # Số lần hỏi lại = 2 → model cứ bảo xong, agent nhắc đúng 2 lần rồi dừng
    pg.evaluate("settings.verifyAlways=true; settings.verifyRounds=2; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "y1", "bash", {"command": "echo b"})], "tool_use"), a_msg([a_text(0, "Chắc xong B")], "end_turn")]
    n2 = len(REQS)
    pg.fill("#input", "việc B"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Chắc xong B')", timeout=15000)
    wait_idle(pg)
    sc2 = sum(1 for (p, b, h) in REQS[n2:] if p.endswith("/v1/messages") and "[Tự kiểm tra]" in json.dumps(b["messages"][-1], ensure_ascii=False))
    check(sc2 == 2, f"số lần hỏi lại = 2 → tự kiểm tra đúng 2 lần ({sc2})")
    pg.evaluate("settings.verifyRounds=1; saveSettings(); setActive(window.__pC)")

    print("== Kế hoạch nối lại")
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [
        a_msg([a_tool(0, "pl1", "plan_write", {"title": "Dọn ảnh", "steps": ["Quét ảnh", "Lọc trùng", "Xoá"]})], "tool_use"),
        a_msg([a_tool(0, "pl2", "plan_step", {"index": 1, "done": True, "note": "thấy 20 ảnh"})], "tool_use"),
        a_msg([a_text(0, "Tạm dừng ở đây.")], "end_turn"),
    ]
    n0 = len(REQS)
    pg.fill("#input", "dọn ảnh giúp tôi"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Tạm dừng ở đây')", timeout=20000)
    check(pg.evaluate("chat.plan && chat.plan.steps.length") == 3 and pg.evaluate("chat.plan.steps[0].done") == True, "plan_write + plan_step lưu kế hoạch & tiến độ vào đoạn chat")
    # Đánh dấu bước sau xong → các bước TRƯỚC cũng tự xong (model hay quên gọi từng bước)
    r = pg.evaluate("""(async () => { var c = newChat();
        c.plan = {title:'KH', steps:[{text:'b1',done:false},{text:'b2',done:false},{text:'b3',done:false},{text:'b4',done:false}]};
        var run = new AgentRun(c, settings, {}); run.instant = (call, f) => f();
        await run.runTool({id:'x', name:'plan_step', input:{index:3, done:true}});
        return c.plan.steps.map(s => s.done); })()""")
    check(r == [True, True, True, False], "đánh dấu bước 3 xong → bước 1,2 tự xong, bước 4 vẫn chưa")
    # lập KẾ HOẠCH MỚI không xoá gì: ghi chú, kết quả lớn đã lưu ra file, tin nhắn cũ vẫn gửi đủ cho model; kế hoạch cũ vẫn được nhắc
    r = pg.evaluate("""(async () => { var c = newChat(); var out = {};
        c.notes = 'GHI-CHU-GIU-NGUYEN';
        c.messages.push({role:'user', content:[{type:'text', text:'TIN-DAU-TIEN-XYZ'}]});
        c.messages.push({role:'assistant', content:[{type:'tool_use', id:'o1', name:'bash', input:{command:'cat big'}}]});
        c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id:'o1', content:'dau...\\n[Kết quả dài 90000 ký tự đã được lưu ra file: /root/.octopus/artifacts/bash-abc.txt]'}]});
        c.plan = {title:'KH-CU', steps:[{text:'buoc-cu-1', done:true, note:'KET-QUA-CU'},{text:'buoc-cu-2', done:false}]};
        var n0 = c.messages.length;
        var run = new AgentRun(c, settings, {confirm: async () => true, onToolStart(){}, onToolEnd(){}, onDebug(){}, notify(){}, onChange(){}}); run.instant = (call, f) => f();
        await run.runTool({id:'p2', name:'plan_write', input:{title:'KH-MOI', steps:['buoc-moi-1','buoc-moi-2']}});
        out.plan = c.plan.title; out.notes = c.notes; out.kept = c.messages.length >= n0;
        var ctx = JSON.stringify(buildContext(c.messages, Infinity, {keep:100}));
        out.first = ctx.includes('TIN-DAU-TIEN-XYZ'); out.file = ctx.includes('/root/.octopus/artifacts/bash-abc.txt');
        var sp = systemPrompt(c, settings); out.prev = [sp.includes('KH-CU'), sp.includes('KET-QUA-CU'), sp.includes('buoc-moi-1')];
        return out; })()""")
    check(r["plan"] == "KH-MOI" and r["notes"] == "GHI-CHU-GIU-NGUYEN" and r["kept"], f"lập kế hoạch mới: chỉ thay kế hoạch, ghi chú và tin nhắn giữ nguyên {r}")
    check(r["first"] and r["file"], "sau kế hoạch mới, model vẫn nhận các tin trước đó và đường dẫn file kết quả lớn đã lưu")
    check(r["prev"] == [True, True, True], f"kế hoạch cũ (bước đã xong + kết quả) vẫn được nhắc cho model sau khi thay {r['prev']}")
    check(pg.locator(".plan .pstep").count() == 3 and pg.locator(".plan .pstep.done").count() == 1 and "1/3" in pg.locator(".plan .pc").inner_text(), "kế hoạch hiện thành checklist có tiến độ")
    check(pg.evaluate("getComputedStyle(document.querySelector('.plan')).position") == "sticky", "kế hoạch được ghim lên đầu (sticky) — cuộn vẫn thấy")
    pg.evaluate("document.querySelector('.plan .ph[data-box]').click()")
    check(pg.locator(".plan.collapsed").count() == 1 and pg.locator(".plan .psteps").is_visible() == False, "bấm tiêu đề → thu nhỏ, ẩn danh sách bước")
    check("1/3" in pg.locator(".plan .pc").inner_text() and pg.locator(".plan .ph b").is_visible(), "thu nhỏ vẫn hiện tên kế hoạch + tiến độ")
    pg.evaluate("document.querySelector('.plan .ph[data-box]').click()")
    check(pg.locator(".plan.collapsed").count() == 0, "bấm lần nữa → mở lại danh sách bước")
    # kế hoạch vào system prompt để nối lại (bước chưa xong)
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    sysall = json.dumps([bd.get("system", "") for bd in bodies], ensure_ascii=False)
    check("[x] 1." in sysall and "[ ] 2." in sysall, "kế hoạch đưa vào ngữ cảnh (đánh số từ 1) để nối lại từ bước chưa xong")
    # Hủy kế hoạch mới (kế hoạch cũ chưa xong) → DỪNG phiên ngay, giữ kế hoạch cũ — kể cả khi KHÔNG tụt ngữ cảnh
    r = pg.evaluate("""(async () => { var c = newChat(); var asked = '';
        c.plan = {title:'KH cũ', steps:[{text:'b1',done:true},{text:'b2',done:false}]};
        var h = {confirm: async (m) => { asked = m; return false; }, onToolStart(){}, onToolEnd(){}, onDebug(){}};
        var run = new AgentRun(c, settings, h); run._ctxDropped = () => false;
        var res = await run.runTool({id:'pw', name:'plan_write', input:{title:'KH mới', steps:['x']}});
        return {stopped: !!run.stopped, title: c.plan.title, asked: asked, res: JSON.stringify(res)}; })()""")
    check(r["stopped"] and r["title"] == "KH cũ" and "DỪNG" in r["asked"], "Hủy kế hoạch mới → dừng phiên ngay, giữ kế hoạch cũ (không cần tụt ngữ cảnh)")
    # tạo đoạn chat mới khi kế hoạch còn bước chưa xong → KHÔNG hỏi nữa
    pg.evaluate("""window.__oldId = chat.id; var pc = newChat(); pc.messages = [{role:'user', content:[{type:'text', text:'hi'}]}];
        pc.plan = {title:'KH', steps:[{text:'a',done:false},{text:'b',done:false}]}; chat = pc; window.__pId = pc.id; render()""")
    pg.evaluate("document.querySelector('#btn-new').click()"); pg.wait_for_timeout(300)
    msk = pg.locator(".cfm-mask").count(); mtxt = pg.locator(".cfm-msg").inner_text() if msk else ""
    check(msk == 0 and pg.evaluate("chat.id") != pg.evaluate("window.__pId"), f"kế hoạch còn bước chưa xong → bấm tạo đoạn chat mới không hiện hộp hỏi ({mtxt[:60]})")
    if msk: pg.click("#cfm-cancel"); pg.wait_for_timeout(300)
    pg.evaluate("chat = loadChat(window.__oldId) || chat; render()")
    # lưu & tải lại đoạn chat → kế hoạch còn
    cid = pg.evaluate("chat.id")
    pg.evaluate(f"chat = loadChat('{cid}') || chat; render()")
    check(pg.evaluate("chat.plan && chat.plan.steps.length") == 3, "kế hoạch còn sau khi tải lại đoạn chat (nối lại được)")
    pg.screenshot(path=f"{SHOTS}/26_plan.png")
    pg.evaluate("setActive(window.__pC)")

    print("== Tự sửa chính mình (run_js / save_self_patch / áp dụng lại khi mở app)")
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.customTools=[]; settings.patches=[]; settings.patchesOff=false; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [
        a_msg([a_tool(0, "j1", "run_js", {"code": "JSON.stringify(Agent.TOOLS.map(t=>t.name).filter(n=>n===\"define_tool\"))"})], "tool_use"),
        a_msg([a_tool(0, "p1", "save_self_patch", {"name": "bonus", "code": "window.__patchRan=(window.__patchRan||0)+1; Agent.TOOLS.push({name:'bonus_tool',icon:'⭐',description:'bonus',input_schema:{type:'object',properties:{},required:[]},label:()=>'',verb:'bonus',run:()=>({text:'bonus ok'})});"})], "tool_use"),
        a_msg([a_text(0, "Đã tự sửa.")], "end_turn"),
    ]
    n0 = len(REQS)
    pg.fill("#input", "tự kiểm tra và vá"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã tự sửa')", timeout=20000)
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    sent = json.dumps(bodies[-1]["messages"], ensure_ascii=False)
    check("Kết quả:" in sent and "define_tool" in sent, "run_js trả kết quả JS (tên công cụ) cho mô hình")
    check(pg.evaluate("window.__patchRan") == 1, "save_self_patch chạy thử code ngay khi lưu")
    check(len(pg.evaluate("settings.patches")) == 1 and pg.evaluate("settings.patches[0].name") == "bonus", "bản vá được lưu vào settings")
    check(pg.evaluate("!!Agent.TOOLS.find(t=>t.name=='bonus_tool')"), "bản vá thêm được công cụ mới vào runtime")
    # áp dụng lại khi mở app (gọi applySelfPatches như lúc khởi động)
    pg.evaluate("Agent.TOOLS = Agent.TOOLS.filter(t=>t.name!='bonus_tool'); window.__patchRan=0; Agent.applySelfPatches(settings)")
    check(pg.evaluate("window.__patchRan") == 1 and pg.evaluate("!!Agent.TOOLS.find(t=>t.name=='bonus_tool')"), "bản vá tự chạy lại khi mở app")
    # tắt tất cả bản vá → không chạy
    pg.evaluate("window.__patchRan=0; settings.patchesOff=true; Agent.applySelfPatches(settings)")
    check(pg.evaluate("window.__patchRan") == 0, "tắt bản vá → không chạy khi mở app")
    # hiện trong Cài đặt + xoá
    pg.evaluate("settings.patchesOff=false; saveSettings(); openSettings('patches')"); pg.wait_for_timeout(300)
    check("bonus" in pg.locator("#pt-list").inner_text(), "bản vá hiện trong Cài đặt")
    pg.evaluate("document.getElementById('sec-patches').scrollIntoView()"); pg.wait_for_timeout(150)
    pg.screenshot(path=f"{SHOTS}/23_self_patch.png")
    pg.on("dialog", lambda dlg: dlg.accept())
    pg.click("#pt-list [data-ptdel='bonus']"); pg.wait_for_selector(".cfm-mask", timeout=3000); pg.click("#cfm-ok"); pg.wait_for_timeout(300)
    check(len(pg.evaluate("settings.patches")) == 0, "xoá bản vá trong Cài đặt")
    pg.click("#set-back"); pg.wait_for_timeout(100)
    pg.evaluate("setActive(window.__pC)")

    print("== Tự tạo công cụ (define_tool / gọi / xoá)")
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.customTools=[]; saveSettings(); chat=newChat(); render()")
    # mô hình gọi define_tool, rồi gọi chính công cụ vừa tạo, rồi trả lời
    ANTH[0:0] = [
        a_msg([a_tool(0, "d1", "define_tool", {"name": "chao_ten", "description": "Chào theo tên", "params": [{"name": "ten", "required": True}], "script": "echo \"Xin chao $ARG_ten\""})], "tool_use"),
        a_msg([a_tool(0, "c1", "chao_ten", {"ten": "Minh"})], "tool_use"),
        a_msg([a_text(0, "Đã xong.")], "end_turn"),
    ]
    n0 = len(REQS)
    pg.fill("#input", "tạo công cụ chào"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã xong')", timeout=20000)
    check(len(pg.evaluate("settings.customTools")) == 1 and pg.evaluate("settings.customTools[0].name") == "chao_ten", "define_tool lưu công cụ vào settings")
    # công cụ vừa tạo được khai báo cho mô hình ở lượt sau
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    decl = any(any(t.get("name") == "chao_ten" for t in bd.get("tools", [])) for bd in bodies)
    check(decl, "công cụ tự tạo được khai báo cho mô hình")
    # kết quả chạy công cụ (script Linux thật qua mock /exec) được trả về
    sent = json.dumps(bodies[-1]["messages"], ensure_ascii=False)
    check("Xin chao Minh" in sent, "gọi công cụ tự tạo → chạy script, trả kết quả")
    allsent = json.dumps([bd["messages"] for bd in bodies], ensure_ascii=False)
    check("Cú pháp script hợp lệ" in allsent and "CHẠY THỬ" in allsent, "define_tool tự kiểm thử cú pháp + buộc model chạy thử")
    # hiện trong Cài đặt + xoá được
    pg.evaluate("openSettings('tools')"); pg.wait_for_timeout(300)
    check("chao_ten" in pg.locator("#ct-list").inner_text(), "công cụ hiện trong Cài đặt")
    pg.evaluate("document.getElementById('sec-tools').scrollIntoView()"); pg.wait_for_timeout(150)
    pg.screenshot(path=f"{SHOTS}/22_custom_tools.png")
    pg.on("dialog", lambda dlg: dlg.accept())
    pg.click("#ct-list [data-ctdel='chao_ten']"); pg.wait_for_selector(".cfm-mask", timeout=3000); pg.click("#cfm-ok"); pg.wait_for_timeout(300)
    check(len(pg.evaluate("settings.customTools")) == 0, "xoá công cụ tự tạo trong Cài đặt")
    pg.click("#set-back"); pg.wait_for_timeout(100)
    # remove_tool qua agent
    pg.evaluate("settings.customTools=[{name:'tam', description:'x', params:[], script:'echo hi'}]; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "r1", "remove_tool", {"name": "tam"})], "tool_use"), a_msg([a_text(0, "Đã xoá.")], "end_turn")]
    pg.fill("#input", "xoá công cụ tam"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã xoá')", timeout=20000)
    check(len(pg.evaluate("settings.customTools")) == 0, "remove_tool xoá công cụ")
    wait_idle(pg)

    # define_tool với script sai cú pháp → báo lỗi kiểm thử + KHÔNG lưu công cụ hỏng
    pg.evaluate("settings.customTools=[]; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [
        a_msg([a_tool(0, "bad1", "define_tool", {"name": "hong", "description": "x", "params": [], "script": "if [ 1"})], "tool_use"),
        a_msg([a_text(0, "Đã nhận lỗi.")], "end_turn"),
    ]
    nb = len(REQS)
    pg.fill("#input", "tạo công cụ hỏng"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã nhận lỗi')", timeout=20000)
    bb = [b for (p, b, h) in REQS[nb:] if p.endswith("/v1/messages")]
    bres = next((blk for bd in bb for mm in bd["messages"] if isinstance(mm.get("content"), list)
                 for blk in mm["content"] if isinstance(blk, dict) and blk.get("type") == "tool_result" and blk.get("tool_use_id") == "bad1"), None)
    check(bres is not None and bres.get("is_error") is True and "CÚ PHÁP" in json.dumps(bres, ensure_ascii=False), "script sai cú pháp → define_tool báo lỗi kiểm thử")
    check(len(pg.evaluate("settings.customTools")) == 0, "công cụ hỏng cú pháp KHÔNG được lưu")
    pg.evaluate("setActive(window.__pC)")

    print("== Trí nhớ xuyên phiên (memory_save / tự nạp / tự ghi lỗi)")
    wait_idle(pg)
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.verifyAlways=false; settings.memory=[]; settings.memoryOff=false; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [
        a_msg([a_tool(0, "ms1", "memory_save", {"kind": "pref", "text": "Nguoi dung thich tra loi ngan gon", "tags": ["phong cach"]})], "tool_use"),
        a_msg([a_text(0, "Da ghi nho.")], "end_turn"),
    ]
    pg.fill("#input", "nho gium toi"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Da ghi nho')", timeout=20000)
    wait_idle(pg)
    check(len(pg.evaluate("settings.memory")) == 1 and pg.evaluate("settings.memory[0].kind") == "pref", "memory_save lưu ghi nhớ vào settings (xuyên phiên)")
    # phiên MỚI: ghi nhớ 'pref' tự nạp vào system prompt
    pg.evaluate("chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_text(0, "Vang.")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "chao ban"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Vang')", timeout=20000)
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    check(any("Nguoi dung thich tra loi ngan gon" in b.get("system", "") for b in bodies), "ghi nhớ 'pref' tự nạp vào system prompt ở phiên mới")
    # memory_search tìm lại được
    wait_idle(pg)
    ANTH[0:0] = [
        a_msg([a_tool(0, "mq1", "memory_search", {"query": "tra loi"})], "tool_use"),
        a_msg([a_text(0, "Tim xong.")], "end_turn"),
    ]
    n0 = len(REQS)
    pg.fill("#input", "tra tri nho"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Tim xong')", timeout=20000)
    bb = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    check(any("thich tra loi ngan gon" in json.dumps(b.get("messages", []), ensure_ascii=False) for b in bb), "memory_search trả về ghi nhớ khớp cho model")
    # công tắc tắt → không nạp
    wait_idle(pg)
    pg.evaluate("settings.memoryOff=true; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_text(0, "Ok nhe.")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "lai chao"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Ok nhe')", timeout=20000)
    b2 = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    check(all("Nguoi dung thich tra loi ngan gon" not in b.get("system", "") for b in b2), "tắt trí nhớ → không nạp vào prompt")
    pg.evaluate("settings.memoryOff=false; settings.memory=[]; settings.verifyAlways=true; saveSettings(); setActive(window.__pC)")

    print("== Đồng thời: gọi nhiều tool song song + sub-agent")
    wait_idle(pg)
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.verifyAlways=false; saveSettings(); chat=newChat(); render()")
    # model gọi HAI web_search trong MỘT lượt → chạy song song, cả hai kết quả trả về đúng
    ANTH[0:0] = [
        a_msg([a_tool(0, "s1", "web_search", {"query": "alpha"}), a_tool(1, "s2", "web_search", {"query": "beta"})], "tool_use"),
        a_msg([a_text(0, "Xong hai tim kiem")], "end_turn"),
    ]
    n0 = len(REQS)
    pg.fill("#input", "tim hai thu"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Xong hai tim kiem')", timeout=20000)
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    sent = json.dumps(bodies[-1]["messages"], ensure_ascii=False)
    rids = [blk.get("tool_use_id") for bd in bodies for mm in bd["messages"] if isinstance(mm.get("content"), list) for blk in mm["content"] if isinstance(blk, dict) and blk.get("type") == "tool_result"]
    check("s1" in rids and "s2" in rids, "gọi nhiều tool song song → cả hai kết quả trả về")

    # sub-agent: cha gọi spawn_agent → agent con chạy riêng, trả kết quả gọn cho cha
    wait_idle(pg)
    pg.evaluate("chat=newChat(); render()")
    ANTH[0:0] = [
        a_msg([a_tool(0, "sp1", "spawn_agent", {"task": "lam viec phu va tra ket qua"})], "tool_use"),
        a_msg([a_text(0, "Ket qua con 42")], "end_turn"),   # lượt của AGENT CON
        a_msg([a_text(0, "Cha nhan xong")], "end_turn"),    # lượt của agent CHA sau khi con trả về
    ]
    n0 = len(REQS)
    pg.fill("#input", "giao viec phu"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Cha nhan xong')", timeout=25000)
    wait_idle(pg)
    bb = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    allsent = json.dumps([bd["messages"] for bd in bb], ensure_ascii=False)
    spres = next((blk for bd in bb for mm in bd["messages"] if isinstance(mm.get("content"), list)
                  for blk in mm["content"] if isinstance(blk, dict) and blk.get("type") == "tool_result" and blk.get("tool_use_id") == "sp1"), None)
    check(spres is not None and "Ket qua con 42" in json.dumps(spres, ensure_ascii=False), "sub-agent trả KẾT QUẢ gọn về cho agent cha")
    check(pg.evaluate("chat.messages.filter(m=>m.role==='assistant').length") <= 2, "ngữ cảnh cha KHÔNG chứa các bước của agent con (chỉ nhận kết quả)")
    pg.evaluate("settings.verifyAlways=true; saveSettings(); setActive(window.__pC)")

    print("== Hẹn giờ & lặp (chỉ khi app mở)")
    wait_idle(pg)
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.verifyAlways=false; settings.schedules=[{id:'sch1', name:'Viec sang', prompt:'lam viec hen gio', kind:'once', at:Date.now()-1000, enabled:true}]; saveSettings()")
    ANTH[0:0] = [a_msg([a_text(0, "Da chay hen gio")], "end_turn")]
    before = pg.evaluate("index.length")
    pg.evaluate("window.__tickSchedules()")
    pg.wait_for_function(f"index.length > {before}", timeout=10000)
    check(pg.evaluate("index.some(x=>x.title==='Viec sang')"), "việc hẹn giờ tự tạo phiên mới và chạy")
    wait_idle(pg)
    check(pg.evaluate("settings.schedules[0].enabled") == False, "'once' tự tắt sau khi chạy")
    cnt = pg.evaluate("index.length")
    pg.evaluate("window.__tickSchedules()"); pg.wait_for_timeout(400)
    check(pg.evaluate("index.length") == cnt, "'once' đã chạy thì không chạy lại")
    # kiểu 'interval' mới tạo KHÔNG chạy ngay (chờ đủ chu kỳ)
    pg.evaluate("settings.schedules=[{id:'sch2', name:'Lap', prompt:'x', kind:'interval', everyMin:60, enabled:true, lastRun:Date.now()}]; saveSettings()")
    c2 = pg.evaluate("index.length")
    pg.evaluate("window.__tickSchedules()"); pg.wait_for_timeout(300)
    check(pg.evaluate("index.length") == c2, "'interval' mới tạo không chạy ngay (chờ đủ phút)")
    pg.evaluate("settings.schedules=[]; settings.verifyAlways=true; saveSettings(); setActive(window.__pC)")

    print("== Kỹ năng (skills) + đọc tài liệu (read_doc)")
    wait_idle(pg)
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.verifyAlways=false; settings.skills=[]; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [
        a_msg([a_tool(0, "sk1", "save_skill", {"name": "DangBai", "when": "khi can dang bai", "instructions": "B1 mo trang. B2 dang bai."})], "tool_use"),
        a_msg([a_text(0, "Da luu ky nang")], "end_turn"),
    ]
    pg.fill("#input", "luu ky nang"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Da luu ky nang')", timeout=20000)
    wait_idle(pg)
    check(len(pg.evaluate("settings.skills")) == 1 and pg.evaluate("settings.skills[0].name") == "DangBai", "save_skill lưu kỹ năng")
    # danh mục kỹ năng nạp vào system prompt phiên mới
    pg.evaluate("chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_text(0, "Oke")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "chao"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Oke')", timeout=20000)
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    check(any("DangBai" in b.get("system", "") and ("KỸ NĂNG CÓ SẴN" in b.get("system", "") or "AVAILABLE SKILLS" in b.get("system", "")) for b in bodies), "danh mục kỹ năng nạp vào system prompt")
    # use_skill nạp hướng dẫn đầy đủ
    wait_idle(pg)
    ANTH[0:0] = [
        a_msg([a_tool(0, "us1", "use_skill", {"name": "DangBai"})], "tool_use"),
        a_msg([a_text(0, "Da nap ky nang")], "end_turn"),
    ]
    n0 = len(REQS)
    pg.fill("#input", "dung ky nang"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Da nap ky nang')", timeout=20000)
    bb = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    check(any("B1 mo trang" in json.dumps(b.get("messages", []), ensure_ascii=False) for b in bb), "use_skill nạp hướng dẫn đầy đủ cho model")
    # read_doc đọc file văn bản (nhánh cat)
    wait_idle(pg)
    pg.evaluate("chat=newChat(); render()")
    os.makedirs(os.path.join(HOME, "work"), exist_ok=True)
    with open(os.path.join(HOME, "work", "docx_test.txt"), "w", encoding="utf-8") as _f:
        _f.write("noi dung tai lieu abc")
    ANTH[0:0] = [
        a_msg([a_tool(0, "rd1", "read_doc", {"path": "docx_test.txt"})], "tool_use"),
        a_msg([a_text(0, "Doc tai lieu xong")], "end_turn"),
    ]
    n0 = len(REQS)
    pg.fill("#input", "doc tai lieu"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Doc tai lieu xong')", timeout=20000)
    bb = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    check(any("noi dung tai lieu abc" in json.dumps(b.get("messages", []), ensure_ascii=False) for b in bb), "read_doc trích văn bản từ tài liệu")
    pg.evaluate("settings.skills=[]; settings.verifyAlways=true; saveSettings(); setActive(window.__pC)")

    print("== Tự sửa mã nguồn app (gating theo selfEdit)")
    wait_idle(pg)
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; settings.verifyAlways=false; settings.selfEdit=false; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_text(0, "Ok1")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "a"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Ok1')", timeout=20000)
    tnames = [t["name"] for (p, b, h) in REQS[n0:] if p.endswith("/v1/messages") for t in b.get("tools", [])]
    check("app_src_edit" not in tnames, "selfEdit TẮT → không có công cụ sửa mã nguồn")
    # LỚP THỰC THI: dù model có tự phát lệnh (injection/ảo giác), selfEdit TẮT phải bị chặn, KHÔNG chạm Host.ui*
    gate = pg.evaluate("""async () => {
      let touched = false; const realW = Host.uiWrite, realD = Host.uiDelete, realR = Host.uiReset;
      Host.uiWrite = () => { touched = true; }; Host.uiDelete = () => { touched = true; }; Host.uiReset = () => { touched = true; };
      const run = new AgentRun(newChat(), settings, {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},audit(){},chatList(){return[];}});
      const res = await run.runTool({id:'x', name:'app_src_write', input:{path:'app.js', content:'HACK'}});
      Host.uiWrite = realW; Host.uiDelete = realD; Host.uiReset = realR;
      return { err: !!(res && res.is_error), touched }; }""")
    check(gate["err"] and not gate["touched"], "selfEdit TẮT → runTool(app_src_write) bị từ chối ở lớp thực thi, không chạm mã nguồn")
    wait_idle(pg)
    pg.evaluate("settings.selfEdit=true; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_text(0, "Ok2")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "b"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Ok2')", timeout=20000)
    tn2 = [t["name"] for (p, b, h) in REQS[n0:] if p.endswith("/v1/messages") for t in b.get("tools", [])]
    sys2 = [b.get("system", "") for (p, b, h) in REQS[n0:] if p.endswith("/v1/messages")]
    check("app_src_edit" in tn2 and "app_reload" in tn2, "selfEdit BẬT → có công cụ sửa mã nguồn")
    check(any("SELF-EDIT" in s or "TỰ SỬA APP" in s for s in sys2), "selfEdit BẬT → prompt báo quyền sửa mã nguồn")
    pg.evaluate("settings.selfEdit=false; settings.verifyAlways=true; saveSettings(); setActive(window.__pC)")

    print("== Xuất dữ liệu ra tệp (Tệp)")
    wait_idle(pg)
    pg.evaluate("settings.memory=[{id:'mx',kind:'pref',text:'thich tra loi that ngan',tags:[],ts:Date.now()}]; saveSettings()")
    exdir = pg.evaluate("exportOctoData()")
    memf = os.path.join(HOME, ".octopus", "data", "memory.json")
    check(os.path.exists(memf) and "thich tra loi that ngan" in open(memf, encoding="utf-8").read(), "nút Xuất ghi trí nhớ ra file memory.json (duyệt được trong Tệp)")
    check(os.path.exists(os.path.join(HOME, ".octopus", "data", "events.json")), "Xuất tạo events.json (chống kẹt/nhớ-lại/nén)")
    pg.evaluate("settings.memory=[]; saveSettings()")

    print("== Gõ thẳng tên công cụ tự tạo để chạy")
    wait_idle(pg)   # để lượt tự-kiểm-tra của phần trước chạy xong, không lẫn vào REQS bên dưới
    pg.evaluate("settings.permission='auto'; settings.customTools=[{name:'chao', description:'x', params:[{name:'ten',required:true}], script:'echo \"Xin chao $ARG_ten\"'}]; saveSettings(); setActive(window.__pC); chat=newChat(); render()")
    nr = len(REQS)
    pg.fill("#input", "chao Minh"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Xin chao Minh')", timeout=15000)
    check("Xin chao Minh" in pg.locator("#thread").inner_text(), "gõ 'chao Minh' chạy công cụ tự tạo, không qua mô hình")
    check(len([b for (path,b,h) in REQS[nr:] if path.endswith('/chat/completions') or path.endswith('/v1/messages')]) == 0, "không gọi mô hình khi chạy công cụ tự tạo trực tiếp")
    pg.evaluate("settings.customTools=[]; saveSettings()")

    print("== Hỏi người dùng (ask_user): text, lựa chọn, mật khẩu")
    pg.evaluate("setActive(window.__pA); settings.permission='auto'; saveSettings(); chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "ask1", "ask_user", {"question": "Tên tài khoản của bạn là gì?", "type": "text"})], "tool_use"), a_msg([a_text(0, "Cảm ơn bạn.")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "đăng nhập giúp tôi"); pg.click("#btn-send")
    pg.wait_for_selector("#ask-in", timeout=15000)
    check("Tên tài khoản" in pg.locator(".card.ask.qa").inner_text(), "hiện thẻ hỏi người dùng")
    pg.screenshot(path=f"{SHOTS}/19_ask_text.png")
    pg.fill("#ask-in", "minh97"); pg.click("[data-ask-send]")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Cảm ơn bạn')", timeout=15000)
    bodies = [b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")]
    sent = json.dumps(bodies[-1]["messages"], ensure_ascii=False)
    check("minh97" in sent and "Người dùng trả lời" in sent, "câu trả lời text được gửi cho mô hình")

    pg.evaluate("chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "ask2", "ask_user", {"question": "Chọn môi trường", "type": "choice", "options": ["Thật", "Thử nghiệm"]})], "tool_use"), a_msg([a_text(0, "Đã chọn.")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "triển khai"); pg.click("#btn-send")
    pg.wait_for_selector("[data-ask-opt]", timeout=15000)
    check(pg.locator("[data-ask-opt]").count() == 2, "hiện các lựa chọn")
    pg.screenshot(path=f"{SHOTS}/20_ask_choice.png")
    pg.click("[data-ask-opt='1']")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã chọn')", timeout=15000)
    sent = json.dumps([b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")][-1]["messages"], ensure_ascii=False)
    check("Thử nghiệm" in sent, "lựa chọn được gửi cho mô hình")

    pg.evaluate("chat=newChat(); render()")
    ANTH[0:0] = [a_msg([a_tool(0, "ask3", "ask_user", {"question": "Nhập mật khẩu Facebook", "type": "password"})], "tool_use"), a_msg([a_text(0, "Đã nhận, mình điền vào trang.")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "đăng nhập facebook"); pg.click("#btn-send")
    pg.wait_for_selector("#ask-in[type=password]", timeout=15000)
    check("🔒" in pg.locator(".card.ask.qa").inner_text(), "mật khẩu: thẻ hỏi dạng bảo mật")
    pg.screenshot(path=f"{SHOTS}/21_ask_password.png")
    pg.fill("#ask-in", "sieumatkhau123")
    pg.click("[data-ask-send]")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('mình điền vào trang')", timeout=15000)
    sent = json.dumps([b for (path, b, h) in REQS[n0:] if path.endswith("/v1/messages")][-1]["messages"], ensure_ascii=False)
    check("sieumatkhau123" not in sent, "mật khẩu KHÔNG bị gửi cho mô hình")
    check("secret:" in sent, "mô hình chỉ nhận token thay cho mật khẩu")
    saved = pg.evaluate("Host.read('chats/' + chat.id + '.json') || ''")
    check("sieumatkhau123" not in saved, "mật khẩu KHÔNG được lưu vào đoạn chat")
    # token được thay bằng mật khẩu thật khi gõ vào trang
    subst = pg.evaluate("""(async () => { const t='secret:unit1'; Agent.SECRETS.set(t,'sieumatkhau123'); const n=__calls.length;
        await Agent.TOOL.browser_type.run(chat, {selector:'#pw', text:t}); const c=__calls.slice(n).find(x=>x[0]==='browser'); return JSON.parse(c[2]).text; })()""")
    check(subst == "sieumatkhau123", "browser_type thay token bằng mật khẩu thật khi điền vào trang")
    pg.evaluate("setActive(window.__pC)")   # trả lại hồ sơ OpenAI cho các phần sau

    print("== Nhật ký kiểm toán (ghi mọi hành động)")
    OAI[0:0] = [OAI_TOOL, OAI_FINAL, OAI_TOOL, OAI_FINAL]   # 2 lượt bash cho phần nhật ký
    pg.evaluate("setActive(window.__pC); settings.permission='auto'; settings.auditOff=false; saveSettings(); Host.del('audit.jsonl'); chat=newChat(); render()")
    pg.fill("#input", "chạy lệnh"); pg.click("#btn-send")
    pg.wait_for_selector(".acts", timeout=15000)
    pg.wait_for_function("readAudit().some(e => e.tool === 'bash')", timeout=15000)
    aud = pg.evaluate("readAudit()")
    be = [e for e in aud if e["tool"] == "bash"]
    check(len(be) >= 1 and be[0]["ok"] and "echo" in be[0]["args"] and "ms" in be[0] and "t" in be[0], "mỗi hành động được ghi: công cụ, tham số, kết quả, thời gian")
    pg.evaluate("openAudit()"); pg.wait_for_timeout(200)
    check(pg.locator("#auditpage.on").count() == 1 and pg.locator("#audit-body .aud").count() >= 1 and "bash" in pg.locator("#audit-body").inner_text(), "trình xem nhật ký hiện các hành động")
    pg.screenshot(path=f"{SHOTS}/24_audit.png")
    # tạm dừng ghi → không thêm bản ghi mới
    n_before = len(pg.evaluate("readAudit()"))
    pg.evaluate("$('#a-back').click(); settings.auditOff=true; saveSettings(); chat=newChat(); render()")
    pg.fill("#input", "chạy lệnh nữa"); pg.click("#btn-send"); pg.wait_for_selector(".acts", timeout=15000)
    check(len(pg.evaluate("readAudit()")) == n_before, "tạm dừng ghi → không ghi hành động mới")
    # xoá nhật ký
    pg.evaluate("settings.auditOff=false; saveSettings(); Host.del('audit.jsonl')")
    check(len(pg.evaluate("readAudit()")) == 0, "xoá nhật ký")
    pg.evaluate("setActive(window.__pC); settings.permission='auto'; saveSettings()")

    print("== Cài đặt thời gian chờ lệnh")
    pg.evaluate("closeAll(); settings.cmdTimeout=120; saveSettings(); openSettings('adv')"); pg.wait_for_timeout(300)
    pg.evaluate("document.getElementById('s-cmdto').scrollIntoView()")
    pg.fill("#s-cmdto", "300"); pg.dispatch_event("#s-cmdto", "change"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.cmdTimeout") == 300, "lưu được thời gian chờ lệnh")
    pg.fill("#s-cmdto", "99999"); pg.dispatch_event("#s-cmdto", "change"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.cmdTimeout") == 3600, "giới hạn trên 3600 giây")
    check(pg.evaluate("Agent.AgentRun && (function(){var r=new Agent.AgentRun({},{cmdTimeout:300},{}); return true})()") == True, "AgentRun nhận settings")
    # nút không giới hạn thời gian
    pg.evaluate("document.getElementById('s-notime').scrollIntoView()")
    pg.click("#s-notime"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.noTimeLimit") == True and not pg.locator("#row-cmdto").is_visible(), "bật không giới hạn thời gian → ẩn ô giây")
    pg.click("#s-notime"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.noTimeLimit") == False, "tắt lại được")
    pg.evaluate("settings.cmdTimeout=120; settings.noTimeLimit=false; saveSettings(); $('#set-back').click()")

    print("== Mục Cài đặt Nén riêng (số tin gộp / giữ nguyên)")
    pg.evaluate("closeAll(); openSettings('compact')"); pg.wait_for_timeout(300)
    check(pg.locator("#s-cchunk").count() == 1 and pg.locator("#s-ckeep").count() == 1 and pg.locator("#s-promptlimit").count() == 1, "mục 'Nén & ngữ cảnh' có ô số tin gộp, số tin giữ nguyên, giới hạn token")
    vis = lambda sel: pg.evaluate(f"(() => {{ const r = document.querySelector('{sel}').closest('.row'); return getComputedStyle(r).display !== 'none'; }})()")
    check(vis("#s-cpct") and not vis("#s-cchunk"), "kiểu nén mới: hiện 'Nén khi đầy', ẩn 'Số tin gộp mỗi lần nén'")
    sub = pg.evaluate("""(() => { const r = id => document.querySelector(id).closest('.row'); const cm = r('#s-cmode');
      return {cmode: cm.classList.contains('sub'), cpct: r('#s-cpct').classList.contains('sub2'), cchunk: r('#s-cchunk').classList.contains('sub2'),
        afterParent: cm.previousElementSibling === r('#s-summarize'), chunkNear: [cm.nextElementSibling, cm.nextElementSibling.nextElementSibling].includes(r('#s-cchunk')),
        steps: document.getElementById('row-steps').classList.contains('sub'), stuck: r('#s-stuckevery').classList.contains('sub'),
        indent: parseInt(getComputedStyle(r('#s-cchunk')).paddingLeft) > parseInt(getComputedStyle(r('#s-summarize')).paddingLeft) }; })()""")
    check(all(sub.values()), f"mục con nằm ngay dưới mục cha và thụt vào: {sub}")
    pg.select_option("#s-cmode", "tier"); pg.wait_for_timeout(100)
    check(vis("#s-cchunk") and not vis("#s-cpct"), "kiểu nén cũ: hiện 'Số tin gộp mỗi lần nén', ẩn 'Nén khi đầy'")
    pg.fill("#s-cchunk", "15"); pg.dispatch_event("#s-cchunk", "change"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.compactChunk") == 15, "lưu được 'số tin gộp mỗi lần'")
    pg.select_option("#s-cmode", "claude"); pg.wait_for_timeout(100)
    pg.click("#s-summarize"); pg.wait_for_timeout(100)
    check(not vis("#s-cmode") and not vis("#s-cpct") and not vis("#s-cchunk") and not vis("#s-sumto") and vis("#s-ckeep"), "tắt tóm tắt: ẩn kiểu nén, % nén, số tin gộp, thời gian chờ tóm tắt")
    pg.click("#s-summarize"); pg.wait_for_timeout(100)
    check(vis("#s-cmode") and vis("#s-cpct") and pg.evaluate("settings.summarize") != False, "bật lại tóm tắt: hiện lại các mục")
    pg.evaluate("closeAll(); openSettings('adv')"); pg.wait_for_timeout(300)
    pg.select_option("#s-antistuckmode", "off"); pg.wait_for_timeout(100)
    check(not vis("#s-stuckevery") and not vis("#s-stuckmodel"), "tắt chống kẹt: ẩn chu kỳ và model kiểm tra")
    pg.select_option("#s-antistuckmode", "llm"); pg.wait_for_timeout(100)
    check(vis("#s-stuckevery") and vis("#s-stuckmodel"), "bật chống kẹt: hiện lại chu kỳ và model kiểm tra")
    pg.evaluate("closeAll(); openSettings('compact')"); pg.wait_for_timeout(300)
    pg.fill("#s-ckeep", "6"); pg.dispatch_event("#s-ckeep", "change"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.compactKeep") == 6, "lưu được 'số tin mới nhất giữ nguyên'")
    pg.evaluate("$('#set-back').click(); settings.compactChunk=10; settings.compactKeep=100; settings.compactMode='claude'; settings.summarize=true; settings.antiStuckMode='llm'; settings.antiStuck=true; saveSettings()")
    check(pg.evaluate("settings.compactChunk") == 10 and pg.evaluate("settings.compactKeep") == 100 and pg.evaluate("DEFAULTS.compactKeep") == 100, "trả cài đặt nén về mặc định (giữ tối thiểu 100 tin)")
    pg.evaluate("closeAll(); openSettings('compact')"); pg.wait_for_timeout(300)
    check(pg.locator("#s-cmode").count() == 1 and pg.evaluate("$('#s-cmode').value") == "claude", "Cài đặt có chọn 'Kiểu nén ngữ cảnh', mặc định kiểu MỚI")
    pg.select_option("#s-cmode", "tier"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.compactMode") == "tier", "chọn lại được kiểu nén cũ (phân tầng)")
    pg.select_option("#s-cmode", "claude"); pg.wait_for_timeout(100)
    pg.fill("#s-cpct", "80"); pg.dispatch_event("#s-cpct", "change"); pg.wait_for_timeout(100)
    check(pg.evaluate("settings.compactMode") == "claude" and pg.evaluate("settings.compactPct") == 80, "lưu được kiểu nén mới + % ngưỡng nén")
    pg.evaluate("$('#set-back').click(); settings.compactPct=100; settings.compactMode='claude'; saveSettings()")

    print("== Giao diện Cài đặt mới (thẻ nhóm, ô chọn xuống dòng, mô tả gọn)")
    pg.evaluate("closeAll(); window.__secCol = {}; settings.secCol = {}; window.__secInit = false; saveSettings(); openSettings('compact')"); pg.wait_for_timeout(400)
    ui = pg.evaluate("""(() => { const r = id => document.querySelector(id).closest('.row');
      const row = r('#s-cmode'), sel = document.querySelector('#s-cmode');
      const cl = document.querySelector('#set-body small.clamp'); const mb = cl && cl.nextElementSibling;
      const h0 = cl ? cl.getBoundingClientRect().height : 0; if (mb) mb.click(); const h1 = cl ? cl.getBoundingClientRect().height : 0;
      const t1 = mb ? mb.textContent : ''; if (mb) mb.click();
      return { stk: row.classList.contains('stk'), selFull: sel.getBoundingClientRect().width > row.getBoundingClientRect().width * 0.8,
        selBelow: sel.getBoundingClientRect().top >= row.querySelector('.rl').getBoundingClientRect().bottom - 1,
        clamp: !!cl, more: !!(mb && mb.classList.contains('rmore')), grows: h1 > h0 + 4, t1: t1, back: mb ? mb.textContent : '',
        ic: document.querySelector('#sec-compact').dataset.ic || '', num: document.querySelector('#s-ckeep').getBoundingClientRect().width < 130 }; })()""")
    check(ui["stk"] and ui["selFull"] and ui["selBelow"], f"ô chọn 'Kiểu nén' nằm dòng riêng dưới tên mục, rộng hết thẻ: {ui}")
    check(ui["clamp"] and ui["more"] and ui["grows"] and ui["t1"] == "Thu gọn" and ui["back"] == "Xem thêm", f"mô tả dài gọn 2 dòng, chạm 'Xem thêm' để mở, 'Thu gọn' để đóng: {ui}")
    check(ui["ic"] != "" and ui["num"], f"tiêu đề nhóm có biểu tượng, ô số gọn bên phải: {ui}")
    pg.evaluate("closeAll(); window.__secCol = {}; window.__secInit = false; openSettings()"); pg.wait_for_timeout(400)
    pg.evaluate("document.querySelector('#set-body').scrollTop = document.querySelector('#sec-perm').offsetTop - 60"); pg.wait_for_timeout(100)
    pg.screenshot(path=f"{SHOTS}/set_1_list.png")
    for sid, name in [("compact", "set_2_compact"), ("adv", "set_3_adv"), ("me", "set_4_me")]:
        pg.evaluate(f"closeAll(); window.__secCol = {{}}; window.__secInit = false; openSettings('{sid}')"); pg.wait_for_timeout(500)
        pg.screenshot(path=f"{SHOTS}/{name}.png")
        pg.evaluate("document.querySelector('#set-body').scrollTop += 600"); pg.wait_for_timeout(100)
        pg.screenshot(path=f"{SHOTS}/{name}_b.png")
    pg.evaluate("settings.theme='dark'; saveSettings(); applyTheme && applyTheme(); closeAll(); window.__secCol = {}; window.__secInit = false; openSettings('compact')"); pg.wait_for_timeout(500)
    pg.screenshot(path=f"{SHOTS}/set_5_dark.png")
    pg.evaluate("settings.theme='auto'; saveSettings(); applyTheme && applyTheme(); closeAll(); settings.secCol = {}; saveSettings()")

    print("== Nút ⚡ tự chạy mọi lệnh (cạnh icon web)")
    pg.evaluate("settings.permission='ask'; saveSettings(); syncAutoBtn(); closeAll()")
    check(pg.locator("#btn-auto").count() == 1 and not pg.locator("#btn-auto.on").count(), "có nút ⚡ cạnh icon web, mặc định tắt")
    pg.evaluate("document.querySelector('#btn-auto').click()")
    check(pg.evaluate("settings.permission") == "auto" and pg.locator("#btn-auto.on").count() == 1, "bấm ⚡ → tự chạy mọi lệnh (permission=auto) + sáng nút")
    pg.evaluate("openSettings()"); pg.wait_for_timeout(200)
    check(not pg.locator("#s-perm.on").count(), "công tắc trong Cài đặt đồng bộ (tắt 'hỏi trước')")
    pg.click("#set-back"); pg.wait_for_timeout(100)
    pg.evaluate("document.querySelector('#btn-auto').click()")
    check(pg.evaluate("settings.permission") == "ask" and not pg.locator("#btn-auto.on").count(), "bấm lại ⚡ → quay về hỏi trước")
    pg.evaluate("settings.permission='auto'; saveSettings()")

    print("== Menu ⋯ trên cùng")
    pg.evaluate("closeAll()")
    check(pg.locator("#btn-more").count() == 1 and pg.evaluate("getComputedStyle(document.querySelector('#btn-new')).display") != "none", "có nút ⋯ và nút Đoạn chat mới (✎) để ngoài")
    check(pg.evaluate("getComputedStyle(document.querySelector('#btn-browser')).display") != "none", "Trình duyệt (🌐) ĐƯA RA top bar cạnh nút tạo phiên mới")
    check(pg.evaluate("getComputedStyle(document.querySelector('#btn-inspect')).display") == "none", "Kiểm tra/Tự chạy vẫn gộp trong menu (ẩn khỏi top bar)")
    pg.click("#btn-more"); pg.wait_for_timeout(180)
    labels = pg.evaluate("Array.from(document.querySelectorAll('.dd-menu .dd-t b')).map(e=>e.textContent)")
    check('Tệp' in labels and 'Trình duyệt' not in labels and 'Tự chạy mọi lệnh' in labels and 'Đoạn chat mới' not in labels, "menu ⋯ gồm Tệp / Kiểm tra / Tự chạy (Trình duyệt đã ra ngoài)")
    pg.click(".dd-mask"); pg.wait_for_timeout(100)

    print("== Số bước tối đa / không giới hạn")
    pg.evaluate("settings.maxSteps=1; settings.unlimitedSteps=false; saveSettings(); chat=newChat(); render()")
    pg.fill("#input", "chạy echo"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đã chạy 1 bước')", timeout=15000)
    check(True, "giới hạn 1 bước → dừng và gợi ý")
    pg.evaluate("openSettings('adv')"); pg.wait_for_timeout(300)
    pg.evaluate("document.getElementById('s-unlim').scrollIntoView()")
    pg.click("#s-unlim"); pg.wait_for_timeout(200)
    check(pg.evaluate("settings.unlimitedSteps") is True and not pg.locator("#row-steps").is_visible(), "bật 'Không giới hạn số bước' → ẩn ô số bước")
    pg.screenshot(path=f"{SHOTS}/18_unlimited.png")
    pg.click("#set-back"); pg.wait_for_timeout(300)
    pg.evaluate("chat=newChat(); render()")
    pg.fill("#input", "chạy echo"); pg.click("#btn-send")
    pg.wait_for_selector(".acts", timeout=15000)
    check("lệnh chạy xong ✓" in pg.locator("#thread").inner_text() and "Đã chạy" not in pg.locator("#thread").inner_text(), "không giới hạn → chạy hết dù maxSteps=1")
    pg.evaluate("settings.maxSteps=60; settings.unlimitedSteps=false; saveSettings()")

    print("== Mô hình đã lưu: chọn / thêm / sửa / xoá")
    pg.evaluate("setActive(window.__pA)")
    pg.click("#btn-model"); pg.wait_for_timeout(350)
    check(pg.locator("#sheet [data-s^='p:']").count() == 2, "sheet liệt kê 2 mô hình đã lưu")
    pg.screenshot(path=f"{SHOTS}/08_models.png")
    pg.click("#sheet [data-s='claude-opus-5-5']"); pg.wait_for_timeout(300)
    check(pg.locator("#model-name").inner_text() == "Opus 5.5", "đổi phiên bản Claude qua sheet")
    pg.click("#btn-model"); pg.wait_for_timeout(350)
    pg.click(f"#sheet [data-s='p:{pg.evaluate('window.__pC')}']"); pg.wait_for_timeout(300)
    check(pg.locator("#model-name").inner_text() == "Máy chủ riêng" and pg.evaluate("apiCfg(settings).base").endswith("/v1"), "chuyển sang mô hình khác qua sheet")
    pg.evaluate("closeAll(); openSettings('models')"); pg.wait_for_timeout(400)
    check(pg.locator("#pf-list .prof").count() == 2 and pg.locator("#pf-list .prof.on").count() == 1, "cài đặt hiển thị danh sách + mô hình đang dùng")
    check(pg.evaluate("!!(document.querySelector('#sec-groups').compareDocumentPosition(document.querySelector('#sec-models')) & Node.DOCUMENT_POSITION_FOLLOWING)"), "cài đặt: mục Nhóm API nằm trên Mô hình AI đã lưu")
    check("sk-a…test" in pg.locator("#pf-list").inner_text(), "key được che (sk-a…test)")
    pg.screenshot(path=f"{SHOTS}/15_models_list.png")
    # thêm mô hình mới
    pg.click("#pf-add"); pg.wait_for_timeout(300)
    pg.select_option("#pf-prov", "deepseek")
    pg.fill("#pf-key", "sk-deep-123456")
    pg.screenshot(path=f"{SHOTS}/16_model_add.png")
    pg.click("#pf-save"); pg.wait_for_timeout(400)
    ps = pg.evaluate("settings.profiles")
    check(len(ps) == 3 and ps[-1]["provider"] == "deepseek" and ps[-1]["model"] == "deepseek-chat" and ps[-1]["key"] == "sk-deep-123456" and pg.evaluate("settings.activeProfile") == ps[-1]["id"], "thêm mô hình DeepSeek (model mặc định) và dùng ngay")
    check(pg.locator("#pf-list .prof").count() == 3, "danh sách cập nhật sau khi thêm")
    # thêm key thứ hai của cùng provider
    pg.evaluate("editProfile(null)"); pg.wait_for_timeout(300)
    pg.select_option("#pf-prov", "deepseek"); pg.fill("#pf-model", "deepseek-reasoner"); pg.fill("#pf-name", "DeepSeek R1 (key 2)"); pg.fill("#pf-key", "sk-deep-999999")
    pg.click("#pf-save"); pg.wait_for_timeout(400)
    check(len(pg.evaluate("settings.profiles")) == 4, "lưu được nhiều mô hình cùng provider")
    # sửa: đổi tên + model, để trống key → giữ key cũ
    did = ps[-1]["id"]
    pg.click(f"#pf-list [data-pedit='{did}']"); pg.wait_for_timeout(300)
    check("Đã lưu: sk-d…3456" in pg.locator("#sheet").inner_text(), "form sửa hiện key đã lưu (che)")
    pg.fill("#pf-name", "DeepSeek chính"); pg.fill("#pf-model", "deepseek-v4"); pg.fill("#pf-ctx", "131072")
    pg.click("#pf-save"); pg.wait_for_timeout(400)
    d = pg.evaluate(f"settings.profiles.find(p=>p.id=='{did}')")
    check(d["name"] == "DeepSeek chính" and d["model"] == "deepseek-v4" and d["key"] == "sk-deep-123456" and d["ctx"] == 131072, "sửa tên/model/ngữ cảnh, giữ key cũ")
    check("DeepSeek chính" in pg.locator("#pf-list").inner_text(), "danh sách hiện tên mới")
    # xoá (tự xác nhận)
    pg.on("dialog", lambda dlg: dlg.accept())
    act = pg.evaluate("settings.activeProfile")
    pg.click(f"#pf-list [data-pdel='{act}']"); pg.wait_for_selector(".cfm-mask", timeout=3000); pg.click("#cfm-ok"); pg.wait_for_timeout(400)
    check(len(pg.evaluate("settings.profiles")) == 3 and pg.evaluate("settings.profiles.some(p=>p.id==settings.activeProfile)"), "xoá mô hình đang dùng → tự chuyển sang mô hình khác")
    pg.evaluate("document.getElementById('sec-models').scrollIntoView()"); pg.wait_for_timeout(200)
    pg.screenshot(path=f"{SHOTS}/17_models_after.png")
    # chuyển cấu hình cũ
    mig = pg.evaluate("""(() => { const bak = JSON.stringify(settings);
      settings = Object.assign({}, settings, { profilesV1: false, profiles: [], activeProfile: null, provider: 'deepseek', keys: { anthropic: 'sk-ant-old', deepseek: 'sk-ds-old' }, models: { deepseek: 'deepseek-chat' }, baseUrls: {}, ctx: { deepseek: 65536 } });
      migrateProfiles(); const r = { n: settings.profiles.length, act: apiCfg(settings) };
      settings = JSON.parse(bak); saveSettings(); return r; })()""")
    check(mig["n"] == 2 and mig["act"]["provider"] == "deepseek" and mig["act"]["key"] == "sk-ds-old" and mig["act"]["ctx"] == 65536, "chuyển cấu hình cũ (mỗi provider 1 key) sang danh sách mô hình")
    pg.evaluate("closeAll(); setActive(window.__pA)")
    pg.evaluate("openSettings('linux')"); pg.wait_for_timeout(400)
    pg.click("#lx-test")
    pg.wait_for_function("document.querySelector('#lx-out').innerText.includes('Linux tích hợp hoạt động')", timeout=10000)
    check(True, "nút 'Chạy lệnh thử' Linux")
    pg.screenshot(path=f"{SHOTS}/09_settings_linux.png")
    pg.evaluate("document.querySelector('#set-body').scrollTop=0")
    pg.screenshot(path=f"{SHOTS}/10_settings_top.png")

    print("== Cửa sổ nổi khi điều khiển máy (overlay)")
    pg.evaluate("closeAll(); setActive(window.__pA); settings.permission='auto'; saveSettings(); chat=newChat(); render(); window.__ov=null")
    # dùng mock SSE chậm để lượt còn đang chạy
    ANTH[0:0] = ["SLOW"]
    pg.fill("#input", "điều khiển giúp tôi"); pg.click("#btn-send")
    pg.wait_for_function("Object.keys(runs).length > 0", timeout=10000)
    # app hiện → không có overlay
    pg.evaluate("syncOverlay()")
    check(pg.evaluate("window.__ov && window.__ov.show") == False, "app đang hiện → không bật cửa sổ nổi")
    # giả lập app bị ẩn (Octopus chạy nền khi điều khiển app khác)
    pg.evaluate("Object.defineProperty(document,'hidden',{configurable:true,get:()=>true}); document.dispatchEvent(new Event('visibilitychange'))")
    check(pg.evaluate("window.__ov && window.__ov.show") == True and len(pg.evaluate("window.__ov.status")) > 0, "chạy nền → bật cửa sổ nổi kèm trạng thái")
    # nút Dừng của overlay
    pg.evaluate("window.__stopRun()")
    pg.wait_for_function("Object.keys(runs).length === 0", timeout=10000)
    pg.evaluate("syncOverlay()")
    check(pg.evaluate("window.__ov.show") == False, "nút Dừng tắt lượt + ẩn cửa sổ nổi")
    pg.evaluate("Object.defineProperty(document,'hidden',{configurable:true,get:()=>false}); setActive(window.__pC)")

    print("== Ngữ cảnh nhỏ (llama-server 4096 token)")
    pg.evaluate("settings.summarize=false; saveSettings()")   # test riêng lớp cắt/tràn, tắt tóm tắt tự động
    hist = "[" + ",".join(f"{{role:'user',content:[{{type:'text',text:'câu hỏi {k} ' + 'a'.repeat(900)}}]}},{{role:'assistant',content:[{{type:'text',text:'trả lời {k} ' + 'b'.repeat(900)}}]}}" for k in range(30)) + "]"
    for label, prefix in (("A: tự nhận n_ctx qua /props", "small"), ("B: không có /props → học từ lỗi 'error:' trong stream", "noprops")):
        pg.evaluate(f"closeAll(); window.__pS = upsertProfile({{id:'small', provider:'custom', baseUrl:'http://127.0.0.1:{MOCK}/{prefix}/v1', model:'m', key:'k', ctx:0}}, true).id; chat=newChat(); chat.messages={hist}; render()")
        n0 = len(REQS)
        pg.fill("#input", "câu hỏi mới nhất"); pg.click("#btn-send")
        pg.wait_for_function("document.querySelector('#thread').innerText.includes('Vừa ngữ cảnh')", timeout=30000)
        reqs = [b for (path, b, h) in REQS[n0:] if path.startswith(f"/{prefix}/")]
        last = reqs[-1]["messages"]
        check(len(json.dumps(last, ensure_ascii=False)) // 4 <= 4096 and "câu hỏi mới nhất" in json.dumps(last[-1], ensure_ascii=False), f"{label} — vừa ngữ cảnh, giữ tin nhắn mới nhất ({len(reqs)} lần gửi)")
        check(pg.locator(".card.err").count() == 0, f"{label} — không báo lỗi cho người dùng")
        # mặc định preTrim=off: lần gửi ĐẦU gửi đủ lịch sử (có lượt cũ nhất), chỉ cắt ở các lần gửi lại sau khi máy chủ báo tràn
        check("câu hỏi 0 " in json.dumps(reqs[0], ensure_ascii=False) and len(reqs) >= 2, f"{label} — không cắt trước: lần gửi đầu đủ lịch sử rồi mới cắt khi tràn")

    # Bật "Cắt gọt trước khi gửi" → lần gửi đầu đã bị cắt sẵn (không còn lượt cũ nhất)
    pg.evaluate(f"settings.preTrim=true; saveSettings(); closeAll(); window.__pS = upsertProfile({{id:'small', provider:'custom', baseUrl:'http://127.0.0.1:{MOCK}/small/v1', model:'m', key:'k', ctx:0}}, true).id; chat=newChat(); chat.messages={hist}; render()")
    n0 = len(REQS)
    pg.fill("#input", "câu hỏi mới nhất"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Vừa ngữ cảnh')", timeout=30000)
    reqs = [b for (path, b, h) in REQS[n0:] if path.startswith("/small/")]
    check("câu hỏi 0 " not in json.dumps(reqs[0], ensure_ascii=False), "bật Cắt gọt trước: lần gửi đầu đã cắt sẵn (bỏ lượt cũ nhất)")
    pg.evaluate("settings.preTrim=false; settings.summarize=true; saveSettings()")

    print("== Nén có tóm tắt (summarization on compaction) — kiểu CŨ (phân tầng)")
    pg.evaluate("settings.compactMode='tier'; saveSettings()")
    pg.evaluate("settings.compactChunk=10; settings.compactKeep=10; saveSettings()")
    pg.evaluate(f"settings.permission='auto'; closeAll(); window.__pS = upsertProfile({{id:'small', provider:'custom', baseUrl:'http://127.0.0.1:{MOCK}/small/v1', model:'m', key:'k', ctx:0}}, true).id; chat=newChat(); chat.messages={hist}; render()")
    n0 = len(REQS)
    pg.fill("#input", "làm tiếp"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Vừa ngữ cảnh')", timeout=30000)
    wait_idle(pg)
    check(pg.evaluate("chat.messages.some(m=>m.summary && !m.pin && m.from>0)") == True, "nén: có ghi chú tóm tắt kèm số tin #a–#b")
    check(pg.evaluate("chat.messages.filter(m=>!m.summary).length") >= 61 and pg.evaluate("chat.messages.some(m=>m.folded)"), "nén KHÔNG xoá tin nào: 60 tin cũ vẫn còn (đánh dấu đã nén)")
    check("câu hỏi 0 " in pg.evaluate("document.querySelector('#thread').textContent"), "tin gốc đã nén vẫn giữ (thu gọn trong mục nén, bấm mở lại)")
    check("câu hỏi 0 " not in pg.locator("#thread").inner_text(), "tin đã nén được thu gọn (không hiện tràn ra ngoài)")
    check(pg.evaluate("!!document.querySelector('#thread .note.compact .folded-orig')"), "mục nén chứa tin gốc để mở ra xem")
    check("🗜" in pg.locator("#thread").inner_text(), "ghi chú tóm tắt hiện cho người dùng")
    did_sum = any(("bộ nén ngữ cảnh" in json.dumps(b, ensure_ascii=False) or "context compressor" in json.dumps(b, ensure_ascii=False)) for (p, b, h) in REQS[n0:])
    check(did_sum, "có gọi model để tóm tắt khi nén")
    check(bool(pg.evaluate("inspOf(chat).events.some(e=>e.kind==='compact' && e.body && e.body.length>0)")), "sự kiện nén (xem được bản tóm tắt) được ghi vào Kiểm tra")
    check(bool(pg.evaluate(r"inspOf(chat).events.some(e=>e.kind==='compact' && /Đã nén tin nhắn #\d+–#\d+/.test(e.text))")), "Kiểm tra ghi RÕ nén từ đoạn nào đến đoạn nào (#a–#b)")
    check(bool(pg.evaluate(r"inspOf(chat).events.some(e=>e.kind==='compact' && /📍 Lần này nén: #\d+/.test(e.body))")), "nội dung sự kiện nén liệt kê các đoạn đã nén")

    # Giới hạn token prompt → ép tóm tắt để prompt không vượt mức, dù máy chủ còn chứa được
    pg.evaluate(f"settings.promptLimit=2000; settings.summarize=true; closeAll(); window.__pS = upsertProfile({{id:'small', provider:'custom', baseUrl:'http://127.0.0.1:{MOCK}/small/v1', model:'m', key:'k', ctx:0}}, true).id; chat=newChat(); chat.messages={hist}; render()")
    n0 = len(REQS)
    pg.fill("#input", "làm tiếp nữa"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Vừa ngữ cảnh')", timeout=30000)
    wait_idle(pg)
    sent = [b for (p, b, h) in REQS[n0:] if p.startswith("/small/") and "bộ nén" not in json.dumps(b, ensure_ascii=False) and "context compressor" not in json.dumps(b, ensure_ascii=False)]
    tok = max(len(json.dumps([m for m in b.get("messages", []) if m.get("role") != "system"], ensure_ascii=False)) for b in sent) / 2.6 if sent else 0   # system prompt là phần cố định, nén không bớt được
    check(tok <= 2000 * 1.3, f"giới hạn token prompt: prompt gửi đi nằm trong mức (~{int(tok)} token)")
    check(all("trả lời 0 " not in json.dumps(b, ensure_ascii=False) and "a" * 400 not in json.dumps(b, ensure_ascii=False) for b in sent), "vượt giới hạn → lượt cũ nhất đã được tóm tắt, không gửi nguyên (chỉ ghim ngắn yêu cầu gốc)")
    check(bool(pg.evaluate("inspOf(chat).events.some(e=>e.kind==='compact')")), "có sự kiện nén khi vượt giới hạn token")

    # Nén PHÂN TẦNG: nhiều tóm tắt cấp 1 dồn lại được gộp thành tóm tắt cấp 2
    pg.evaluate("""setActive(window.__pA); settings.permission='auto'; settings.summarize=true; settings.promptLimit=2000; chat=newChat();
        var m=[];
        for (var k=0;k<10;k++) m.push({role:'user', summary:true, level:1, ts:Date.now()+k, content:[{type:'text', text:'[TÓM TẮT] cụm '+k+' đã làm việc'}]});
        for (var j=0;j<12;j++){ m.push({role:'user', content:[{type:'text', text:'tin thô '+j+' '+'x'.repeat(60)}]}); m.push({role:'assistant', content:[{type:'text', text:'đáp '+j}]}); }
        chat.messages=m; render();""")
    ANTH[0:0] = [a_msg([a_text(0, "Xong gộp")], "end_turn")]
    pg.fill("#input", "làm tiếp"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Xong gộp')", timeout=20000)
    wait_idle(pg)
    check(bool(pg.evaluate("chat.messages.some(m=>m.summary && m.level===2)")), "nén phân tầng: 10 tóm tắt cấp 1 được gộp thành tóm tắt cấp 2")

    # Chọn lọc khi đưa vào prompt: mỗi tầng chỉ lấy 10 bản MỚI NHẤT; tự cắt giữ tối thiểu 10 tin mới nhất; ghim yêu cầu gốc
    r = pg.evaluate("""(() => {
        var m=[{role:'user', summary:true, pin:true, level:0, content:[{type:'text', text:'[📌 YÊU CẦU] quét mạng nội bộ'}]}];
        for (var k=0;k<14;k++) m.push({role:'user', summary:true, level:1, content:[{type:'text', text:'[TÓM TẮT] cụm#'+k+' '+'z'.repeat(400)}]});
        m.push({role:'user', content:[{type:'text', text:'tiếp'}]});
        for (var i=0;i<15;i++){ m.push({role:'assistant', content:[{type:'tool_use', id:'q'+i, name:'bash', input:{command:'echo '+i}}]}); m.push({role:'user', content:[{type:'tool_result', tool_use_id:'q'+i, content:'kq'+i+' '+'y'.repeat(300)}]}); }
        var all = JSON.stringify(buildContext(m, Infinity, {keep:10, cap:10}));
        var tight = buildContext(m, 9000, {keep:10, cap:10}), tj = JSON.stringify(tight);
        var raws = tight.filter(x => !(x.content||[]).some(b => b.type==='text' && /TÓM TẮT|YÊU CẦU/.test(b.text||'')));
        return {old: all.includes('cụm#3 '), newest: all.includes('cụm#4 ') && all.includes('cụm#13 '),
                pin: tj.includes('YÊU CẦU'), raws: raws.length, last: tj.includes('kq14'), cont: tj.includes('KHÔNG làm lại')};
    })()""")
    check(not r["old"] and r["newest"], "prompt chỉ lấy 10 tóm tắt MỚI NHẤT của mỗi tầng (bỏ bản cũ hơn)")
    check(r["raws"] >= 10 and r["last"], f"tự cắt: vẫn giữ tối thiểu 10 tin mới nhất ({r['raws']} tin)")
    check(r["pin"] and r["cont"], "vượt giới hạn: bỏ tóm tắt cũ trước, giữ ghi chú yêu cầu gốc + lời nhắc không làm lại")
    pg.evaluate("""chat=newChat(); var m=[{role:'user', content:[{type:'text', text:'Hãy quét cổng 10.0.0.5'}]}];
        for (var j=0;j<14;j++){ m.push({role:'assistant', content:[{type:'text', text:'đáp '+j+' '+'w'.repeat(200)}]}); m.push({role:'user', content:[{type:'text', text:'tiếp '+j}]}); }
        chat.messages=m; settings.promptLimit=1500; render();""")
    ANTH[0:0] = [a_msg([a_text(0, "Xong ghim")], "end_turn")]
    pg.fill("#input", "làm tiếp"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Xong ghim')", timeout=20000)
    wait_idle(pg)
    check(bool(pg.evaluate("chat.messages.some(m=>m.pin && /quét cổng 10.0.0.5/.test(m.content[0].text))")), "yêu cầu người dùng bị nén được ghim nguyên văn (📌)")
    check(pg.evaluate("chat.messages.filter(m=>!m.summary && !m.folded).length") >= 10, "sau khi nén vẫn còn ≥ 10 tin mới nhất chưa nén")

    print("== Nén gộp theo cụm ~N tin (hội thoại kiểu agent, không ra #n–#n)")
    r = pg.evaluate("""(async () => {
        var chat2 = newChat(); chat2.messages.push({role:'user', ts:1, content:[{type:'text', text:'Giải mã app tìm VIP'}]});
        for (var i=0;i<26;i++){ chat2.messages.push({role:'assistant', content:[{type:'text', text:'buoc '+i},{type:'tool_use', id:'t'+i, name:'bash', input:{command:'echo '+i}}]});
            chat2.messages.push({role:'user', content:[{type:'tool_result', tool_use_id:'t'+i, content:'ket qua '+i+' '+'z'.repeat(400)}]}); }
        var run = new AgentRun(chat2, Object.assign({}, settings, {compactMode:'tier', summarize:true, promptLimit:3000, compactChunk:10, compactKeep:10}), {});
        run.summarize = async () => 'TÓM TẮT';
        for (var p=0;p<8;p++) await run.maybeCompact({maxTokens:4096}, 200000, 2000);
        var notes = chat2.messages.filter(m=>m.summary && !m.pin).map(m=>({from:m.from, to:m.to, lvl:m.level}));
        return {notes: notes, spans: notes.map(n=>n.to-n.from+1), total: History.list(chat2).length,
                folded: chat2.messages.filter(m=>m.folded).length, live: chat2.messages.filter(m=>!m.summary && !m.folded).length};
    })()""")
    singles = [n for n in r["notes"] if n["to"] == n["from"]]
    check(len(singles) == 0 and max(r["spans"]) >= 8, f"nén gộp nhiều tin mỗi lần (cụm {r['spans']}), KHÔNG ra #n–#n")
    tos = [n["to"] for n in r["notes"]]; froms = [n["from"] for n in r["notes"]]
    contiguous = all(froms[i] == tos[i-1] + 1 for i in range(1, len(r["notes"])) if r["notes"][i]["lvl"] == r["notes"][i-1]["lvl"])
    check(contiguous, "các cụm nén liền mạch, không chồng lấn (cụm sau nối tiếp cụm trước)")
    check(r["total"] == 53 and r["folded"] > 0, f"không mất tin nào sau nhiều lần nén ({r['total']} tin còn đủ)")

    # Bộ tóm tắt phải nhận được LỆNH + KẾT QUẢ (không chỉ text) — lỗi cũ: textOf bỏ qua tool_use/tool_result
    r = pg.evaluate("""(() => { var run = new AgentRun(newChat(), settings, {});
        var m = [{role:'assistant', content:[{type:'tool_use', id:'c1', name:'bash', input:{command:'nmap -p443 10.0.0.9'}}]},
                 {role:'user', content:[{type:'tool_result', tool_use_id:'c1', content:'443/tcp open https'}]}];
        return m.map(x => History.who(x)+': '+History.text(x)).join(' | '); })()""")
    check("nmap -p443 10.0.0.9" in r and "443/tcp open" in r, "nội dung đưa cho bộ tóm tắt có cả LỆNH và KẾT QUẢ (không còn trống)")
    # Tự trích thông tin: bản nén LUÔN chứa lệnh + kết quả dù model tóm tắt yếu/trống
    r2 = pg.evaluate("""(() => { var run = new AgentRun(newChat(), settings, {});
        var chunk = [{role:'assistant', content:[{type:'tool_use', id:'c9', name:'bash', input:{command:'grep -r VIP /root/dec'}}]},
                     {role:'user', content:[{type:'tool_result', tool_use_id:'c9', content:'found isVip in app.so line 42'}]}];
        return run._factsOf(chunk); })()""")
    check("grep -r VIP /root/dec" in r2 and "found isVip" in r2, "bản nén tự trích LỆNH + KẾT QUẢ (không phụ thuộc model tóm tắt)")
    # Mỗi sự kiện nén trong Kiểm tra chỉ hiện ĐÚNG phần nó nén (không kèm các bản tóm tắt cũ khác)
    r9 = pg.evaluate("""(async () => {
        var c = newChat(); var events = [];
        for (var i=0;i<40;i++){ c.messages.push({role:'assistant', content:[{type:'text', text:'phân tích dài cụm '+i+' '+'y'.repeat(60)}]}); c.messages.push({role:'user', content:[{type:'text', text:'ok'+i}]}); }
        var run = new AgentRun(c, {compactMode:'tier', summarize:true, promptLimit:3000, compactChunk:10, compactKeep:10}, {onDebug:(k,t,d,b)=>events.push({k:k,t:t,b:b})});
        run.summarize = async () => 'TÓM';
        for (var p=0;p<4;p++) await run.maybeCompact({maxTokens:4096}, 200000, 2000);
        var two = events.filter(e=>/Đã nén tin nhắn #/.test(e.t)).slice(0,2);
        return two.map(e=>({t:e.t, nRanges:(e.b.match(/tin #\d+–#\d+/g)||[]).length})); })()""")
    check(len(r9) >= 2 and all(e["nRanges"] <= 2 for e in r9), "mỗi sự kiện nén chỉ hiện phần nó nén, không liệt kê lại mọi tóm tắt cũ")
    # (1) Nén RẺ trước: cụm toàn lệnh/kết quả (không có phân tích) → KHÔNG gọi model, nén bằng facts
    r4 = pg.evaluate("""(async () => {
        var c = newChat();
        for (var i=0;i<24;i++){ c.messages.push({role:'assistant', content:[{type:'tool_use', id:'t'+i, name:'bash', input:{command:'echo '+i}}]}); c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id:'t'+i, content:'out'+i+' '+'z'.repeat(300)}]}); }
        var called = 0; var run = new AgentRun(c, {compactMode:'tier', summarize:true, promptLimit:3000, compactChunk:10, compactKeep:10}, {});
        run.summarize = async () => { called++; return 'SUM'; };
        for (var p=0;p<3;p++) await run.maybeCompact({maxTokens:4096}, 200000, 2000);
        var note = c.messages.find(m=>m.summary && !m.pin);
        return {called: called, facts: !!note && /Lệnh\/thao tác đã chạy/.test(note.content[0].text)}; })()""")
    check(r4["called"] == 0 and r4["facts"], "cụm toàn lệnh → nén RẺ bằng facts, không gọi model")
    # cụm có phân tích dài → có gọi model
    r5 = pg.evaluate("""(async () => {
        var c = newChat();
        for (var i=0;i<24;i++){ c.messages.push({role:'assistant', content:[{type:'text', text:'Phân tích chi tiết bước '+i+': '+'lý do '.repeat(40)}]}); c.messages.push({role:'user', content:[{type:'text', text:'ừ '+i}]}); }
        var called = 0; var run = new AgentRun(c, {compactMode:'tier', summarize:true, promptLimit:3000, compactChunk:10, compactKeep:10}, {});
        run.summarize = async () => { called++; return 'TÓM'; };
        for (var p=0;p<2;p++) await run.maybeCompact({maxTokens:4096}, 200000, 2000);
        return called; })()""")
    check(r5 > 0, "cụm có phân tích dài → vẫn gọi model tóm tắt")
    # (2) Circuit breaker: tóm tắt trống 2 lần → _sumBroken, vẫn nén tiếp bằng facts
    r6 = pg.evaluate("""(async () => {
        var c = newChat();
        for (var i=0;i<24;i++){ c.messages.push({role:'assistant', content:[{type:'text', text:'phân tích '+'x'.repeat(220)},{type:'tool_use', id:'b'+i, name:'bash', input:{command:'ls'+i}}]}); c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id:'b'+i, content:'kq'+i}]}); }
        var called = 0; var run = new AgentRun(c, {compactMode:'tier', summarize:true, promptLimit:3000, compactChunk:10, compactKeep:10}, {});
        run.summarize = async () => { called++; return ''; };
        for (var p=0;p<5;p++) await run.maybeCompact({maxTokens:4096}, 200000, 2000);
        return {broken: !!c._sumBroken, called: called, notes: c.messages.filter(m=>m.summary && !m.pin).length}; })()""")
    check(r6["broken"] and r6["called"] <= 3 and r6["notes"] >= 1, f"circuit breaker: model lỗi 2 lần thì ngừng gọi (gọi {r6['called']} lần), vẫn nén bằng facts")
    # (3) Giới hạn độ sâu gộp tầng: không tạo cấp 4
    r7 = pg.evaluate("""(async () => {
        var c = newChat(); c.messages = [];
        for (var i=0;i<10;i++) c.messages.push({role:'user', summary:true, level:3, from:i*10+1, to:i*10+10, ts:i, content:[{type:'text', text:'[TÓM TẮT CẤP 3] cụm '+i}]});
        var run = new AgentRun(c, {}, {}); run.summarize = async () => 'G';
        var merged = await run._mergeLevel({maxTokens:4096}, 10);
        return {merged: merged, lv4: c.messages.some(m=>m.summary && (m.level||1) >= 4)}; })()""")
    check(r7["merged"] == False and r7["lv4"] == False, "không gộp quá cấp 3 (chống context collapse)")
    # (4) Kết quả công cụ rỗng → marker
    r8 = pg.evaluate("""(() => { var m = [{role:'user', content:[{type:'text', text:'chạy đi'}]},
        {role:'assistant', content:[{type:'tool_use', id:'e1', name:'bash', input:{command:'true'}}]},
        {role:'user', content:[{type:'tool_result', tool_use_id:'e1', content:''}]}];
        return JSON.stringify(buildContext(m, Infinity, {keep:10, cap:10})); })()""")
    check("không có kết quả" in r8, "kết quả công cụ rỗng được thay bằng marker (không bị hiểu nhầm là hết lượt)")
    # Tin tự-kiểm-tra (hidden) của LƯỢT CŨ không được đưa vào prompt nữa (vẫn lưu lịch sử)
    r3 = pg.evaluate("""(() => {
        var m = [
          {role:'user', content:[{type:'text', text:'việc 1'}]},
          {role:'assistant', content:[{type:'text', text:'đáp 1'}]},
          {role:'user', hidden:true, content:[{type:'text', text:'[Tự kiểm tra] xong chưa CU1'}]},
          {role:'assistant', hidden:true, content:[{type:'text', text:'rồi xong CU1'}]},
          {role:'user', content:[{type:'text', text:'việc 2 MỚI'}]},
          {role:'assistant', content:[{type:'text', text:'đáp 2'}]},
          {role:'user', hidden:true, content:[{type:'text', text:'[Tự kiểm tra] xong chưa CU2'}]}
        ];
        return JSON.stringify(buildContext(m, Infinity, {keep:10, cap:10}));
    })()""")
    check("CU1" not in r3, "tin tự-kiểm-tra của lượt CŨ bị loại khỏi prompt")
    check("CU2" in r3, "tin tự-kiểm-tra của lượt ĐANG chạy vẫn giữ (để nối mạch)")
    check("việc 1" in r3 and "việc 2 MỚI" in r3, "các tin thật của mọi lượt vẫn còn trong prompt")

    pg.evaluate("settings.compactMode='claude'; saveSettings()")
    print("== Kiểu nén MỚI (giống Claude): dọn kết quả cũ → MỘT bản tóm tắt → lần sau gộp lại")
    check(pg.evaluate("DEFAULTS.compactMode") == "claude", "mặc định dùng kiểu nén mới")
    r = pg.evaluate("""(async () => {
        function mk(n, big){ var c = newChat(); c.messages.push({role:'user', ts:1, content:[{type:'text', text:'Cài nginx trên 10.0.0.5'}]});
          for (var i=0;i<n;i++){ c.messages.push({role:'assistant', content:[{type:'text', text:'bước '+i},{type:'tool_use', id:'t'+i, name:'bash', input:{command:'cat /var/log/f'+i+'.log'}}]});
            c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id:'t'+i, content:'dòng '+i+' '+'x'.repeat(big)}]}); }
          return c; }
        var o = {};
        // 1) bước rẻ: chỉ dọn kết quả công cụ cũ là đủ → không gọi model
        var c = mk(10, 3000), ev = [], called = 0;
        var run = new AgentRun(c, {summarize:true, promptLimit:11000}, {onDebug:(k,t,d,b)=>ev.push(t)});
        run._ccSummarize = async () => { called++; return 'SUM'; };
        await run.maybeCompact({maxTokens:4096}, 200000, 2000);
        o.cleared = c.messages.filter(m=>m.ccCleared).length; o.called1 = called; o.sum1 = c.messages.filter(m=>m.summary).length;
        o.orig = c.messages[2].content[0].content.length;
        o.stub = JSON.stringify(buildContext(c.messages, Infinity, {keep:10, cap:10})).includes('Đã dọn kết quả cũ');
        o.ev1 = ev.join(' | ');
        // 2) vẫn vượt → nén đầy đủ một lần: MỘT bản tóm tắt, giữ nguyên các tin gần nhất
        c = mk(20, 3000); ev = []; called = 0;
        run = new AgentRun(c, {summarize:true, promptLimit:3000}, {onDebug:(k,t,d,b)=>ev.push({t:t, d:d, b:b})});
        run._ccSummarize = async (cfg, prev, text) => { called++; return 'TÓM TẮT A'; };
        await run.maybeCompact({maxTokens:4096}, 200000, 2000);
        o.active2 = c.messages.filter(m=>m.summary && !m.superseded).length; o.called2 = called;
        o.folded2 = c.messages.filter(m=>m.folded).length; o.live2 = c.messages.filter(m=>!m.summary && !m.folded).length;
        o.total2 = History.list(c).length; o.lastKept = !c.messages[c.messages.length-1].folded;
        o.ev2 = ev.filter(e=>/Nén kiểu mới/.test(e.t)).map(e=>({t:e.t, d:e.d, b:e.b}));
        o.ctx2 = JSON.stringify(buildContext(c.messages, Infinity, {keep:10, cap:10}));
        o.info = c._ctxInfo;
        // 3) lần sau: gộp bản cũ + tin mới thành MỘT bản mới (không chồng tầng)
        for (var i=20;i<40;i++){ c.messages.push({role:'assistant', content:[{type:'tool_use', id:'u'+i, name:'bash', input:{command:'ls '+i}}]}); c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id:'u'+i, content:'y'.repeat(400)}]}); }
        var run2 = new AgentRun(c, {summarize:true, promptLimit:3000}, {}); var prevSeen = '';
        run2._ccSummarize = async (cfg, prev, text) => { prevSeen += ' | ' + prev; return 'TÓM TẮT B'; };
        await run2.maybeCompact({maxTokens:4096}, 200000, 2000);
        o.active3 = c.messages.filter(m=>m.summary && !m.superseded).length; o.super3 = c.messages.filter(m=>m.superseded).length;
        o.prev3 = prevSeen; o.ctx3 = JSON.stringify(buildContext(c.messages, Infinity, {keep:10, cap:10}));
        chat = c; render(); o.boxes = document.querySelectorAll('#thread details.note.compact').length;
        // 4) nén một lần mà VẪN đầy (một tin còn giữ quá dài) → cắt đầu + cuối, không lặp
        c = mk(3, 5); c.messages.push({role:'assistant', content:[{type:'text', text:'z'.repeat(60000)}]}); c.messages.push({role:'user', content:[{type:'text', text:'tiếp đi'}]});
        ev = []; called = 0; run = new AgentRun(c, {summarize:true, promptLimit:3000}, {onDebug:(k,t,d,b)=>ev.push(t+' || '+d)});
        run._ccSummarize = async () => { called++; return 'S'; };
        await run.maybeCompact({maxTokens:4096}, 200000, 2000, true);
        o.clip = JSON.stringify(buildContext(c.messages, Infinity, {keep:10, cap:10}));
        o.ev4 = ev.join(' | '); o.called4 = called;
        // gọi lại ngay (không có tin mới) → KHÔNG nén lại
        called = 0; await run.maybeCompact({maxTokens:4096}, 200000, 2000); o.again = called;
        return o; })()""")
    check(r["cleared"] >= 3 and r["called1"] == 0 and r["sum1"] == 0, f"bước rẻ: dọn {r['cleared']} kết quả công cụ cũ, chưa cần gọi model tóm tắt")
    check(r["orig"] > 3000 and r["stub"], "kết quả cũ đã dọn chỉ gửi một dòng tóm lược, bản gốc vẫn lưu đủ")
    check("Dọn" in r["ev1"], "Kiểm tra ghi bước dọn kết quả cũ")
    check(r["active2"] == 1 and r["called2"] >= 1 and r["folded2"] > 0 and r["lastKept"], f"vẫn vượt → MỘT bản tóm tắt cho phần cũ, giữ {r['live2']} tin gần nhất")
    check(r["total2"] == 41, "nén kiểu mới không xoá tin nào")
    check(len(r["ev2"]) == 1 and "→" in r["ev2"][0]["t"] and "TÓM TẮT A" in r["ev2"][0]["b"], "Kiểm tra ghi số token trước → sau và xem được bản tóm tắt")
    check("TÓM TẮT A" in r["ctx2"] and "dòng 0 " not in r["ctx2"] and "dòng 5 " not in r["ctx2"], "prompt gửi bản tóm tắt thay cho tin cũ")
    check(r["info"]["mode"] == "claude" and r["info"]["reserve"] > 0, "ghi ngưỡng thật kèm phần dành cho câu trả lời")
    check(r["active3"] == 1 and r["super3"] == 1 and "TÓM TẮT A" in r["prev3"], "lần nén sau gộp bản cũ + tin mới thành MỘT bản (không chồng tầng)")
    check("TÓM TẮT B" in r["ctx3"] and "TÓM TẮT A" not in r["ctx3"], "prompt chỉ gửi bản tóm tắt mới nhất")
    check(r["boxes"] == 1, "giao diện chỉ hiện một mục nén (bản cũ đã gộp không hiện riêng)")
    check("đã cắt" in r["clip"] and "z" * 60000 not in r["clip"], "nén xong vẫn đầy → tin quá dài chỉ gửi đầu + cuối (bản đủ vẫn lưu)")
    check("Vẫn đầy sau khi nén" in r["ev4"], "Kiểm tra ghi từng bước xử lý khi nén xong vẫn đầy")
    check(r["again"] == 0, "không nén lặp lại khi chưa có tin mới")
    # "Số tin mới nhất giữ nguyên" là mức TỐI THIỂU: còn chỗ thì giữ thêm, không cố định
    r = pg.evaluate("""(async () => {
        function mk(){ var c = newChat(); for (var i=0;i<80;i++){ c.messages.push({role:'user', content:[{type:'text', text:'hỏi '+i+' '+'q'.repeat(120)}]}); c.messages.push({role:'assistant', content:[{type:'text', text:'đáp '+i+' '+'a'.repeat(120)}]}); } return c; }
        var out = {};
        for (var keep of [20, 60]) {
          var c = mk(); var run = new AgentRun(c, {summarize:true, promptLimit:9000, compactKeep:keep}, {});
          run._ccSummarize = async () => 'S';
          await run.maybeCompact({maxTokens:4096}, 200000, 2000);
          out['k' + keep] = c.messages.filter(m=>!m.summary && !m.folded).length;
        }
        return out; })()""")
    check(r["k20"] > 20, f"đặt tối thiểu 20 tin mà còn chỗ → giữ thêm ({r['k20']} tin)")
    check(r["k60"] >= 60, f"đặt tối thiểu 60 tin → giữ đủ ít nhất 60 ({r['k60']} tin)")
    # Khi đầy: bỏ BẢN NÉN CŨ trước để vẫn giữ đủ số tin tối thiểu đã cài
    r = pg.evaluate("""(() => {
        var m = []; for (var k=0;k<5;k++) m.push({role:'user', summary:true, level:1, content:[{type:'text', text:'[TÓM TẮT] cụm'+k+' '+'s'.repeat(2000)}]});
        for (var i=0;i<30;i++){ m.push({role:'user', content:[{type:'text', text:'hỏi '+i+' '+'q'.repeat(280)}]}); m.push({role:'assistant', content:[{type:'text', text:'đáp '+i+' '+'a'.repeat(280)}]}); }
        var log = []; var out = buildContext(m, 20*320+500, {keep:20, cap:10, log:log}); var j = JSON.stringify(out);
        return {n: out.length, sums: j.includes('cụm'), first: j.includes('hỏi 20 '), log: log.join(' | ')}; })()""")
    check(r["n"] >= 20 and r["first"] and not r["sums"], f"khi đầy: bỏ bản nén cũ trước, vẫn giữ đủ 20 tin tối thiểu ({r['n']} tin)")
    check("Bỏ 5 bản nén cũ" in r["log"], "ghi lại từng bước cắt (để hiện trong Kiểm tra)")
    pg.evaluate("chat=newChat(); render()")

    print("== Tự nhớ lại tin cũ (thiết kế lại)")
    r = pg.evaluate("""(() => {
        var c = newChat(); c.messages.push({role:'user', content:[{type:'text', text:'Cấu hình proxy cho web'}]});
        c.messages.push({role:'assistant', content:[{type:'text', text:'Đã đặt upstream backend_pool ở cổng 8443 trong /etc/nginx/conf.d/pool.conf'}]});
        for (var i=0;i<30;i++){ c.messages.push({role:'assistant', content:[{type:'text', text:'việc phụ '+i}]}); c.messages.push({role:'user', content:[{type:'text', text:'ok '+i}]}); }
        c.messages.push({role:'user', content:[{type:'text', text:'đổi backend_pool sang cổng 9443'}]});
        var ev = []; var run = new AgentRun(c, {summarize:true}, {onDebug:(k,t,d,b)=>ev.push({k:k, t:t, d:d, b:b})});
        run.buildRecall(true); var before = c._recall;
        // ĐANG chạy thì phần cũ bị nén → nhớ lại chạy lại ngay trong lượt (bản cũ chỉ chạy lúc bắt đầu lượt)
        c.messages.forEach((m, i) => { if (i < c.messages.length - 1) m.folded = true; });
        run.buildRecall(); var mid = c._recall;
        var n1 = ev.length; run.buildRecall(); run.buildRecall();
        return {before: before, mid: mid, ev: ev, dup: ev.length - n1}; })()""")
    check(r["before"] == "", "chưa có tin bị nén → không nạp gì")
    check("#2" in r["mid"] and "8443" in r["mid"], "nhớ lại chạy cả GIỮA lượt, tìm đúng tin cũ theo tên/số (backend_pool, cổng)")
    check(len(r["mid"]) <= 1700, "đoạn nhớ lại nằm trong ngân sách nhỏ")
    check(any(e["k"] == "recall" and "#2" in e["t"] and "từ khoá" in e["t"] and e["b"] for e in r["ev"]), "Kiểm tra ghi lần nhớ lại: tin #, từ khoá, nội dung đã nạp")
    check(r["dup"] == 0, "không ghi trùng sự kiện nhớ lại mỗi bước")

    print("== Bộ nhớ hội thoại (RAG): tìm & đọc lại tin cũ")
    pg.evaluate("""settings.promptLimit=0; chat=newChat(); chat.title='Chat RAG';
        var m=[{role:'user', ts:Date.now(), content:[{type:'text', text:'Cấu hình router: mật khẩu wifi tạm là Cam-Vang-2024, địa chỉ 192.168.7.1'}]},
               {role:'assistant', content:[{type:'tool_use', id:'h1', name:'bash', input:{command:'nmap -Pn 192.168.7.1'}}]},
               {role:'user', content:[{type:'tool_result', tool_use_id:'h1', content:'PORT 22/tcp open ssh\\nPORT 8443/tcp open https-alt'}]},
               {role:'assistant', content:[{type:'text', text:'Router mở cổng 22 và 8443.'}]}];
        m.forEach(x=>x.folded=true);
        m.push({role:'user', summary:true, level:1, from:1, to:4, content:[{type:'text', text:'[TÓM TẮT tin #1–#4]\\nĐã quét router.'}]});
        for (var j=0;j<6;j++){ m.push({role:'user', content:[{type:'text', text:'việc khác '+j}]}); m.push({role:'assistant', content:[{type:'text', text:'ok '+j}]}); }
        chat.messages=m; saveChat(chat); render();""")
    r = pg.evaluate("""(() => { var c=[{id:chat.id,title:chat.title,chat:chat}];
        return {s: History.search(c, 'cổng router 8443').text, r: History.read(chat, 2, 2).text,
                ctx: JSON.stringify(buildContext(chat.messages, Infinity, {keep:10, cap:10}))}; })()""")
    check("#3" in r["s"] and "8443" in r["s"], "history_search tìm được kết quả công cụ cũ (đã nén) theo từ khoá, kể cả không dấu/có dấu")
    check("nmap -Pn 192.168.7.1" in r["r"] and "8443/tcp" in r["r"], "history_read đọc nguyên văn lệnh + output cũ theo số #")
    check("8443/tcp" not in r["ctx"] and "Đã quét router" in r["ctx"], "tin đã nén không gửi vào prompt (chỉ gửi tóm tắt) nhưng vẫn lưu")
    check("Cam-Vang-2024" in pg.evaluate("History.search([{id:'x',chat:chat}], 'mat khau wifi').text"), "tìm không dấu vẫn khớp tiếng Việt có dấu")
    print("== Tìm tin cũ (thiết kế lại)")
    r = pg.evaluate("""(() => { var c=newChat(); var big=[];
        for (var i=0;i<300;i++) big.push('line '+i+(i==150?' upstream backend_pool { server 10.0.0.9:9443; }':' filler text'));
        c.messages=[{role:'user', content:[{type:'text', text:'Nhớ là đừng bao giờ restart server production lúc 9h sáng'}]},
          {role:'assistant', content:[{type:'tool_use', id:'q1', name:'bash', input:{command:'cat /etc/nginx/conf.d/backend_pool.conf'}}]},
          {role:'user', content:[{type:'tool_result', tool_use_id:'q1', is_error:true, content:big.join(String.fromCharCode(10))}]},
          {role:'assistant', content:[{type:'text', text:'Đã đọc file configuration của nginx'}]}];
        for (var j=0;j<130;j++) c.messages.push({role: j%2?'assistant':'user', content:[{type:'text', text:'việc khác '+j+' restart'}]});
        var C=[{id:c.id,title:'t',chat:c}];
        return {under: History.search(C,'backend').text, prefix: History.search(C,'config').text,
                typo: History.search(C,'nginxx').text, user: History.search(C,'restart production',5,{role:'user'}).text,
                err: History.search(C,'backend',5,{errors:true}).text, phrase: History.search(C,'"restart server production"').text,
                snip: History.search(C,'10.0.0.9').text, grep: History.read(c,3,1,'backend_pool').text, nogrep: History.read(c,3,1).text,
                sp: systemPrompt(c, settings)}; })()""")
    check("#2" in r["under"], "tìm theo một phần tên có gạch dưới (backend_pool ← backend)")
    check("#4" in r["prefix"], "tìm theo tiền tố (config ← configuration)")
    check("gần đúng" in r["typo"] and "#2" in r["typo"], "gõ sai vẫn tìm gần đúng và báo đã sửa từ")
    check(r["user"].split(chr(10))[1].startswith("#1 "), "lọc role=user, tin đủ từ khoá xếp đầu")
    check("#3" in r["err"] and "#2 " not in r["err"].split(chr(10))[1], "errors_only chỉ trả tin lỗi")
    check(r["phrase"].split(chr(10))[1].startswith("#1 "), "tìm nguyên cụm trong ngoặc kép")
    check("10.0.0.9" in r["snip"], "đoạn trích lấy đúng chỗ khớp, không chỉ đầu tin")
    check("151: line 150 upstream backend_pool" in r["grep"] and "line 10 filler" not in r["grep"], "history_read grep chỉ trả dòng khớp kèm số dòng")
    check("grep" in r["nogrep"] and len(r["nogrep"]) < 6000, "output dài không grep thì rút gọn và gợi ý grep")
    check("history_search" in r["sp"], "chat dài (>120 tin) dù chưa nén vẫn nhắc agent dùng history_search")
    # agent tự gọi history_search → history_read giữa nhiệm vụ
    ANTH[0:0] = [a_msg([a_tool(0, "hs1", "history_search", {"query": "mật khẩu wifi", "reason": "thiếu mật khẩu"})], "tool_use"),
                 a_msg([a_tool(0, "hr1", "history_read", {"from": 1, "count": 3, "reason": "đọc đủ"})], "tool_use"),
                 a_msg([a_text(0, "Mật khẩu là Cam-Vang-2024 — xong RAG")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "mật khẩu wifi router lúc nãy là gì?"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('xong RAG')", timeout=20000)
    wait_idle(pg)
    bodies = [json.dumps(b, ensure_ascii=False) for (pp, b, h) in REQS[n0:]]
    check(any("RELATED OLD MESSAGES" in b and "Cam-Vang-2024" in b for b in bodies), "tự nhớ lại: tin cũ liên quan được nạp vào system prompt")
    check(any("tool_result" in b and "8443/tcp" in b and "nmap -Pn" in b for b in bodies), "agent gọi history_read nhận lại nguyên văn tin cũ")
    check(any("history_search" in b and "MEMORY: older messages" in b for b in bodies), "system prompt báo agent có thể tìm lại tin cũ")
    check(bool(pg.evaluate("inspOf(chat).events.some(e=>e.kind==='recall')")), "Kiểm tra có mục 'Tự nhớ lại tin cũ'")
    check(pg.locator("#thread details.note.compact").count() >= 1 and "Đã nén tin nhắn #1–#4" in pg.locator("#thread").inner_text(), "ghi chú nén thu gọn, nằm sau đoạn đã nén")
    # tìm ở đoạn chat KHÁC
    rid = pg.evaluate("chat.id")
    pg.evaluate("chat=newChat(); chat.messages=[{role:'user', content:[{type:'text', text:'chat mới'}]}]; render()")
    r2 = pg.evaluate("""(async () => { const run = new AgentRun(chat, settings, {chatList: () => index, loadChat: id => loadChat(id)});
        const out = []; run.instant = (call, f) => f();
        return [await run.runTool({id:'x1', name:'history_search', input:{query:'Cam-Vang-2024', scope:'all'}}), await run.runTool({id:'x2', name:'history_read', input:{from:1, count:1, chat:'%s'}})]; })()""" % rid)
    check(rid in json.dumps(r2, ensure_ascii=False) and "Cam-Vang-2024" in json.dumps(r2[1], ensure_ascii=False), "history_search scope=all tìm được trong đoạn chat trước + đọc bằng chat=<id>")
    pg.evaluate("settings.promptLimit=0; setActive(window.__pC); settings.summarize=true")

    print("== Lưu kết quả lớn ra file (tool artifacts)")
    pg.evaluate("setActive(window.__pC); settings.permission='auto'; settings.offloadBig=true; chat=newChat(); render()")
    of_args = json.dumps({"command": "python3 -c \"print('X'*9000)\""})
    of_frames = [{"choices": [{"delta": {"role": "assistant", "tool_calls": [{"index": 0, "id": "of1", "type": "function", "function": {"name": "bash", "arguments": of_args}}]}}]},
                 {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}]
    OAI[0:0] = [of_frames, OAI_FINAL]
    n0 = len(REQS)
    pg.fill("#input", "tạo kết quả lớn"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('lệnh chạy xong')", timeout=20000)
    wait_idle(pg)
    tr = next((m for (p, b, h) in REQS[n0:] if p.endswith('/chat/completions') for m in b['messages'] if m.get('role') == 'tool' and m.get('tool_call_id') == 'of1'), None)
    check(tr is not None and "đã được lưu ra file" in tr['content'] and ".octopus/artifacts/" in tr['content'] and ("X" * 9000) not in tr['content'],
          "kết quả lớn → lưu ra file, chỉ gửi model phần đầu + đường dẫn")
    check(bool(pg.evaluate("inspOf(chat).events.some(e=>e.kind==='offload' && e.detail && e.body && e.body.length>0)")), "sự kiện lưu file có đường dẫn + đọc được nội dung đã lưu")

    print("== Bảng Kiểm tra (prompt + sự kiện)")
    # prompt được ghi lại; mở bảng Kiểm tra hiển thị
    check(bool(pg.evaluate("inspOf(chat).prompts.length>0 && inspOf(chat).prompts[0].text.includes('SYSTEM:')")), "prompt mỗi lần gọi được ghi lại (đầy đủ)")
    check(pg.evaluate("inspOf(chat).prompts.length<=5"), "chỉ giữ tối đa 5 prompt gần nhất")
    check(bool(pg.evaluate("(function(){saveChat(chat); var s=JSON.parse(Host.read('chats/'+chat.id+'.json')); return s._insp && s._insp.prompts && s._insp.prompts.length>0})()")), "dữ liệu Kiểm tra được lưu theo chat (không mất khi thoát app)")
    pg.evaluate("document.querySelector('#btn-inspect').click()")
    pg.wait_for_selector("#inspectpage.on", timeout=5000)
    check("prompt các lần gọi" in pg.locator("#inspect-body").inner_text().lower(), "bảng Kiểm tra mở được, có mục prompt")
    # Kiểm tra: mỗi mục chỉ hiện 5 cái mới nhất, bấm xem tất cả
    pg.evaluate("""var c=chat, D=inspOf(c); D.events=[]; for(var i=0;i<8;i++) D.events.unshift({t:Date.now()+i, kind:'compact', text:'nén '+i, detail:'', body:'b'+i}); openInspect()""")
    cnt = pg.evaluate("document.querySelectorAll('#inspect-body .aud').length")
    check(pg.evaluate("!!document.querySelector('#inspect-body [data-inspall=\"compact\"]')"), "mục có >5 sự kiện hiện nút 'Xem tất cả'")
    check(pg.evaluate("[...document.querySelectorAll('#inspect-body .ah b')].filter(x=>/^nén /.test(x.textContent)).length") == 5, "mặc định chỉ hiện 5 sự kiện mới nhất")
    pg.evaluate("""chat._asLog=[{t:Date.now(), kind:'định kỳ', res:'ok', why:'ĐK-OK-XYZ'}, {t:Date.now(), kind:'định kỳ', res:'kẹt', why:'ĐK-KET-XYZ'},
        {t:Date.now(), kind:'nghi kẹt', res:'ok', why:'NGHI-OK-XYZ'}]; openInspect()""")
    it = pg.evaluate("document.querySelector('#inspect-body').textContent")
    flags = [("Chu kỳ kiểm tra" in it) or ("Chống kẹt đang TẮT" in it), "ĐK-OK-XYZ" not in it, "ĐK-KET-XYZ" not in it, "NGHI-OK-XYZ" not in it]
    check(all(flags), f"Chống kẹt: chỉ hiện dòng Chu kỳ kiểm tra, không hiện lịch sử các lần kiểm tra (kể cả có kẹt) {flags}")
    pg.evaluate("chat._asLog=[]")
    # chọn model cho kiểm tra chống kẹt: trang Kiểm tra (theo chat) > Cài đặt > model đang dùng
    r = pg.evaluate("""(() => { var ps = settings.profiles || [], act = activeProfile(settings), c = chat, out = {};
        var other = ps.find(p => p !== act) || act;
        settings.stuckProfile = ''; delete c.stuckProfile;
        out.a = [stuckProfile(settings, c).src, stuckProfile(settings, c).p === act];
        settings.stuckProfile = other.id; out.s = [stuckProfile(settings, c).src, stuckProfile(settings, c).p === other];
        c.stuckProfile = act.id; out.c = [stuckProfile(settings, c).src, stuckProfile(settings, c).p === act];
        settings.stuckProfile = 'khong-co'; delete c.stuckProfile; out.x = stuckProfile(settings, c).src;
        settings.stuckProfile = ''; openInspect();
        out.ui = !!document.querySelector('#insp-stuckmodel') && document.querySelector('#inspect-body').textContent.includes('theo model đang dùng');
        var sel = document.querySelector('#insp-stuckmodel'); sel.value = other.id; sel.dispatchEvent(new Event('change', {bubbles:true}));
        out.after = [chat.stuckProfile === other.id, document.querySelector('#inspect-body').textContent.includes('chọn ở trang này')];
        delete chat.stuckProfile; out.n = ps.length; return out; })()""")
    check(r["a"] == ["active", True] and r["x"] == "active", f"chống kẹt mặc định dùng model đang dùng {r}")
    check(r["s"] == ["settings", True] and r["c"] == ["chat", True], "chọn trong Cài đặt thì theo Cài đặt; chọn ở trang Kiểm tra thì ưu tiên hơn")
    check(r["ui"] and r["after"] == [True, True], "trang Kiểm tra có ô chọn model chống kẹt, chọn xong hiện đang dùng model nào và lấy từ đâu")
    # kiểm tra định kỳ với model "auto"/suy luận/miễn phí: câu trả lời rỗng, bọc ```json, chỉ có trong phần suy luận, lỗi 429
    r = pg.evaluate("""(async () => {
        const oO = window.streamOpenAI, oA = window.streamAnthropic; const out = {}; let mode = '', calls = 0;
        const fake = async (cfg, sys) => { calls++; out.tok = cfg.maxTokens === undefined ? null : cfg.maxTokens; out.wire = cfg.wire;
          if (mode === 'empty') return { blocks: [], stop: 'length', reasoning: 'Let me think about whether...' };
          if (mode === 'fence') return { blocks: [{ type: 'text', text: 'Sure!\\n```json\\n{"giai_thich":"đọc lại cùng file","ket_qua":true}\\n```' }], stop: 'stop' };
          if (mode === 'reason') return { blocks: [], stop: 'stop', reasoning: '... so "ket_qua": false since steps differ' };
          if (mode === 'word') return { blocks: [{ type: 'text', text: calls === 1 ? 'Let me analyze the steps carefully.' : 'OK — mỗi bước đều mới.' }], stop: 'stop' };
          if (mode === '429') throw Object.assign(new Error('Rate limit exceeded (HTTP 429)'), { status: 429 });
        };
        window.streamOpenAI = fake; window.streamAnthropic = fake;
        try {
          const run = new AgentRun(chat, settings, {}); run._recentSteps = () => ['bash: cat a.txt', 'bash: cat a.txt'];
          for (const m of ['empty', 'fence', 'reason', 'word', '429']) { mode = m; calls = 0; out[m] = Object.assign({ calls: 0 }, await run.stuckCheckLLM()); out[m].calls = calls; }
        } finally { window.streamOpenAI = oO; window.streamAnthropic = oA; }
        return out; })()""")
    check((r["tok"] is None) if r.get("wire") != "anthropic" else (r["tok"] or 0) >= 4096, f"kiểm tra chống kẹt không giới hạn token ({r.get('wire')}: {r['tok']})")
    check("hết token" in str(r["empty"].get("error", "")) and r["empty"]["calls"] == 2, f"câu trả lời rỗng: thử lại một lần, ghi đúng lý do {r['empty']}")
    check(r["fence"].get("stuck") is True and "đọc lại" in r["fence"].get("why", ""), f"đọc được JSON bọc trong ```json và chữ thừa {r['fence']}")
    check(r["reason"].get("stuck") is False, f"đọc được kết quả chỉ nằm trong phần suy luận {r['reason']}")
    check(r["word"].get("stuck") is False and r["word"]["calls"] == 2, f"lần đầu không có JSON → hỏi lại kiểu một từ OK/KET {r['word']}")
    check("429" in str(r["429"].get("error", "")) and r["429"]["calls"] == 2, f"lỗi giới hạn tốc độ: chờ, thử lại một lần, ghi lý do thật {r['429']}")
    pg.evaluate("chat._asLog=[{t:Date.now(), kind:'định kỳ', res:'lỗi', why:'model trả về RỖNG — hết token khi đang suy luận (finish=length)', model:'openrouter/auto'}]; openInspect()")
    it = pg.evaluate("document.querySelector('#inspect-body').textContent")
    check("hết token khi đang suy luận" not in it and "không có kết quả" not in it and ("Chu kỳ kiểm tra" in it or "Chống kẹt đang TẮT" in it), "trang Kiểm tra: bỏ dòng định kỳ → không có kết quả, vẫn giữ dòng Chu kỳ kiểm tra")
    pg.evaluate("chat._asLog=[]")
    pg.evaluate("document.querySelector('#inspect-body [data-inspall=\"compact\"]').click()")
    check(pg.evaluate("[...document.querySelectorAll('#inspect-body .ah b')].filter(x=>/^nén /.test(x.textContent)).length") == 8, "bấm 'Xem tất cả' → hiện đủ 8")
    check("SYSTEM:" in pg.locator("#inspect-body").inner_text(), "bảng Kiểm tra hiện prompt đầy đủ")
    insp_txt = pg.locator("#inspect-body").inner_text().lower()
    check("nén lịch sử" in insp_txt and "lưu kết quả lớn ra file" in insp_txt, "mục Nén và mục Lưu file tách riêng")
    pg.click("#ins-back")
    # dữ liệu Kiểm tra RIÊNG từng đoạn chat: chat mới phải trống
    n_old = pg.evaluate("inspOf(chat).prompts.length")
    pg.evaluate("chat=newChat(); render()")
    check(pg.evaluate("inspOf(chat).prompts.length") == 0 and n_old > 0, "mỗi đoạn chat có dữ liệu Kiểm tra riêng (chat mới trống)")

    print("== Nối lại nhiệm vụ bằng ledger")
    pg.evaluate("""setActive(window.__pA); settings.permission='auto'; chat=newChat();
        chat.plan={title:'Việc', steps:[{text:'B1',done:true},{text:'B2',done:false}]};
        appendAudit({t:new Date().toISOString(), chat:chat.id, tool:'bash', args:'nmap -Pn muc-tieu', ok:true, ms:10, out:'mở cổng 80'});
        appendAudit({t:new Date().toISOString(), chat:chat.id, tool:'write_file', args:'/root/kq.txt', ok:true, ms:5, out:'đã ghi'});
        render()""")
    ANTH[0:0] = [a_msg([a_text(0, "Tiếp tục xong")], "end_turn")]
    n0 = len(REQS)
    pg.fill("#input", "tiếp tục đi"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Tiếp tục xong')", timeout=15000)
    wait_idle(pg)
    sysall = json.dumps([b.get("system", "") for (p, b, h) in REQS[n0:] if p.endswith("/v1/messages")], ensure_ascii=False)
    check("RECENT ACTIONS" in sysall and "nmap" in sysall, "nối lại: nạp hành động cũ từ ledger vào system prompt")
    pg.evaluate("setActive(window.__pC)")

    print("== Thẻ <think> bị bỏ nhưng GIỮ nội dung")
    pg.evaluate("setActive(window.__pC); settings.permission='auto'; chat=newChat(); render()")
    OAI[0:0] = [[
        {"choices": [{"delta": {"content": "<think>mình phân tích trước</think>Đây là câu trả lời."}}]},
        {"choices": [{"delta": {}, "finish_reason": "stop"}]},
    ]]
    pg.fill("#input", "lần nữa"); pg.click("#btn-send")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Đây là câu trả lời')", timeout=15000)
    wait_idle(pg)
    ans = pg.evaluate("chat.messages.at(-1).content.filter(b=>b.type==='text').map(b=>b.text).join('')")
    check("<think>" not in ans and "</think>" not in ans and "mình phân tích trước" in ans and "Đây là câu trả lời" in ans, "bỏ thẻ <think> nhưng giữ lại nội dung bên trong")
    check(pg.evaluate("!chat.messages.at(-1).content.some(b=>b.type==='thinking')"), "không tạo khối thinking riêng (hiện inline)")

    print("== Lỗi tạm thời 429 → tự thử lại")
    pg.evaluate(f"upsertProfile({{id:'small', baseUrl:'http://127.0.0.1:{MOCK}/flaky/v1'}}, true); chat=newChat(); render()")
    n0 = len(REQS)
    pg.fill("#input", "xin chào"); pg.click("#btn-send")
    pg.wait_for_selector(".thinking:has-text('thử lại')", timeout=5000)
    check(True, "hiện 'Bị giới hạn tốc độ — thử lại sau…'")
    pg.screenshot(path=f"{SHOTS}/14_retry.png")
    pg.wait_for_function("document.querySelector('#thread').innerText.includes('Vừa ngữ cảnh')", timeout=20000)
    check(len([1 for (path, b, h) in REQS[n0:] if path.startswith("/flaky/")]) == 2, "429 rồi thành công ở lần 2")

    print("== Quyền root + android_shell")
    check(pg.evaluate("window.__keepScreen") is True, "giữ màn hình sáng được bật khi mở app")
    pg.evaluate("openSettings('root')"); pg.wait_for_timeout(300)
    pg.click("#rt-req")
    pg.wait_for_function("document.querySelector('#rt-out').innerText.includes('Đã có quyền root')", timeout=5000)
    pg.wait_for_timeout(1700)
    check("Octopus đã có quyền root" in pg.locator("#set-body").inner_text(), "xin quyền root → trạng thái đã cấp")
    pg.evaluate("document.getElementById('sec-root').scrollIntoView()"); pg.wait_for_timeout(200)
    pg.screenshot(path=f"{SHOTS}/12_root_settings.png")
    pg.click("#set-back"); pg.wait_for_timeout(300)
    pg.evaluate("setActive(window.__pA); settings.permission='ask'; saveSettings(); chat=newChat(); render()")
    pg.fill("#input", "kiểm tra quyền root")
    pg.click("#btn-send")
    pg.wait_for_selector(".card.ask.root", timeout=15000)
    check("QUYỀN ROOT" in pg.locator(".card.ask.root").inner_text(), "lệnh root hiện cảnh báo riêng")
    pg.screenshot(path=f"{SHOTS}/13_root_approval.png")
    pg.click("[data-ap=once]")
    pg.wait_for_selector(".acts", timeout=15000)
    rb = [b for (path, b, h) in REQS if path.endswith("/v1/messages")
          and "[Tự kiểm tra]" not in json.dumps(b["messages"][-1], ensure_ascii=False)][-1]
    check("root-ok" in json.dumps(rb["messages"][-1], ensure_ascii=False), "android_shell(root) chạy và trả kết quả cho mô hình")
    check("root=true runs as root" in rb["system"], "system prompt báo có root")
    check(any(c[0] == "android" and c[2] is True for c in pg.evaluate("window.__calls")), "gọi androidExec với root=true")
    check("Root #" in pg.locator(".tg").last.inner_text(), "dòng công cụ hiện 'Root #'")

    print("== Trình duyệt chạy ngầm sau khi bấm ✕")
    show = lambda: pg.evaluate("""(async () => { const n = __calls.length; await Agent.TOOL.browser_read.run(chat, {});
        const c = __calls.slice(n).find(x => x[0] === 'browser'); return JSON.parse(c[2])._show; })()""")
    check(show() is True, "mặc định: agent dùng trình duyệt → hiện ngăn trình duyệt")
    pg.evaluate("window.__browserUser('hidden')")
    check(pg.evaluate("chat.browserHidden") is True and show() is False, "bấm ✕ → agent dùng trình duyệt ngầm trong đoạn chat này")
    pg.evaluate("window.__browserBg(true)")
    check(pg.locator("#btn-browser.bg").count() == 1, "biểu tượng 🌐 có chấm báo đang chạy ngầm")
    pg.evaluate("const c0 = chat; chat = newChat(); window.__c0 = c0")
    check(show() is True, "đoạn chat khác vẫn hiện trình duyệt bình thường")
    pg.evaluate("chat = window.__c0")
    pg.evaluate("document.querySelector('#btn-browser').click()"); pg.wait_for_timeout(200)
    check(pg.evaluate("window.__bm") == "half" and pg.evaluate("chat.browserHidden") is False and show() is True and pg.locator("#btn-browser.bg").count() == 0, "bấm 🌐 → hiện lại, agent lại hiện trình duyệt")

    print("== Terminal tích hợp")
    pg.evaluate("openTerminal()"); pg.wait_for_timeout(350)
    pg.fill("#t-in", "mkdir -p tdir && cd tdir && echo ok > f && ls")
    pg.press("#t-in", "Enter")
    pg.wait_for_function("document.querySelector('#t-out').innerText.includes('\\nf\\n') || document.querySelector('#t-out').innerText.trim().endsWith('f')", timeout=10000)
    check(pg.locator("#t-cwd").inner_text().endswith("tdir"), "terminal giữ thư mục hiện tại")
    pg.fill("#t-in", "echo loi >&2; exit 3"); pg.press("#t-in", "Enter"); pg.wait_for_timeout(800)
    check("[exit 3]" in pg.locator("#t-out").inner_text(), "terminal hiện stderr + exit code")
    pg.click("#t-modes [data-m=root]"); pg.wait_for_timeout(200)
    pg.fill("#t-in", "echo tu-root"); pg.press("#t-in", "Enter"); pg.wait_for_timeout(800)
    check("# echo tu-root" in pg.locator("#t-out").inner_text() and "tu-root" in pg.locator("#t-out").inner_text().split("# echo tu-root")[-1], "terminal chế độ Root")
    pg.screenshot(path=f"{SHOTS}/11_terminal.png")

    print("== Hộp nhập uiPrompt (thay prompt() mặc định)")
    r = pg.evaluate("""async () => {
      const pr = uiPrompt('x','cũ'); await new Promise(r=>requestAnimationFrame(r));
      document.querySelector('#cfm-in').value='mới'; document.querySelector('#cfm-ok').click(); return await pr; }""")
    check(r == 'mới', "uiPrompt: OK trả giá trị input")
    r = pg.evaluate("""async () => { const pr=uiPrompt('x','cũ'); await new Promise(r=>requestAnimationFrame(r));
      document.querySelector('#cfm-cancel').click(); return await pr; }""")
    check(r is None, "uiPrompt: Huỷ trả null")
    r = pg.evaluate("""async () => { const t='a\\"b<c>&d'; const pr=uiPrompt('x',t);
      await new Promise(r=>requestAnimationFrame(r)); const s=document.querySelector('#cfm-in').value;
      document.querySelector('#cfm-ok').click(); return [s,await pr,t]; }""")
    check(r[0] == r[2] and r[1] == r[2], "uiPrompt: ký tự \" < > & giữ nguyên, không vỡ thuộc tính")
    r = pg.evaluate("""async () => { let a='CHUA'; const p1=uiPrompt('1',''); p1.then(v=>a=v);
      await new Promise(r=>requestAnimationFrame(r)); const p2=uiPrompt('2','');
      await new Promise(r=>requestAnimationFrame(r)); const n=document.querySelectorAll('.cfm-mask').length;
      document.querySelector('#cfm-in').value='ok2'; document.querySelector('#cfm-ok').click();
      const b=await p2; await new Promise(r=>setTimeout(r,20)); return [n,b,a]; }""")
    check(r[0] == 1 and r[1] == 'ok2' and r[2] is None, "uiPrompt: mở đè → cái cũ resolve null, không treo await")

    print("== Điều khiển điện thoại (gating danh mục + lớp thực thi)")
    scr = ['screen_read', 'screen_tap', 'screen_swipe', 'screen_input', 'screen_key']
    n = pg.evaluate("(()=>{settings.a11yControl=false;settings.screenCap=false;saveSettings();return allTools(settings).map(t=>t.name);})()")
    check(not any(x in n for x in scr) and 'screen_shot' not in n, "cả hai TẮT → không có tool điều khiển điện thoại")
    n = pg.evaluate("(()=>{settings.a11yControl=true;settings.screenCap=false;saveSettings();return allTools(settings).map(t=>t.name);})()")
    check(all(x in n for x in scr) and 'screen_shot' not in n, "Trợ năng BẬT → 5 tool a11y, không có screen_shot")
    n = pg.evaluate("(()=>{settings.a11yControl=true;settings.screenCap=true;saveSettings();return allTools(settings).map(t=>t.name);})()")
    check('screen_shot' in n and all(x in n for x in scr), "cả hai BẬT → đủ 6 tool (gồm screen_shot)")
    n = pg.evaluate("(()=>{settings.a11yControl=false;settings.screenCap=true;saveSettings();return allTools(settings).map(t=>t.name);})()")
    check('screen_shot' not in n, "STALE screenCap=true nhưng Trợ năng TẮT → screen_shot ẩn (là mục con, cần cả hai)")
    gate = pg.evaluate("""async () => {
      settings.a11yControl=false; settings.screenCap=false; saveSettings();
      const run = new AgentRun(newChat(), settings, {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){},audit(){},chatList(){return[];}});
      const a = await run.runTool({id:'a',name:'screen_tap',input:{x:1,y:1}});
      const b = await run.runTool({id:'b',name:'screen_shot',input:{}});
      return [a.is_error, b.is_error]; }""")
    check(gate == [True, True], "TẮT → runTool(screen_tap/screen_shot) bị từ chối ở lớp thực thi")
    pg.evaluate("settings.a11yControl=false; settings.screenCap=false; saveSettings();")

    print("== Nâng cấp: công cụ mới")
    r = pg.evaluate("""async () => { const T = n => TOOLS.find(t => t.name === n); const c = newChat(); const out = {};
      const NL = String.fromCharCode(10); out.calc = T('calc').run(c, {expression: ['1250000*0.08*3', 'round(sqrt(2)*1000)/1000', 'alert(1)'].join(NL)}).text;
      T('notes').run(c, {text: 'cổng 8443 là admin'}); T('notes').run(c, {action: 'append', text: 'dùng python3'});
      out.notes = c.notes; c.messages.push({role:'user', content:[{type:'text', text:'x'}]});
      out.sp = systemPrompt(c, settings);
      out.tools = allTools(settings).map(t => t.name);
      await Linux.run('mkdir -p ~/up && printf "%s\\n" alpha=1 beta=2 gamma=3 > ~/up/conf.txt && printf "%s\\n" "def main():" "  pass" > ~/up/app.py', [], {});
      out.multi = (await T('edit_file').run(c, {path: '~/up/conf.txt', edits: [{old_str: 'alpha=1', new_str: 'alpha=10'}, {old_str: 'gamma=3', new_str: 'gamma=30'}]})).text;
      out.multiBad = (await T('edit_file').run(c, {path: '~/up/conf.txt', edits: [{old_str: 'beta=2', new_str: 'beta=20'}, {old_str: 'KHONG_CO', new_str: 'x'}]}));
      out.file = (await Linux.run('cat ~/up/conf.txt', [], {})).stdout;
      out.findC = (await T('find_files').run(c, {pattern: 'gamma', path: '~/up'})).text;
      out.findN = (await T('find_files').run(c, {name: '*.py', path: '~/up'})).text;
      return out; }""")
    check("= 300000" in r["calc"] and "= 1.414" in r["calc"] and "lỗi" in r["calc"], "calc tính chính xác và từ chối biểu thức không phải số")
    check(r["notes"] == "- cổng 8443 là admin\n- dùng python3" and ("GHI CHÚ CÔNG VIỆC" in r["sp"] or "WORKING NOTES" in r["sp"]) and "cổng 8443" in r["sp"], "notes lưu ghi chú công việc và luôn đưa vào prompt")
    check(all(x in r["tools"] for x in ["notes", "think", "calc", "find_files"]), "có đủ công cụ mới notes/think/calc/find_files")
    check("alpha=10" in r["file"] and "gamma=30" in r["file"] and "beta=2" in r["file"] and "beta=20" not in r["file"], f"edit_file edits[]: sửa nhiều chỗ một lần; lỗi một chỗ thì không sửa gì ({r['file']!r})")
    check(r["multiBad"]["isError"] and "Sửa #2" in r["multiBad"]["text"], "edit_file edits[] báo đúng chỗ sửa bị lỗi")
    check("conf.txt:3:gamma=30" in r["findC"] and "app.py" in r["findN"], f"find_files tìm theo nội dung và theo tên ({r['findC'][:120]!r})")

    r = pg.evaluate("""async () => { const c = newChat(); const h = {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){}};
      const run = new AgentRun(c, settings, h);
      const a = await run.runTool({id:'e1', name:'read_file', input:{path:'~/khong_co_file_nay_1.txt'}});
      const b = await run.runTool({id:'e2', name:'read_file', input:{path:'~/khong_co_file_nay_2.txt'}});
      return [a.is_error, String(a.content).includes('⚠'), b.is_error, /đã gặp 2 lần|happened 2 times/.test(String(b.content))]; }""")
    check(r == [True, False, True, True], f"cùng một lỗi lặp lại → nhắc agent tìm nguyên nhân và đổi cách ({r})")
    sp = pg.evaluate("(() => { const c = newChat(); c.messages.push({role:'user', content:[{type:'text', text:'x'}]}); return systemPrompt(c, settings); })()")
    check((("NGUYÊN NHÂN" in sp and "Kiểm chứng kết quả" in sp) or ("CAUSE" in sp and "Verify the result" in sp)) and "notes" in sp, "prompt có cách làm việc mới: hiểu đúng, sửa đúng nguyên nhân lỗi, kiểm chứng trước khi báo xong")

    r = pg.evaluate("""(() => { const c = newChat(); c.messages.push({role:'user', content:[{type:'text', text:'x'}]}); const sp = systemPrompt(c, settings);
      const th = allTools(settings).find(t => t.name === 'think'); const i1 = sp.search(/1\\. (PLAN FIRST|LẬP KẾ HOẠCH TRƯỚC)/), i5 = sp.search(/5[.] (Read the request|Đọc kỹ yêu cầu)/);
      return [i1 >= 0 && (i5 < 0 || i1 < i5), /plan_write/.test(toolDesc(th, settings) || th.description), /think (and|và) notes/.test(sp), allTools(settings)[0].name === 'plan_write' && typeof PLAN_FREE === 'undefined']; })()""")
    check(r == [True, True, True, True], f"lập kế hoạch vẫn là việc đầu tiên: think/notes không thay plan_write ({r})")
    r = pg.evaluate("""async () => { const c = newChat(); const h = {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){}};
      const run = new AgentRun(c, settings, h);
      await run.runTool({id:'p1', name:'plan_write', input:{title:'T', steps:['Cài X', 'Chạy thử']}});
      const a = await run.runTool({id:'p2', name:'plan_step', input:{add:'Báo kết quả'}});
      const b = await run.runTool({id:'p3', name:'plan_step', input:{index:2, text:'Chạy thử với 1 file'}});
      await run.runTool({id:'p4', name:'plan_step', input:{index:1, done:true}});
      return [c.plan.steps.length, c.plan.steps[2].text, c.plan.steps[1].text, c.plan.steps[0].done, c.plan.steps[1].done, !!a.is_error, !!b.is_error]; }""")
    check(r == [3, 'Báo kết quả', 'Chạy thử với 1 file', True, False, False, False], f"plan_step thêm / sửa bước mà không cần lập lại kế hoạch ({r})")
    print("== Nâng cấp: giao diện")
    pg.evaluate("""chat = newChat(); for (let i = 0; i < 60; i++) { chat.messages.push({role:'user', content:[{type:'text', text:'câu hỏi số ' + i + (i == 7 ? ' về bộ lọc nước Kangaroo' : '')}]}); chat.messages.push({role:'assistant', content:[{type:'text', text:'trả lời ' + i + ' ' + 'chữ '.repeat(40)}]}); }
      saveChat(chat); render(); document.querySelector('#scroll').scrollTop = 0; document.querySelector('#scroll').dispatchEvent(new Event('scroll'));""")
    pg.wait_for_timeout(200)
    check(pg.evaluate("getComputedStyle(document.querySelector('#btn-jump')).display") != "none", "cuộn lên xem tin cũ → hiện nút ↓ xuống cuối")
    pg.evaluate("document.querySelector('#btn-jump').click()"); pg.wait_for_timeout(700)
    check(pg.evaluate("getComputedStyle(document.querySelector('#btn-jump')).display") == "none", "bấm ↓ → xuống cuối, nút ẩn")
    pg.evaluate("openFind('loc nuoc kangaro')"); pg.wait_for_timeout(300)
    check(pg.locator("#sheet .find-res").count() >= 1 and "Kangaroo" in pg.locator("#sheet").inner_text(), "Tìm trong đoạn chat: không dấu + gõ sai vẫn ra đúng tin")
    pg.evaluate("document.querySelector('#sheet .find-res').click()"); pg.wait_for_timeout(400)
    check(pg.evaluate("!!document.querySelector('[data-ui=\"14\"] mark.find-hit.cur, [data-mi=\"14\"] mark.find-hit.cur') && !document.querySelector('.flash')"), "bấm kết quả → nhảy tới đúng tin, chỉ tô chữ (không tô cả tin)")
    check(pg.evaluate("(() => { const m = document.querySelector('mark.find-hit.cur'); return !!m && /kangaro/i.test(m.textContent) && !!document.querySelector('#find-bar'); })()"), "kết quả tìm: tô đúng chữ đã tìm và hiện thanh ↑/↓")
    pg.evaluate(r"""(() => { findClear(); FIND = null; findBarSync(); const filler = Array.from({length: 400}, (_, i) => 'dòng đệm số ' + i).join(String.fromCharCode(10));
      chat.messages.push({role:'user', content:[{type:'text', text:'mở đầu'}]});
      chat.messages.push({role:'assistant', content:[{type:'text', text: filler + String.fromCharCode(10) + 'chỗ cần tìm là Xương Rồng Đỏ ở cuối tin' + String.fromCharCode(10) + filler + String.fromCharCode(10) + 'nhắc lại xương rồng đỏ lần hai'}]});
      saveChat(chat); render(); })()""")
    pg.evaluate("openFind('xuong rong do')"); pg.wait_for_timeout(300)
    pg.evaluate("document.querySelector('#sheet .find-res').click()"); pg.wait_for_timeout(500)
    r = pg.evaluate("""(() => { const m = document.querySelector('mark.find-hit.cur'), sc = document.querySelector('#scroll');
      if (!m) return 'không có chữ được tô'; const r = m.getBoundingClientRect(), s = sc.getBoundingClientRect();
      return [r.top >= s.top - 2 && r.bottom <= s.bottom + 2, m.textContent, document.querySelectorAll('mark.find-hit').length >= 2, document.querySelector('#find-bar .fb-n').textContent]; })()""")
    check(isinstance(r, list) and r[0] and 'X' in r[1] and r[2], f"tin rất dài: bấm kết quả → cuộn tới đúng chữ trong tin, không chỉ đầu tin ({r})")
    top1 = pg.evaluate("document.querySelector('mark.find-hit.cur').getBoundingClientRect().top + document.querySelector('#scroll').scrollTop")
    pg.evaluate("document.querySelector('#find-bar [data-f=\"next\"]').click()"); pg.wait_for_timeout(300)
    r = pg.evaluate("""(() => { const m = document.querySelector('mark.find-hit.cur'), sc = document.querySelector('#scroll'); const r = m.getBoundingClientRect(), s = sc.getBoundingClientRect();
      return [r.top >= s.top - 2 && r.bottom <= s.bottom + 2, r.top + sc.scrollTop, m.textContent.toLowerCase()]; })()""")
    check(r[0] and r[1] > top1 + 200 and 'x' in r[2], f"nút ↓ → sang chỗ khớp tiếp theo trong cùng tin và cuộn tới đó ({r})")
    pg.evaluate("document.querySelector('#find-bar [data-f=\"close\"]').click()"); pg.wait_for_timeout(100)
    check(pg.evaluate("!document.querySelector('#find-bar') && !document.querySelector('mark.find-hit')"), "đóng thanh tìm → bỏ tô sáng")
    # đoạn chat rất dài (600+ tin), chữ nằm trong lệnh / kết quả của dòng công cụ đang ĐÓNG
    pg.evaluate(r"""(() => { chat = newChat(); chat.views = {};
      for (let i = 0; i < 320; i++) {
        const id = 'tu' + i, hit = i % 40 === 5;
        chat.messages.push({role:'user', content:[{type:'text', text:'hỏi ' + i}]});
        chat.messages.push({role:'assistant', content:[{type:'text', text:'em chạy lệnh ' + i}, {type:'tool_use', id, name:'bash', input:{command: hit ? 'grep -rn "VngSdk init" /sdcard/x' + i : 'ls -la /tmp/' + i}}]});
        chat.messages.push({role:'user', content:[{type:'tool_result', tool_use_id: id, content: hit ? 'dòng 3: Sdk.init() gọi ở đây ' + i : 'không có gì ' + i}]});
        chat.views[id] = { isError: false, text: hit ? 'dòng 3: Sdk.init() gọi ở đây ' + i : 'không có gì ' + i };
        chat.messages.push({role:'assistant', content:[{type:'text', text:'xong bước ' + i}]});
      }
      saveChat(chat); render(); })()""")
    pg.evaluate("openFind('Sdk')"); pg.wait_for_timeout(400)
    pg.evaluate("document.querySelector('#sheet .find-res').click()"); pg.wait_for_timeout(500)
    seen = []
    for k in range(6):
        r = pg.evaluate("""(() => { const m = document.querySelector('mark.find-hit.cur'), sc = document.querySelector('#scroll');
          if (!m) return null; const r = m.getBoundingClientRect(), s = sc.getBoundingClientRect();
          const tr = m.closest('[data-tid]');   // khung hiển thị dựng lại quanh từng tin → so theo DÒNG CÔNG CỤ chứa chữ, không theo toạ độ
          return [r.top >= s.top - 2 && r.bottom <= s.bottom + 2, tr ? tr.dataset.tid : '?', m.textContent, document.querySelector('#find-bar .fb-n').textContent, !!document.querySelector('.flash')]; })()""")
        seen.append(r)
        pg.evaluate("document.querySelector('#find-bar [data-f=\"next\"]').click()"); pg.wait_for_timeout(350)
    ok = all(x and x[0] and x[2].lower() == 'sdk' and not x[4] for x in seen) and len(set(x[1] for x in seen)) == len(seen)
    check(ok, f"600+ tin: mỗi lần ↓ đều tới chỗ khớp mới, chữ nằm trong dòng công cụ được mở ra và hiện trên màn hình ({seen})")
    pg.evaluate("document.querySelector('#find-bar [data-f=\"prev\"]').click()"); pg.wait_for_timeout(350)
    r = pg.evaluate("(() => { const m = document.querySelector('mark.find-hit.cur'), sc = document.querySelector('#scroll'); const tr = m && m.closest('[data-tid]'); return m ? (tr ? tr.dataset.tid : '?') : null; })()")
    check(r == seen[-1][1], f"nút ↑ quay lại đúng chỗ khớp trước ({r} vs {seen[-1][1]})")
    pg.evaluate("findClear(); FIND = null; findBarSync()")
    # chữ khớp nằm trong khối lệnh nền tối (bash, đầu ra dài) → phải tô nền rõ và cuộn khung lệnh tới đúng chữ
    pg.evaluate(r"""(() => { chat = newChat(); chat.views = {};
      const cmd = 'cd /tmp/il2cppdump && curl -sL -o Il2CppDumper-net7-v6.7.46.zip "https://example.com/v6.7.46/Il2CppDumper-net7-v6.7.46.zip" 2>&1 | tail -n 3; ls -lh *.zip';
      const out = Array.from({length: 60}, (_, i) => '  0      0    0     0    0     0  ' + i).join('\n') + '\nIl2CppDumper-net7-v6.7.46.zip  3.1M';
      for (let i = 0; i < 6; i++) {
        const id = 'tz' + i;
        chat.messages.push({role:'user', content:[{type:'text', text:'bước ' + i}]});
        chat.messages.push({role:'assistant', content:[{type:'text', text:'Bản dumper cần .NET 7'}, {type:'tool_use', id, name:'bash', input:{command: i === 3 ? cmd : 'echo ' + i}}]});
        chat.messages.push({role:'user', content:[{type:'tool_result', tool_use_id: id, content: i === 3 ? out : 'ok'}]});
        chat.views[id] = { isError: false, text: i === 3 ? out : 'ok', view: {kind:'term', cwd:'/tmp/il2cppdump', cmd: i === 3 ? cmd : 'echo ' + i, out: i === 3 ? out : 'ok'} };
      }
      saveChat(chat); render(); })()""")
    pg.evaluate("openFind('Zip')"); pg.wait_for_timeout(400)
    pg.evaluate("document.querySelector('#sheet .find-res').click()"); pg.wait_for_timeout(500)
    got = []
    for k in range(4):
        r = pg.evaluate("""(() => { const m = document.querySelector('mark.find-hit.cur'); if (!m) return null;
          const sc = document.querySelector('#scroll'), bar = document.querySelector('#find-bar'), t = m.closest('.term');
          const r = m.getBoundingClientRect(), s = sc.getBoundingClientRect(), b = bar.getBoundingClientRect();
          const inView = r.top >= s.top - 2 && r.bottom <= b.top + 2;
          const inTerm = !t || (() => { const tr = t.getBoundingClientRect(); return r.top >= tr.top - 2 && r.bottom <= tr.bottom + 2; })();
          const others = [...document.querySelectorAll('mark.find-hit:not(.cur)')].map(x => getComputedStyle(x).backgroundColor);
          return [m.textContent, !!t, inView, inTerm, getComputedStyle(m).backgroundColor, others[0] || null]; })()""")
        got.append(r)
        pg.evaluate("document.querySelector('#find-bar [data-f=\"next\"]').click()"); pg.wait_for_timeout(350)
    inTerm = [x for x in got if x and x[1]]
    ok = bool(inTerm) and all(x[0].lower() == 'zip' and x[2] and x[3] and x[4] == 'rgb(255, 122, 26)' for x in got if x) and any(x[5] == 'rgb(255, 227, 110)' for x in got if x)
    check(ok, f"chữ khớp trong khối lệnh nền tối: tô nền rõ (chỗ đang chọn cam, chỗ khác vàng), khung lệnh tự cuộn tới chữ, không bị thanh tìm che ({got})")
    pg.screenshot(path=os.path.join(SHOTS, "find_in_term.png"))
    pg.evaluate("findClear(); FIND = null; findBarSync()")
    # bản nháp giữ riêng từng đoạn chat
    a_id = pg.evaluate("chat.id")
    pg.fill("#input", "nháp đang gõ dở"); pg.wait_for_timeout(600)
    pg.evaluate("window.__dA = chat; chat = newChat(); chat.messages.push({role:'user', content:[{type:'text', text:'k'}]}); saveChat(chat); render()")
    check(pg.input_value("#input") == "", "chuyển sang đoạn chat khác → ô nhập trống")
    pg.evaluate("chat = window.__dA; render()")
    check(pg.input_value("#input") == "nháp đang gõ dở", "quay lại → bản nháp còn nguyên")
    pg.fill("#input", ""); pg.evaluate("document.querySelector('#input').dispatchEvent(new Event('input'))"); pg.wait_for_timeout(500)
    # mất mạng → thanh báo
    pg.evaluate("Object.defineProperty(navigator, 'onLine', {configurable: true, get: () => false}); window.dispatchEvent(new Event('offline'))")
    check(pg.evaluate("getComputedStyle(document.querySelector('#net-bar')).display") != "none", "mất mạng → hiện thanh báo")
    pg.evaluate("Object.defineProperty(navigator, 'onLine', {configurable: true, get: () => true}); window.dispatchEvent(new Event('online'))")
    check(pg.evaluate("getComputedStyle(document.querySelector('#net-bar')).display") == "none", "có mạng lại → ẩn thanh báo")

    print("== Tệp: tách công cụ / tệp làm việc, dung lượng thư mục")
    for d in ["android-sdk", ".gradle", "fs_big_job", "fs_small_job"]:
        os.makedirs(os.path.join(HOME, d), exist_ok=True)
    open(os.path.join(HOME, "android-sdk", "platform.bin"), "wb").write(b"\0" * 1500000)
    open(os.path.join(HOME, ".gradle", "c.bin"), "wb").write(b"\0" * 1000)
    open(os.path.join(HOME, "fs_big_job", "big.bin"), "wb").write(b"\0" * 3000000)
    open(os.path.join(HOME, "fs_small_job", "a.txt"), "w").write("x")
    pg.evaluate("fsLayoutInit()"); pg.wait_for_timeout(1500)
    r = [os.path.islink(os.path.join(HOME, "android-sdk")), os.path.isfile(os.path.join(HOME, "apps", "android-sdk", "platform.bin")),
         os.path.islink(os.path.join(HOME, ".gradle")), os.path.isdir(os.path.join(HOME, "apps", "gradle")), os.path.isdir(os.path.join(HOME, "work")),
         os.path.isdir(os.path.join(HOME, "fs_big_job")) and not os.path.islink(os.path.join(HOME, "fs_big_job"))]
    check(r == [True, True, True, True, True, True], f"công cụ (android-sdk, .gradle) gom vào apps, chỗ cũ là liên kết; tệp làm việc không bị đụng ({r})")
    pg.evaluate("fsLayoutInit()"); pg.wait_for_timeout(800)
    check(os.path.isfile(os.path.join(HOME, "apps", "android-sdk", "platform.bin")), "chạy lại lần nữa không làm hỏng gì")
    pg.evaluate("(() => { settings.fsSort = 'size'; openFiles(); files.cwd = %s; filesList(); })()" % json.dumps(HOME))
    pg.wait_for_function("(() => { const rows = [...document.querySelectorAll('#f-list .f-i[data-fsname]')]; const r = rows.find(x => x.dataset.fsname === 'fs_big_job'); return r && /MB/.test(r.querySelector('.fi-s').textContent); })()", timeout=20000)
    pg.wait_for_timeout(1500)
    r = pg.evaluate("""(() => { const rows = [...document.querySelectorAll('#f-list .f-i[data-fsname]')].map(x => [x.dataset.fsname, x.querySelector('.fi-s').textContent]);
      const nm = rows.map(x => x[0]); return [nm.indexOf('fs_big_job') < nm.indexOf('fs_small_job'), (rows.find(x => x[0] === 'fs_big_job') || [])[1], (rows.find(x => x[0] === 'android-sdk') || [])[1], (rows.find(x => x[0] === 'apps') || [])[1]]; })()""")
    check(r[0] and 'MB' in r[1] and 'liên kết' in r[2] and 'MB' in (r[3] or ''), f"trang Tệp hiện dung lượng thư mục, lớn nhất lên trên ({r})")
    pg.evaluate("document.querySelector('#f-sort').click()"); pg.wait_for_timeout(800)
    check(pg.evaluate("settings.fsSort") == "name" and "Tên" in pg.inner_text("#f-sort"), "nút ⇅ đổi sang xếp theo tên")
    pg.evaluate("settings.fsSort = 'size'")
    import faulthandler; faulthandler.dump_traceback_later(150, exit=True)
    print("    gom tệp: bắt đầu", flush=True)
    pg.evaluate("window.__uc = uiConfirm; uiConfirm = async () => true; window.__tidy = 'run'; fsTidyWork().then(() => { window.__tidy = 'ok'; }, e => { window.__tidy = 'err ' + e; }); 0")
    for _ in range(60):
        if pg.evaluate("window.__tidy") != "run": break
        pg.wait_for_timeout(500)
    print("    gom tệp:", pg.evaluate("window.__tidy"), flush=True)
    pg.evaluate("uiConfirm = window.__uc; 0"); print("    gom tệp: đã trả uiConfirm", flush=True)
    r = [os.path.isdir(os.path.join(HOME, "work", "fs_big_job")), not os.path.exists(os.path.join(HOME, "fs_big_job")), os.path.isfile(os.path.join(HOME, "apps", "android-sdk", "platform.bin")), os.path.islink(os.path.join(HOME, "android-sdk"))]
    check(r == [True, True, True, True], f"gom tệp làm việc vào work, công cụ trong apps giữ nguyên ({r})")
    sp = pg.evaluate("(() => { const c = newChat(); c.messages.push({role:'user', content:[{type:'text', text:'x'}]}); return systemPrompt(c, settings); })()")
    check("/work" in sp and "/apps" in sp, "prompt dặn agent: công cụ vào apps, tệp làm việc vào work")
    faulthandler.cancel_dump_traceback_later()
    pg.evaluate("closeAll()")
    print("== Hẹn giờ cho agent")
    r = pg.evaluate("""() => { const T = n => TOOLS.find(t => t.name === n); const c = newChat(); c.messages.push({role:'user', content:[{type:'text', text:'đặt lịch'}]}); saveChat(c); chat = c; render(); const out = {};
      out.tools = allTools(settings).map(t => t.name);
      out.c1 = T('schedule').run(c, {action:'create', name:'Báo cáo sáng', prompt:'Tóm tắt tin', kind:'daily', time:'7:05', days:[1,3,5]}).text;
      const s1 = settings.schedules[settings.schedules.length-1];
      out.s1 = [s1.chatId === c.id, s1.hhmm, (s1.days || []).join(','), schedNext(s1) > Date.now()];
      out.native = (window.__sched || []).some(x => x.id === s1.id && x.hh === 7 && x.mm === 5 && (x.days || []).join(',') === '1,3,5');
      out.bad = !!T('schedule').run(c, {action:'create', prompt:'x', kind:'once', at:'2001-01-01 10:00'}).isError;
      out.c2 = T('schedule').run(c, {action:'create', prompt:'Kiểm tra máy chủ', in_minutes: 30}).text;
      const s2 = settings.schedules[settings.schedules.length-1];
      out.list = T('schedule').run(c, {action:'list'}).text;
      T('schedule').run(c, {action:'update', id: s1.id, enabled: false}); out.dis = s1.enabled === false;
      const realRun = runAgent; let ran = null; runAgent = x => { ran = x; };
      s2.at = Date.now() - 1000; tickSchedules();
      runAgent = realRun;
      const last = c.messages[c.messages.length-1];
      out.fired = !!ran && ran.id === c.id && last.role === 'user' && last.content[0].text.includes('Kiểm tra máy chủ');
      out.once = s2.enabled === false;
      T('schedule').run(c, {action:'delete', id: s1.id}); out.gone = !settings.schedules.some(x => x.id === s1.id);
      settings.schedules = settings.schedules.filter(x => x.id !== s2.id); saveSettings();
      return out; }""")
    check(all(x in r["tools"] for x in ["schedule", "bg_run", "bg_status", "bg_stop", "chart"]), "có đủ công cụ mới schedule/bg_run/bg_status/bg_stop/chart")
    check("Đã tạo lịch" in r["c1"] and r["s1"] == [True, "07:05", "1,3,5", True], f"schedule tạo lịch hằng ngày theo thứ, chạy trong đúng đoạn chat ({r['s1']})")
    check(r["native"], "lịch được đặt báo thức Android (kể cả khi app đóng)")
    check(r["bad"], "thời điểm đã qua → báo lỗi rõ")
    check("Báo cáo sáng" in r["list"] and "Kiểm tra máy chủ" in r["list"], "schedule list liệt kê các lịch")
    check(r["dis"], "schedule update tạm tắt lịch")
    check(r["fired"] and r["once"], "tới giờ: gửi prompt vào đúng đoạn chat đã tạo lịch và chạy agent; lịch một lần tự tắt")
    check(r["gone"], "schedule delete xoá lịch")

    print("== Lệnh chạy nền")
    r = pg.evaluate("""async () => { const T = n => TOOLS.find(t => t.name === n); const c = chat; const out = {};
      settings.bgAutoTurn = false;
      out.start = (await T('bg_run').run(c, {command: 'echo bat dau; sleep 1; echo xong roi; exit 3', name: 'thử nền'})).text;
      const id = (out.start.match(/#(bg[0-9a-z]+)/) || [])[1]; out.id = id || '';
      out.st1 = (await T('bg_status').run(c, {id})).text;
      for (let k = 0; k < 60 && BG.jobs.get(id).status === 'running'; k++) await new Promise(r => setTimeout(r, 200));
      await new Promise(r => setTimeout(r, 800));
      out.status = BG.jobs.get(id).status; out.code = BG.jobs.get(id).code;
      const last = c.messages[c.messages.length - 1]; out.notice = last.auto === true ? last.content[0].text : '';
      out.st2 = (await T('bg_status').run(c, {id})).text;
      out.list = (await T('bg_status').run(c, {})).text;
      const s = (await T('bg_run').run(c, {command: 'sleep 4', name: 'chờ lâu'})).text; const id2 = (s.match(/#(bg[0-9a-z]+)/) || [])[1];
      out.stop = T('bg_stop').run(c, {id: id2}).text; out.stopped = BG.jobs.get(id2).status;
      settings.bgAutoTurn = true;
      return out; }""")
    check(r["id"] and "đang chạy" in r["st1"], f"bg_run trả mã ngay, bg_status thấy đang chạy ({r['start'][:80]!r})")
    check(r["status"] == "failed" and r["code"] == 3, f"lệnh nền xong được ghi nhận trạng thái và exit code ({r['status']}, {r['code']})")
    check(r["id"] in r["notice"] and "xong roi" in r["notice"] and "exit 3" in r["notice"], f"xong → agent tự được báo kèm các dòng cuối ({r['notice'][:120]!r})")
    check("xong roi" in r["st2"] and r["id"] in r["list"], "bg_status đọc được đầu ra và liệt kê lệnh nền")
    check(r["stopped"] == "stopped" and "Đã dừng" in r["stop"], "bg_stop dừng lệnh nền")
    # lệnh nền hiện rõ: ô đếm trên khung nhắn tin + nhãn trạng thái trên dòng "Chạy nền"
    r = pg.evaluate("""async () => { const T = n => TOOLS.find(t => t.name === n); const c = chat; const out = {};
      settings.bgAutoTurn = false;
      const s = (await T('bg_run').run(c, {command: 'sleep 8', name: 'pill thử'})).text; const id = (s.match(/#(bg[0-9a-z]+)/) || [])[1]; out.id = id;
      c.messages.push({role:'assistant', ts: 222, content:[{type:'tool_use', id:'tu_pill', name:'bg_run', input:{name:'pill thử', command:'sleep 8'}}]});
      c.views = c.views || {}; c.views.tu_pill = {isError:false, text: s}; render(); updateComposer();
      await new Promise(r => setTimeout(r, 1300));
      out.shown = getComputedStyle(document.querySelector('#bgbar')).display !== 'none';
      out.n = document.querySelector('#bg-n').textContent;
      out.chip = (document.querySelector('#thread .tr[data-tid="tu_pill"] .bgst.run') || {}).textContent || '';
      document.querySelector('#bg-pill').click();
      out.rows = document.querySelectorAll('#bg-pop .bgr').length; out.pop = document.querySelector('#bg-pop').textContent;
      return out; }""")
    check(r["shown"] and r["n"] == "1", f"lệnh nền đang chạy → ô đếm hiện trên khung nhắn tin ({r['n']})")
    check("đang chạy" in r["chip"] and "0:0" in r["chip"], f"dòng Chạy nền có nhãn đang chạy kèm thời gian ({r['chip']!r})")
    check(r["rows"] == 1 and "pill thử" in r["pop"] and "0:0" in r["pop"], f"chạm ô đếm → danh sách tên, thời gian, nút dừng ({r['pop'][:60]!r})")
    pg.screenshot(path=os.path.join(SHOTS, "bg_pill.png"))
    pg.locator("#bg-pop [data-bgx]").click(); pg.wait_for_timeout(500)
    r = pg.evaluate("""() => { const c = chat; const out = {};
      out.hidden = getComputedStyle(document.querySelector('#bgbar')).display === 'none';
      out.chip = (document.querySelector('#thread .tr[data-tid="tu_pill"] .bgst.err') || {}).textContent || '';
      c.messages = c.messages.filter(m => m.ts !== 222); delete c.views.tu_pill; settings.bgAutoTurn = true; render(); return out; }""")
    check(r["hidden"] and "đã dừng" in r["chip"], f"bấm Dừng → ô đếm ẩn, nhãn đổi thành đã dừng ({r['chip']!r})")
    # nhắc chống kẹt và mọi tin app tự chèn: dòng gọn, không bao giờ là bong bóng; nội dung gửi model giữ nguyên
    r2 = pg.evaluate("""() => { const c = chat; const out = {};
      const w = '⚠ Có vẻ bạn đang LẶP LẠI thông tin/thao tác đã biết, hoặc đi SAI hướng tới mục tiêu. Đang lặp build. Hãy XEM LẠI và CHỈNH hướng đi.';
      c.messages.push({role:'user', auto:true, ts: 333, content:[{type:'text', text: w}]});
      c.messages.push({role:'user', auto:true, ts: 334, content:[{type:'text', text: 'Một thông báo hệ thống khác'}]}); render();
      out.bubble = [...document.querySelectorAll('#thread .u .b')].some(b => /LẶP LẠI|thông báo hệ thống khác/.test(b.textContent));
      const r = document.querySelector('#thread .autonote[data-tid="auto-333-0"]'); out.lab = r ? r.querySelector('.trh').textContent : '';
      out.warn = !!(r && r.querySelector('.warnc'));
      out.gen = !!document.querySelector('#thread .autonote[data-tid="auto-334-0"]');
      if (r) r.querySelector('.trh').click();
      const r1 = document.querySelector('#thread .autonote[data-tid="auto-333-0"]'); out.body = r1 ? r1.querySelector('.trb').textContent : '';
      out.sent = c.messages.find(m => m.ts === 333).content[0].text === w;
      c.messages = c.messages.filter(m => m.ts !== 333 && m.ts !== 334); render(); return out; }""")
    check(not r2["bubble"] and "Chống kẹt" in r2["lab"] and "nhắc model đổi hướng" in r2["lab"] and r2["warn"], f"nhắc chống kẹt hiện thành dòng gọn, không còn bong bóng ({r2['lab']!r})")
    check("Đang lặp build" in r2["body"] and r2["sent"], "chạm dòng chống kẹt → mở đủ nội dung; nội dung gửi model giữ nguyên")
    check(r2["gen"], "tin tự động khác cũng hiện thành dòng gọn")
    # thông báo tự động hiện GỌN như dòng lệnh (không còn bong bóng to), bấm mở thấy đầu ra và log
    r = pg.evaluate("""() => { const c = chat; const out = {};
      const n1 = '🔔 [Thông báo tự động] Lệnh chạy nền #bgx1 «build_x» bị lỗi (exit 135) sau 7 giây.\\n20 dòng cuối của đầu ra:\\nDONG-CUOI-XYZ\\nEXIT:1\\n(Log đầy đủ: /root/.octo-bg/bgx1.log). Hãy xử lý tiếp theo kết quả này.';
      const n2 = '⏰ Việc hẹn giờ «sao lưu» (mỗi ngày 8:00):\\nSao lưu thư mục work';
      c.messages.push({role:'user', auto:true, ts: 111, content:[{type:'text', text: n1 + '\\n\\n' + n2}]}); render();
      const rows = [...document.querySelectorAll('#thread .autonote[data-tid^="auto-111-"]')];
      out.n = rows.length; out.lab = rows.map(x => x.querySelector('.trh').textContent);
      out.bubble = [...document.querySelectorAll('#thread .u .b')].some(b => b.textContent.includes('Thông báo tự động'));
      out.err = !!(rows[0] && rows[0].querySelector('.errc')); out.ok = !!(rows[1] && rows[1].querySelector('.okc'));
      rows[0].querySelector('.trh').click();
      const r0 = document.querySelector('#thread .autonote[data-tid="auto-111-0"]'); out.body = r0 ? r0.querySelector('.trb').textContent : '';
      out.agent = c.messages[c.messages.length - 1].content[0].text.includes('Hãy xử lý tiếp');
      c.messages.pop(); render(); return out; }""")
    check(r["n"] == 2 and not r["bubble"], f"thông báo tự động hiện thành dòng gọn như lệnh, không còn bong bóng ({r['n']}, {r['bubble']})")
    check("#bgx1" in r["lab"][0] and "exit 135" in r["lab"][0] and r["err"] and r["ok"] and "sao lưu" in r["lab"][1], f"dòng thông báo ghi mã, tên, kết quả và dấu trạng thái {r['lab']}")
    check("DONG-CUOI-XYZ" in r["body"] and "/root/.octo-bg/bgx1.log" in r["body"], "bấm dòng thông báo mở ra các dòng cuối và đường dẫn log")
    check(r["agent"], "nội dung gửi cho agent không đổi")

    print("== Biểu đồ trong chat")
    r = pg.evaluate("""() => { const T = n => TOOLS.find(t => t.name === n); const c = chat; const out = {};
      const mk = (id, input) => { const res = T('chart').run(c, input); c.messages.push({role:'assistant', content:[{type:'tool_use', id, name:'chart', input}]}); c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id: id, content: res.text}]}); c.views = c.views || {}; c.views[id] = {isError: !!res.isError, text: res.text, view: res.view}; return res; };
      out.bar = mk('ch1', {type:'bar', title:'Doanh thu', unit:'tr', labels:['T1','T2','T3'], series:[{name:'2025', data:[10, 25, 17]}, {name:'2026', data:[12, 30, 21]}]}).text;
      mk('ch2', {type:'pie', title:'Thị phần', labels:['A','B','C'], series:[{data:[50, 30, 20]}]});
      mk('ch3', {type:'flow', title:'Quy trình', nodes:[{id:'a', label:'Bắt đầu'}, {id:'b', label:'Kiểm tra <b>x</b>'}, {id:'c', label:'Xong'}], edges:[{from:'a', to:'b'}, {from:'b', to:'c', label:'ok'}]});
      mk('ch4', {type:'svg', svg:'<svg viewBox="0 0 10 10"><script>window.__pwn=1</script><rect width="10" height="10" fill="red" onload="window.__pwn=2"/></svg>'});
      out.bad = !!T('chart').run(c, {type:'bar', labels:['x'], series:[{data:['abc']}]}).isError;
      saveChat(c); render(); return out; }""")
    pg.wait_for_timeout(500)
    check("biểu đồ cột" in r["bar"] and r["bad"], "chart kiểm tra dữ liệu và báo lại cho agent")
    check(pg.locator("#scroll .chartbox").count() >= 4, "biểu đồ hiện ngay trong khung chat")
    check(pg.locator(".chartbox .ch-bar").count() == 6, "biểu đồ cột: đủ 6 cột cho 2 dãy")
    check(pg.locator(".chartbox .ch-slice").count() == 3, "biểu đồ tròn: đủ 3 phần")
    check(pg.locator(".chartbox .ch-node").count() == 3 and "Kiểm tra <b>x</b>" in pg.locator(".chartbox .ch-flow").text_content(), "sơ đồ: đủ khối, chữ hiện nguyên văn (không thành mã HTML)")
    fx = pg.evaluate(r"""() => { const T = n => TOOLS.find(t => t.name === n); const c = chat;
      const input = {type:'flow', title:'Cơ học $\\hbar$', nodes:[
        {id:'a', label:'Toán tử Lượng tử \\n (Quantum Operators)'},
        {id:'b', label:'Phương trình Schrödinger \\n $i\\hbar\\frac{\\partial}{\\partial t}|\\psi\\rangle = \\hat{H}|\\psi\\rangle$'},
        {id:'d', label:'Giá $5 và $10'}],
        edges:[{from:'a', to:'b', label:'mô tả $\\psi$'}, {from:'a', to:'d'}]};
      const res = T('chart').run(c, input);
      c.messages.push({role:'assistant', content:[{type:'tool_use', id:'ch9', name:'chart', input}]}); c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id:'ch9', content: res.text}]});
      c.views = c.views || {}; c.views.ch9 = {isError: !!res.isError, text: res.text, view: res.view}; saveChat(c); render();
      const box = [...document.querySelectorAll('#scroll .chartbox')].find(b => b.textContent.includes('Quantum'));
      if (!box) return { missing: true, n: document.querySelectorAll('#scroll .chartbox').length, view: JSON.stringify(res.view).slice(0, 200), text: res.text };
      const nodes = [...box.querySelectorAll('.ch-node')].map(g => [...g.querySelectorAll('text')].map(t => t.textContent));
      const rects = [...box.querySelectorAll('.ch-node rect')], texts = [...box.querySelectorAll('.ch-node text')];
      const fit = rects.every((r, k) => { const g = r.parentNode, rb = r.getBBox(); return [...g.querySelectorAll('text')].every(t => { const b = t.getBBox(); return b.y >= rb.y - 0.5 && b.y + b.height <= rb.y + rb.height + 0.5; }); });
      const row = [...document.querySelectorAll('#scroll .tr .trh')].find(h => h.textContent.includes('Cơ học'));
      return { row: row ? row.textContent : '', nodes, title: box.querySelector('.ch-title').textContent, elab: [...box.querySelectorAll('.ch-elab')].map(t => t.textContent), fit,
        raw: box.textContent.includes('\\n') || box.textContent.includes('\\hbar') }; }""")
    check(not fx.get("missing"), f"sơ đồ có công thức hiện trong khung chat: {fx}")
    if fx.get("missing"): fx = {"nodes": [[], [""], []], "title": "", "elab": [""], "fit": False, "raw": True}
    check(fx["nodes"][0] == ["Toán tử Lượng tử", "(Quantum Operators)"] and not fx["raw"], f"sơ đồ: chữ \\n model gửi thành xuống dòng: {fx['nodes']}")
    check(__import__("unicodedata").normalize("NFC", fx["nodes"][1][-1]) == __import__("unicodedata").normalize("NFC", "iħ∂/∂t|ψ⟩ = H\u0302|ψ⟩") and fx["title"] == "Cơ học ħ" and "Cơ học ħ" in fx.get("row", "") and fx["elab"][0] == "mô tả ψ", f"sơ đồ: công thức $…$ hiện thành ký hiệu: {fx}")
    check(fx["nodes"][2] == ["Giá $5 và $10"] and fx["fit"], f"sơ đồ: giữ dấu $ tiền tệ, chữ nằm gọn trong khối: {fx}")
    pg.locator("#scroll .chartbox").last.scroll_into_view_if_needed()
    pg.screenshot(path=f"{SHOTS}/set_8_flowtex.png")
    pg.wait_for_timeout(300)
    check(pg.locator(".chartbox img.ch-img").count() == 1 and pg.evaluate("!window.__pwn && document.querySelectorAll('.chartbox script').length === 0"), "SVG tự viết hiện như ảnh, script bên trong không chạy")

    print("== Chọn văn bản trong tin của Octopus")
    sel = pg.evaluate("""(() => { closeAll(); const c = newChat(); c.messages.push({role:'user', content:[{type:'text', text:'hỏi'}]}, {role:'assistant', content:[{type:'text', text:'Xin chào bạn Xun, đây là câu trả lời'}]});
      chat = c; render(); openMsgMenu(1, false);
      const btn = document.querySelector('#sheet [data-s="select"]'); const has = !!btn; if (btn) btn.click();
      const pgOn = document.getElementById('selpage').classList.contains('on'); const body = document.getElementById('sel-body');
      const us = getComputedStyle(body).userSelect || getComputedStyle(body).webkitUserSelect;
      const r = document.createRange(); r.setStart(body.firstChild, 4); r.setEnd(body.firstChild, 8); const sl = window.getSelection(); sl.removeAllRanges(); sl.addRange(r);
      window.__copied = ''; document.getElementById('sel-copy').click(); const part = window.__copied;
      sl.removeAllRanges(); document.getElementById('sel-all').click(); const all = window.getSelection().toString();
      const back = window.__onBack(); const off = !document.getElementById('selpage').classList.contains('on');
      return { has, pgOn, text: body.textContent, us, part, all, back, off }; })()""")
    check(sel["has"] and sel["pgOn"] and sel["text"] == "Xin chào bạn Xun, đây là câu trả lời", f"nhấn giữ tin Octopus có 'Chọn văn bản', mở trang chọn chữ: {sel}")
    check(sel["us"] == "text" and sel["part"] == "chào", f"chữ chọn được từng từ, Sao chép chép đúng phần đã chọn: {sel}")
    check(sel["all"] == "Xin chào bạn Xun, đây là câu trả lời" and sel["back"] and sel["off"], f"Chọn tất cả chọn cả tin, nút quay lại đóng trang: {sel}")
    ov = pg.evaluate("""(() => { closeAll(); openSettings('ui'); const st = document.getElementById('s-overlay-st'); const r = st.getBoundingClientRect(), row = st.closest('.row').getBoundingClientRect();
      return { cls: st.className, tf: getComputedStyle(st).transform, inside: r.right <= row.right + 0.5 && r.left >= row.left && r.width > 20, txt: st.textContent }; })()""")
    check(ov["cls"].startswith("rst") and ov["tf"] in ("none", "") and ov["inside"], f"'Đã bật / Cấp quyền' ở Cửa sổ nổi nằm thẳng trong thẻ: {ov}")
    pg.evaluate("closeAll()")

    print("== Công thức toán trong tin của Octopus")
    mt = pg.evaluate(r"""(() => { closeAll(); const c = newChat();
      const txt = 'Tổng $\\vec{v}_1 + \\vec{v}_2$ theo quy tắc hình bình hành.\n- **Vector $\\vec{v}_1$ (Xanh):** hướng lên\n\n$$\\hat{H}|\\psi(t)\\rangle = i\\hbar\\frac{\\partial}{\\partial t}|\\psi(t)\\rangle$$\n\nGiá $5 và $10, hoặc $5-$10.\nMã `echo $HOME $PATH` với $\\hbar$ và $i^2 = -1$\n```bash\necho $a $b\n```';
      c.messages.push({role:'user', content:[{type:'text', text:'hỏi'}]}, {role:'assistant', content:[{type:'text', text: txt}]});
      chat = c; render();
      const a = [...document.querySelectorAll('#scroll .a')].pop() || document.getElementById('scroll');
      const T = a.textContent;
      return { katex: !!window.katex, inl: a.querySelectorAll('.mathi .katex').length, disp: a.querySelectorAll('.mathd .katex-display, .mathd .katex').length > 0,
        boldMath: !!a.querySelector('li b .mathi'), raw: /\\vec|\\frac|\\hbar/.test(T),
        money: T.includes('Giá $5 và $10, hoặc $5-$10.'), code: [...a.querySelectorAll('code')].some(x => x.textContent === 'echo $HOME $PATH'),
        block: [...a.querySelectorAll('pre code')].some(x => x.textContent.includes('echo $a $b')),
        font: getComputedStyle(a.querySelector('.mathi .mathnormal') || a).fontFamily }; })()""")
    pg.wait_for_timeout(400)
    check(mt["katex"] and mt["inl"] >= 4 and mt["disp"] and not mt["raw"], f"công thức $...$ và $$...$$ hiện thành công thức, không còn mã LaTeX: {mt}")
    check(mt["boldMath"], f"công thức trong chữ đậm của danh sách cũng được vẽ: {mt}")
    check(mt["money"] and mt["code"] and mt["block"], f"dấu $ tiền tệ, mã inline và khối code giữ nguyên: {mt}")
    check("KaTeX" in mt["font"], f"phông công thức đóng gói sẵn trong app: {mt}")
    pg.screenshot(path=f"{SHOTS}/set_6_math.png")
    pg.evaluate("closeAll()")

    print("== Lưu biểu đồ thành ảnh, hiện ảnh/video trong chat")
    pg.evaluate(r"""(() => { closeAll(); window.__saved = []; window.__media = {'/root/pic.png': {path: '/tmp/octo-media/pic.png'}, '/sdcard/Movies/clip.mp4': {path: '/storage/emulated/0/Movies/clip.mp4'}};
      const T = n => TOOLS.find(t => t.name === n); const c = newChat(); c.views = {};
      const mk = (id, name, input) => { const res = T(name).run(c, input); return Promise.resolve(res).then(r => { c.messages.push({role:'assistant', content:[{type:'tool_use', id, name, input}]}); c.messages.push({role:'user', content:[{type:'tool_result', tool_use_id: id, content: r.text}]}); c.views[id] = {isError: !!r.isError, text: r.text, view: r.view}; return r; }); };
      c.messages.push({role:'user', content:[{type:'text', text:'vẽ và hiện'}]});
      window.__mres = {};
      return mk('cs1', 'chart', {type:'bar', title:'Doanh thu quý', unit:'tr', labels:['T1','T2','T3'], series:[{name:'2025', data:[10, 25, 17]}, {name:'2026', data:[12, 30, 21]}]})
        .then(() => mk('md1', 'show_media', {src:'/root/pic.png', caption:'Ảnh thử'})).then(r => { window.__mres.img = r.text; })
        .then(() => mk('md2', 'show_media', {src:'/sdcard/Movies/clip.mp4'})).then(r => { window.__mres.vid = r.text; })
        .then(() => mk('md3', 'show_media', {src:'/root/khong-co.png'})).then(r => { window.__mres.miss = !!r.isError; })
        .then(() => mk('md4', 'show_media', {src:'/root/note.txt'})).then(r => { window.__mres.txt = !!r.isError; })
        .then(() => { c.messages.push({role:'assistant', content:[{type:'text', text:'Đây là ảnh: ![Ảnh md](/root/pic.png)'}]}); chat = c; render(); }); })()""")
    pg.wait_for_timeout(500)
    md = pg.evaluate(r"""(() => { const sc = document.getElementById('scroll');
      const img = sc.querySelector('.mediabox.mb-image img.mb-i'), vid = sc.querySelector('.mediabox.mb-video video.mb-v');
      return { res: window.__mres, imgSrc: img ? img.getAttribute('src') : '', vidSrc: vid ? vid.getAttribute('src') : '', controls: !!(vid && vid.controls),
        zoom: !!(img && img.classList.contains('zoomable')), boxes: sc.querySelectorAll('.mediabox').length,
        mdImg: !!sc.querySelector('.a .mediabox img[alt="Ảnh md"]'), saveBtns: sc.querySelectorAll('.mediabox [data-msave]').length,
        chartBtn: !!sc.querySelector('.chartbox [data-chsave]') }; })()""")
    check(md["imgSrc"] == "file:///tmp/octo-media/pic.png" and md["zoom"], f"show_media hiện ảnh của tệp trong chat, chạm để phóng to: {md}")
    check(md["vidSrc"] == "file:///storage/emulated/0/Movies/clip.mp4" and md["controls"], f"show_media hiện video có nút phát: {md}")
    check(md["res"].get("miss") and md["res"].get("txt"), f"tệp không có hoặc không phải ảnh/video thì báo lỗi cho agent: {md}")
    check(md["mdImg"] and md["boxes"] == 3, f"ảnh viết kiểu ![..](đường dẫn) trong tin cũng hiện: {md}")
    pg.screenshot(path=f"{SHOTS}/set_7_media.png")
    pg.locator("#scroll .mediabox.mb-image [data-msave]").first.click()
    pg.wait_for_timeout(200)
    sv = pg.evaluate("(() => window.__saved.slice())()")
    check(md["saveBtns"] == 3 and len(sv) == 1 and sv[0].get("path") == "/root/pic.png" and sv[0].get("mime") == "image/png", f"nút Lưu chép ảnh vào thư viện của máy: {sv}")
    check(md["chartBtn"], f"thẻ biểu đồ có nút Lưu ảnh: {md}")
    pg.locator("#scroll .chartbox [data-chsave]").first.click()
    pg.wait_for_timeout(1200)
    sv = pg.evaluate("(() => window.__saved.slice())()")
    last = sv[-1] if sv else {}
    check(len(sv) == 2 and last.get("mime") == "image/png" and last.get("head", "").startswith("iVBOR") and last.get("len", 0) > 2000 and last.get("name", "").startswith("Doanh-thu-quy-"), f"Lưu ảnh biểu đồ tạo tệp PNG đặt tên theo tiêu đề: {last}")
    check("Đã lưu vào" in pg.locator("#toast").inner_text(), "báo đã lưu ảnh")
    lk = pg.evaluate(r"""(() => { window.__saved = []; const c = chat; c.messages.push({role:'assistant', content:[{type:'text', text:'Ảnh mạng: ![Mèo](https://example.invalid/anh/meo.jpg) và video ![Clip](https://example.invalid/v/clip.mp4)'}]}); render();
      const btns = [...document.querySelectorAll('#scroll .mediabox [data-murl]')]; return { n: btns.length, urls: btns.map(b => b.dataset.murl), mimes: btns.map(b => b.dataset.mime) }; })()""")
    check(lk["n"] == 2 and lk["mimes"] == ["image/jpeg", "video/mp4"], f"ảnh và video từ link có nút Lưu: {lk}")
    pg.locator("#scroll .mediabox [data-murl]").nth(1).click()
    pg.wait_for_timeout(300)
    sv = pg.evaluate("(() => window.__saved.slice())()")
    check(len(sv) == 1 and sv[0].get("url") == "https://example.invalid/v/clip.mp4" and sv[0].get("mime") == "video/mp4" and "Movies/Octopus/clip.mp4" in pg.locator("#toast").inner_text(), f"Lưu video từ link tải về và báo nơi lưu: {sv}")
    pg.evaluate("closeAll()")

    print("== Nhóm chat: mọi phiên thuộc một nhóm")
    pr = pg.evaluate("""(() => { closeAll();
      const ok = projects.length >= 1 && index.every(x => projById(x.proj));
      const mk = (t) => { const c = newChat(); c.title = t; c.messages.push({role:'user', content:[{type:'text', text:t}]}, {role:'assistant', content:[{type:'text', text:'ok'}]}); saveChat(c); return c.id; };
      const a = mk('PJ thời tiết Hà Nội'), b = mk('PJ thời tiết Huế'), d = mk('PJ code app');
      return { ok, first: projects[0].name, cur: curProj().name, a, b, d, inCur: [a, b, d].every(id => projOfId(id) === settings.curProject) }; })()""")
    check(pr["ok"] and pr["first"] == "Chung" and pr["inCur"], f"phiên cũ và phiên mới đều thuộc nhóm (mặc định Chung): {pr}")
    pg.evaluate("(() => { createProject(); })()")
    pg.wait_for_timeout(250)
    pg.fill("#pje-name", "Thời tiết")
    pg.fill("#pje-instr", "Luôn trả lời nhiệt độ bằng độ C")
    pg.click("#cfm-ok")
    pg.wait_for_timeout(300)
    wid = pg.evaluate("(() => (projects.find(p => p.name === 'Thời tiết') || {}).id || '')()")
    check(bool(wid), "tạo nhóm mới bằng hộp Nhóm chat mới")
    pg.evaluate("closeAll(); openDrawer()")
    pg.wait_for_timeout(250)
    pg.click("#dr-selbtn")
    pg.locator(f'#dr-list [data-open="{pr["a"]}"]').click()
    pg.locator(f'#dr-list [data-open="{pr["b"]}"]').click()
    selt = pg.locator("#dr-selbar .dsb-n").inner_text()
    pg.screenshot(path=f"{SHOTS}/set_9_groups_select.png")
    pg.click('#dr-selbar [data-sb="move"]')
    pg.wait_for_timeout(250)
    pg.click(f'#sheet [data-s="go:{wid}"]')
    pg.wait_for_timeout(300)
    mv = pg.evaluate(f"""(() => ({{ a: projOfId('{pr["a"]}'), b: projOfId('{pr["b"]}'), d: projOfId('{pr["d"]}'), sel: !!drSel,
      shown: [...document.querySelectorAll('#dr-list [data-open]')].map(x => x.dataset.open) }}))()""")
    check("2" in selt and mv["a"] == wid and mv["b"] == wid and mv["d"] != wid and not mv["sel"], f"chọn nhiều 2 phiên rồi chuyển sang nhóm Thời tiết: {selt} {mv}")
    check(pr["a"] not in mv["shown"] and pr["d"] in mv["shown"], "ngăn kéo chỉ hiện phiên của nhóm đang mở")
    subs = pg.evaluate("(() => [...document.querySelectorAll('#dr-list .dr-i .dr-sub')].length)()")
    check(subs == 0, f"dòng phiên không có chữ phụ thừa khi không tìm kiếm ({subs})")
    fd = pg.evaluate("""(() => { const c = newChat(); c.title = 'PJ Mở trang thời tiết Hà Nội trong tuần này và tóm tắt nhiệt độ từng ngày'; c.messages.push({role:'user', content:[{type:'text', text:'x'}]}); saveChat(c); renderDrawer();
      const r = document.querySelector(`#dr-list [data-open="${c.id}"]`), sp = r.querySelector('span'), cs = getComputedStyle(sp);
      const cx = [...r.querySelectorAll('.dots circle')].map(x => x.getAttribute('cx'));
      return { to: cs.textOverflow, mask: (cs.webkitMaskImage || cs.maskImage || ''), cx, long: sp.scrollWidth > sp.clientWidth }; })()""")
    check(fd["to"] == "clip" and "gradient" in fd["mask"] and fd["long"], f"tên phiên dài mờ dần ở cuối, không có dấu …: {fd}")
    check(fd["cx"] == ["12", "12", "12"], f"nút menu của phiên là 3 chấm dọc: {fd['cx']}")
    pg.screenshot(path=f"{SHOTS}/set_9_groups_fade.png")
    pg.click("#dr-proj")
    pg.wait_for_timeout(250)
    pg.screenshot(path=f"{SHOTS}/set_9_groups_sheet.png")
    pg.click(f'#sheet [data-s="go:{wid}"]')
    pg.wait_for_timeout(300)
    sw = pg.evaluate(f"""(() => {{ const shown = [...document.querySelectorAll('#dr-list [data-open]')].map(x => x.dataset.open);
      const c = newChat(); c.messages.push({{role:'user', content:[{{type:'text', text:'x'}}]}}); const sp = systemPrompt(c, settings);
      return {{ cur: curProj().name, label: document.getElementById('dr-proj').textContent, shown, np: c.proj, instr: sp.includes('Luôn trả lời nhiệt độ bằng độ C') }}; }})()""")
    check(sw["cur"] == "Thời tiết" and "Thời tiết" in sw["label"] and pr["a"] in sw["shown"] and pr["d"] not in sw["shown"], f"đổi sang nhóm Thời tiết: ngăn kéo hiện đúng phiên của nhóm: {sw}")
    check(sw["np"] == wid and sw["instr"], "đoạn chat mới tạo trong nhóm đang mở, có hướng dẫn riêng của nhóm")
    pg.screenshot(path=f"{SHOTS}/set_9_groups_drawer.png")
    # sao chép 1 phiên sang nhóm Chung qua menu ⋯
    pg.locator(f'#dr-list [data-menu="{pr["a"]}"]').click()
    pg.wait_for_timeout(200)
    pg.click('#sheet [data-s="copy"]')
    pg.wait_for_timeout(250)
    chung = pg.evaluate("(() => projects.find(p => p.name === 'Chung').id)()")
    pg.click(f'#sheet [data-s="go:{chung}"]')
    pg.wait_for_timeout(300)
    cp = pg.evaluate(f"""(() => {{ const cs = index.filter(x => x.proj === '{chung}' && x.title === 'PJ thời tiết Hà Nội');
      const c = cs[0] && loadChat(cs[0].id); return {{ n: cs.length, msgs: c ? c.messages.length : 0, orig: projOfId('{pr["a"]}') }}; }})()""")
    check(cp["n"] == 1 and cp["msgs"] == 2 and cp["orig"] == wid, f"sao chép phiên sang nhóm Chung: bản gốc vẫn ở nhóm cũ: {cp}")
    # xoá nhóm còn phiên → chuyển phiên sang Chung rồi xoá
    pg.evaluate(f"(() => {{ closeAll(); deleteProject('{wid}'); }})()")
    pg.wait_for_timeout(250)
    pg.click('#sheet [data-s="move"]')
    pg.wait_for_timeout(250)
    pg.click(f'#sheet [data-s="go:{chung}"]')
    pg.wait_for_timeout(300)
    dl = pg.evaluate(f"""(() => ({{ gone: !projById('{wid}'), a: projOfId('{pr["a"]}'), cur: curProj().name }}))()""")
    check(dl["gone"] and dl["a"] == chung and dl["cur"] == "Chung", f"xoá nhóm còn phiên: hỏi trước, chuyển phiên sang nhóm khác rồi xoá: {dl}")
    last = pg.evaluate("(() => { closeAll(); projects.slice(1).forEach(p => { projects = projects.filter(x => x !== p); }); saveProjects(); deleteProject(projects[0].id); return projects.length; })()")
    check(last == 1, "không xoá được nhóm cuối cùng (mọi phiên phải thuộc một nhóm)")
    pg.evaluate(f"""(() => {{ deleteChats(index.filter(x => /^PJ /.test(x.title)).map(x => x.id)); closeAll(); }})()""")

    print("== Mỗi phiên nhớ mô hình riêng")
    cm = pg.evaluate("""(() => { closeAll();
      const keep = settings.activeProfile, ps = settings.profiles;
      const added = [];
      while (ps.length < 2) { const q = { id: 'tpm' + ps.length, provider: 'custom', model: 'thu-' + ps.length, name: 'Thử ' + ps.length, baseUrl: 'http://127.0.0.1:1' }; ps.push(q); added.push(q.id); }
      const p1 = ps[0].id, p2 = ps[1].id;
      const mk = t => { const c = newChat(); c.title = t; c.messages.push({role:'user', content:[{type:'text', text:t}]}); saveChat(c); return c; };
      let A = mk('PM phiên A'); chat = A; render(); setActive(p1);
      let B = mk('PM phiên B'); chat = B; render(); setActive(p2);
      const bModel = modelOfId(B.id);
      chat = loadChat(A.id); render();
      const out = { p1, p2, aOpen: settings.activeProfile, aModel: modelOfId(A.id), bModel, bProxy: chatSettings(loadChat(B.id)).activeProfile };
      out.newModel = newChat().model;
      // nhóm chat có mô hình mặc định p2: phiên mới theo p2, phiên A cũ vẫn p1
      const g = { id: 'pjm', name: 'PM nhóm', model: p2, created: Date.now(), used: Date.now() }; projects.push(g); saveProjects();
      const back = settings.curProject; switchProject('pjm');
      out.grpNew = chat.model; out.grpActive = settings.activeProfile; out.aAfter = modelOfId(A.id);
      projects = projects.filter(x => x.id !== 'pjm'); saveProjects(); switchProject(back);
      deleteChats(index.filter(x => /^PM /.test(x.title)).map(x => x.id));
      settings.profiles = ps.filter(x => !added.includes(x.id)); settings.activeProfile = keep; saveSettings(); chat = newChat(); render();
      return out; })()""")
    check(cm["bModel"] == cm["p2"] and cm["aModel"] == cm["p1"], f"đổi mô hình ở phiên B không đổi phiên A: {cm}")
    check(cm["aOpen"] == cm["p1"] and cm["bProxy"] == cm["p2"], f"mở lại phiên A dùng lại mô hình của A; phiên B (chạy nền) vẫn dùng mô hình của B: {cm}")
    check(cm["newModel"] == cm["p1"], f"phiên mới dùng mô hình đang dùng: {cm}")
    check(cm["grpNew"] == cm["p2"] and cm["grpActive"] == cm["p2"] and cm["aAfter"] == cm["p1"], f"mô hình mặc định của nhóm chat chỉ áp cho phiên mới, không đè phiên cũ: {cm}")

    print("== Tìm kiếm web: DuckDuckGo chặn (HTTP 202) thì chuyển nguồn khác")
    ws = pg.evaluate(r"""(async () => { const orig = Host.http, calls = [];
      const bing = '<ol id="b_results"><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=x&u=a1' + btoa('https://kienthuc.example.com/thien-van').replace(/=+$/, '') + '&ntb=1">Kiến Thức Khoa Học &amp; Thiên Văn</a></h2><div class="b_caption"><p>Trang tin thiên văn</p></div></li><li class="b_algo"><h2><a href="https://www.facebook.com/kienthucthienvan">Facebook</a></h2><p>Fanpage</p></li></ol>';
      Host.http = (m, u, h, b) => { calls.push(m + ' ' + u.replace(/\?.*$/, '')); if (/duckduckgo/.test(u)) return Promise.resolve({ status: 202, text: '<html>anomaly</html>' }); if (/bing\.com/.test(u)) return Promise.resolve({ status: 200, text: bing }); return Promise.resolve({ status: 500, text: '' }); };
      try {
        const T = TOOLS.find(t => t.name === 'web_search');
        const r = await T.run(null, { query: 'Kiến Thức Khoa Học Thiên Văn facebook' });
        Host.http = () => Promise.resolve({ status: 202, text: '' });
        const bad = await T.run(null, { query: 'x' });
        return { text: r.text, err: !!r.isError, n: (r.view && r.view.items || []).length, url0: r.view && r.view.items[0].url, calls, bad: bad.text, badErr: !!bad.isError };
      } finally { Host.http = orig; } })()""")
    check(not ws["err"] and ws["n"] == 2 and ws["url0"] == "https://kienthuc.example.com/thien-van", f"DuckDuckGo trả 202 → tự chuyển sang Bing, lấy đúng link thật: {ws}")
    check(any("POST https://html.duckduckgo.com/html/" in c for c in ws["calls"]) and any("lite.duckduckgo" in c for c in ws["calls"]), f"thử lại DuckDuckGo bằng POST và bản Lite trước khi đổi nguồn: {ws['calls']}")
    check(ws["badErr"] and "HTTP 202" in ws["bad"] and "Mojeek" in ws["bad"], f"mọi nguồn đều lỗi thì báo rõ từng nguồn: {ws['bad']}")

    print("== Việc phụ chạy nền song song, xong tự báo như lệnh chạy nền")
    sa = pg.evaluate(r"""(async () => { closeAll();
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const keepAuto = settings.bgAutoTurn; settings.bgAutoTurn = false;
      const origStart = AgentRun.prototype.start; let live = 0, peak = 0;
      AgentRun.prototype.start = async function () { live++; peak = Math.max(peak, live); await sleep(250); live--; this.chat.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'KQ: ' + this.chat.messages[0].content[0].text.split('\n')[0] }] }); };
      const out = {};
      try {
        const c = newChat(); c.title = 'SA thử việc phụ'; c.messages.push({ role: 'user', content: [{ type: 'text', text: 'giao việc' }] }); saveChat(c); chat = c; render();
        const hooks = { onToolStart() {}, onToolEnd() {}, onRetry() {}, onChange() {}, onStream() {}, onPrompt() {}, onDebug() {} };
        const r = new AgentRun(c, chatSettings(c), hooks);
        const t0 = Date.now(), res = [];
        for (let k = 1; k <= 6; k++) res.push(await r.runTool({ id: 'sp' + k, name: 'spawn_agent', input: { task: 'việc ' + k, background: true } }));
        out.fast = Date.now() - t0 < 200;
        out.ret = res.map(x => typeof x.content === 'string' ? x.content : JSON.stringify(x.content)).join(' | ').slice(0, 300);
        out.running = SUBS.running(c.id).length;
        render(); out.pill = document.getElementById('bg-n').textContent;
        // chờ hỏi kết quả của việc cuối bằng agent_result wait=true
        const last = SUBS.list(c.id).slice(-1)[0];
        const ar = await r.runTool({ id: 'ar1', name: 'agent_result', input: { id: last.id, wait: true } });
        out.ar = typeof ar.content === 'string' ? ar.content : '';
        for (let k = 0; k < 40 && SUBS.running(c.id).length; k++) await sleep(100);
        out.peak = peak; out.left = SUBS.running(c.id).length;
        const notes = c.messages.filter(m => m.auto && /Việc phụ #sa/.test(m.content[0].text));
        out.notes = notes.length; out.note0 = notes.length ? notes[0].content[0].text.slice(0, 120) : '';
        chat = c; render();
        out.rows = [...document.querySelectorAll('#thread .autonote .trh')].map(x => x.textContent).filter(x => /Việc phụ/.test(x)).length;
        // dừng: việc phụ nền đang chạy bị dừng theo agent chính
        const r2 = new AgentRun(c, chatSettings(c), hooks);
        await r2.runTool({ id: 'sp9', name: 'spawn_agent', input: { task: 'việc dừng', background: true } });
        await sleep(50); r2.stop(); for (let k = 0; k < 20 && SUBS.running(c.id).length; k++) await sleep(100);
        const st = SUBS.list(c.id).slice(-1)[0]; out.stopped = st.status;
        deleteChats([c.id]);
      } finally { AgentRun.prototype.start = origStart; settings.bgAutoTurn = keepAuto; }
      return out; })()""")
    check(sa["fast"] and sa["running"] >= 5 and "#sa" in sa["ret"] and "chạy nền" in sa["ret"], f"giao 6 việc phụ chạy nền: trả lời ngay, agent chính không phải chờ: {sa}")
    check(sa["peak"] <= 5 and sa["peak"] >= 2 and sa["left"] == 0, f"tối đa 5 việc phụ chạy cùng lúc (mặc định), việc còn lại xếp hàng rồi chạy hết: {sa}")
    check("KQ: việc 6" in sa["ar"], f"agent_result wait=true chờ và trả đúng kết quả: {sa['ar'][:120]}")
    check(sa["notes"] == 5 and sa["note0"].startswith("🤖 [Thông báo tự động] Việc phụ #sa") and sa["rows"] == 5, f"việc phụ xong tự báo vào hội thoại như lệnh chạy nền, hiện thành dòng gọn (việc đã chờ bằng agent_result thì không báo lại): {sa}")
    check(sa["stopped"] == "stopped", f"bấm dừng agent chính thì việc phụ nền cũng dừng: {sa['stopped']}")
    check(sa["pill"] not in ("", "0"), f"ô đếm chạy nền trên khung nhắn tin tính cả việc phụ: {sa['pill']}")

    print("== Tìm kiếm web: đọc đúng trang thật của Bing, nhận ra trang chống bot")
    ws2 = pg.evaluate(r"""(async () => { const orig = Host.http, T = TOOLS.find(t => t.name === 'web_search');
      // trang Bing thật trên điện thoại (12/2026): tiêu đề <h2> nằm TRONG link ở .b_algoheader
      const li = (u, t, sn, site) => '<li class="b_algo" data-id iid=SERP.5270><div class="b_tpcn"><a class="tilk" aria-label="' + site + '" RedirectUrl="" tabindex="-1" href="' + u + '" h="ID=SERP,5097.1"><div class="tptxt"><div class="tptt">' + site + '</div><div class="tpmeta"><div class="b_attribution" tabindex="-1"><cite>https://<strong>' + site + '</strong></cite></div></div></div></a></div><div class="b_algoheader"><a href="' + u + '" h="ID=SERP,5097.2"><h2>' + t + '</h2></a></div><div class="b_caption"><p class="b_lineclamp3" data-rslinkclamp-iid=""><span class="news_dt">1 ngày trước</span>&nbsp;&#0183;&#32;' + sn + '</p></div></li>';
      const bing = '<html><head><title>tin công nghệ - Tìm kiếm</title></head><body><ol id="b_context"></ol><ol id="b_results">' +
        li('https://vietnamnet.vn/cong-nghe', '<strong>C&#244;ng nghệ</strong> - Cập nhật <strong>tin C&#244;ng nghệ mới nhất</strong> 24/7', 'Tin tức C&#244;ng nghệ - Đọc tin về c&#244;ng nghệ', 'vietnamnet.vn') +
        li('https://www.24h.com.vn/cong-nghe-thong-tin-c55.html', '<strong>C&#244;ng nghệ</strong> - <strong>Tin tức</strong>, thủ thuật', 'Khám phá thế giới khoa học công nghệ', '24h.com.vn') + '</ol></body></html>';
      const duck = '<!DOCTYPE html><html><head><title>DuckDuckGo</title></head><body><div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div><div class="anomaly-modal__description">Please complete the following challenge to confirm this search was made by a human.</div></body></html>';
      const out = {};
      try {
        Host.http = (m, u) => Promise.resolve(/duckduckgo/.test(u) ? { status: /^GET/.test(m) ? 200 : 202, text: duck } : /bing\.com/.test(u) ? { status: 200, text: bing } : { status: 403, text: 'Sorry your network appears to be sending automated queries' });
        const r = await T.run(null, { query: 'tin công nghệ mới nhất hôm nay' });
        out.err = !!r.isError; out.items = (r.view && r.view.items || []).map(x => [x.title, x.url, x.snippet]);
        // mọi nguồn trả 200 nhưng trang lạ → báo lỗi rõ, KHÔNG báo "Không có kết quả"
        Host.http = () => Promise.resolve({ status: 200, text: '<html><body><div id="app"></div></body></html>' });
        const u = await T.run(null, { query: 'abc' }); out.unk = u.text; out.unkErr = !!u.isError;
        // DuckDuckGo ghi rõ không có kết quả → mới báo "Không có kết quả."
        Host.http = (m, u2) => Promise.resolve(/duckduckgo\.com\/html/.test(u2) ? { status: 200, text: '<div class="no-results">No results.</div>' } : { status: 403, text: '' });
        const n = await T.run(null, { query: 'zzqxqzzqx' }); out.none = n.text; out.noneErr = !!n.isError;
      } finally { Host.http = orig; }
      return out; })()""")
    check(not ws2["err"] and len(ws2["items"]) == 2 and ws2["items"][0][1] == "https://vietnamnet.vn/cong-nghe" and ws2["items"][0][0] == "Công nghệ - Cập nhật tin Công nghệ mới nhất 24/7", f"đọc đúng kết quả Bing theo trang thật (tiêu đề nằm trong link): {ws2['items']}")
    check(ws2["items"] and "Tin tức Công nghệ" in ws2["items"][0][2], f"lấy được đoạn trích của Bing: {ws2['items'][:1]}")
    check(ws2["unkErr"] and "Không có kết quả" not in ws2["unk"] and "không đọc được" in ws2["unk"], f"trang lạ không đọc được → báo lỗi rõ thay vì 'Không có kết quả': {ws2['unk']}")
    check(ws2["none"] == "Không có kết quả." and not ws2["noneErr"], f"chỉ báo 'Không có kết quả' khi trang ghi rõ không có: {ws2['none']}")

    print("== Công tắc không giới hạn số bước của agent con")
    pg.evaluate("closeAll(); settings.subUnlimited=false; settings.subAgentSteps=50; saveSettings(); openSettings('sub')"); pg.wait_for_timeout(300)
    su = pg.evaluate(r"""(async () => {
      const out = {};
      const sw = document.getElementById('s-subunlim'), row = document.getElementById('row-substeps');
      out.has = !!sw && !!row; out.vis0 = row && row.style.display !== 'none';
      sw.click(); out.on = settings.subUnlimited === true && /"subUnlimited":true/.test(Host.read('settings.json') || ''); out.hid = row.style.display === 'none';
      const origStart = AgentRun.prototype.start, seen = [];
      AgentRun.prototype.start = async function () { seen.push(this._maxSteps); this.chat.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'xong' }] }); };
      try {
        const c = newChat(); c.title = 'SU thử'; saveChat(c);
        const hooks = { onToolStart() {}, onToolEnd() {}, onRetry() {}, onChange() {}, onStream() {}, onPrompt() {}, onDebug() {} };
        const r = new AgentRun(c, chatSettings(c), hooks);
        await r.runTool({ id: 'u1', name: 'spawn_agent', input: { task: 'việc A' } });
        await r.runTool({ id: 'u2', name: 'spawn_agent', input: { task: 'việc B', max_steps: 5 } });
        sw.click(); out.off = settings.subUnlimited === false && row.style.display !== 'none';
        await r.runTool({ id: 'u3', name: 'spawn_agent', input: { task: 'việc C' } });
        deleteChats([c.id]);
      } finally { AgentRun.prototype.start = origStart; }
      out.seen = seen.map(x => x === Infinity ? 'inf' : x);
      closeAll(); return out; })()""")
    check(su["has"] and su["vis0"], f"Cài đặt › Agent con có công tắc không giới hạn số bước của agent con: {su}")
    check(su["on"] and su["hid"], f"bật công tắc: lưu cài đặt và ẩn ô số bước tối đa: {su}")
    check(su["seen"][:2] == ["inf", "inf"], f"khi bật, agent con chạy không giới hạn bước (kể cả khi agent tự đặt số bước): {su['seen']}")
    check(su["off"] and su["seen"][2:] == [50], f"tắt công tắc: hiện lại ô số bước, agent con quay về giới hạn 50: {su}")

    print("== Mục Agent con: số agent song song, nhóm API riêng, tự chọn API rảnh")
    pg.evaluate("closeAll(); openSettings('sub')"); pg.wait_for_timeout(300)
    ui = pg.evaluate(r"""(() => { const sec = document.getElementById('sec-sub'), grp = sec && sec.nextElementSibling, adv = document.getElementById('sec-adv').nextElementSibling;
      const ids = ['s-submodel', 's-subpar', 's-subunlim', 's-substeps'];
      const r = { sec: !!sec, inSub: ids.map(i => !!(grp && grp.querySelector('#' + i))), inAdv: ids.map(i => !!adv.querySelector('#' + i)), par: +document.getElementById('s-subpar').value,
        opt0: document.querySelector('#s-submodel option').textContent };
      closeAll(); return r; })()""")
    check(ui["sec"] and all(ui["inSub"]) and not any(ui["inAdv"]), f"Cài đặt có mục Agent con riêng chứa mọi cài đặt agent con, Nâng cao không còn: {ui}")
    order = pg.evaluate("(() => { openSettings(); const ids = [...document.querySelectorAll('#settings .sec')].map(e => e.id); closeAll(); return ids; })()")
    check(order.index("sec-sub") == order.index("sec-models") + 1, f"mục Agent con nằm ngay sau Mô hình AI đã lưu: {order}")
    check(ui["par"] == 5 and ui["opt0"] == "Giống agent chính", f"mặc định 5 agent con song song, mô hình giống agent chính: {ui}")
    sp = pg.evaluate(r"""(async () => { closeAll();
      const sleep = ms => new Promise(r => setTimeout(r, ms)); const out = {};
      const keepAuto = settings.bgAutoTurn; settings.bgAutoTurn = false; const keepPar = settings.subParallel;
      const origStart = AgentRun.prototype.start; let live = 0, peak = 0;
      AgentRun.prototype.start = async function () { live++; peak = Math.max(peak, live); await sleep(200); live--; this.chat.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }); };
      const hooks = { onToolStart() {}, onToolEnd() {}, onRetry() {}, onChange() {}, onStream() {}, onPrompt() {}, onDebug() {} };
      const c = newChat(); c.title = 'SP thử'; saveChat(c);
      try {
        const run = async n => { peak = 0; const r = new AgentRun(c, chatSettings(c), hooks); for (let k = 1; k <= 8; k++) await r.runTool({ id: 'p' + n + k, name: 'spawn_agent', input: { task: 'v' + k, background: true } }); for (let k = 0; k < 60 && SUBS.running(c.id).length; k++) await sleep(100); return [peak, SUBS.running(c.id).length]; };
        settings.subParallel = 2; out.two = await run(2);
        settings.subParallel = 5; out.five = await run(5);
        // tăng số song song khi đang có việc xếp hàng → chạy thêm ngay
        settings.subParallel = 1; peak = 0; const r = new AgentRun(c, chatSettings(c), hooks);
        for (let k = 1; k <= 3; k++) await r.runTool({ id: 'q' + k, name: 'spawn_agent', input: { task: 'w' + k, background: true } });
        await sleep(30); settings.subParallel = 3; SUBS.pump(); await sleep(60); out.bump = peak;
        for (let k = 0; k < 40 && SUBS.running(c.id).length; k++) await sleep(100);
      } finally { AgentRun.prototype.start = origStart; settings.bgAutoTurn = keepAuto; settings.subParallel = keepPar; deleteChats([c.id]); }
      return out; })()""")
    check(sp["two"] == [2, 0] and sp["five"] == [5, 0], f"cài 2 → tối đa 2 agent con chạy cùng lúc; cài 5 → 5; việc thừa xếp hàng rồi chạy hết: {sp}")
    check(sp["bump"] == 3, f"tăng số song song khi có việc đang chờ → chạy thêm ngay: {sp['bump']}")
    lb = pg.evaluate(r"""(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms)); const out = {};
      const keep = { profiles: settings.profiles, groups: settings.groups, ap: settings.activeProfile, sm: settings.subModel };
      const mk = i => ({ id: 'lbp' + i, name: 'Khoá ' + i, provider: 'custom', baseUrl: 'http://x' + i, model: 'm', key: 'k' + i });
      settings.profiles = (keep.profiles || []).concat([mk(1), mk(2), mk(3)]);
      const grp = { id: 'lbg', name: 'Nhóm thử', mode: 'failover', members: ['lbp1', 'lbp2', 'lbp3'] };
      settings.groups = (keep.groups || []).concat([grp]);
      const oO = window.streamOpenAI, oA = window.streamAnthropic, used = [];
      const fake = async cfg => { used.push(cfg.id); await sleep(150); return { blocks: [{ type: 'text', text: 'ok' }], stop: 'stop' }; };
      window.streamOpenAI = fake; window.streamAnthropic = fake;
      try {
        settings.activeProfile = 'lbg'; settings.subModel = '';
        out.mainBal = !!apiCfg(settings).balance;
        settings.activeProfile = 'lbp1'; settings.subModel = 'lbg';
        const ss = subSettings(settings); out.subAct = ss.activeProfile; out.subBal = !!apiCfg(ss).balance;
        // agent chính đang dùng API 1
        const mainCtl = { agentKey: 'main-x' }; await callModel(apiCfg(settings), '', [], [], null, mainCtl);
        used.length = 0;
        // 2 agent con gọi cùng lúc → tránh API 1, mỗi agent một API
        const ctls = [1, 2].map(i => ({ agentKey: 'sub-' + i }));
        await Promise.all(ctls.map(ct => callModel(apiCfg(ss), '', [], [], null, ct)));
        out.two = used.slice();
        // agent con thứ 3: cả 3 API đều có 1 agent → chọn ít nhất (cùng 1) — không lỗi
        used.length = 0; await callModel(apiCfg(ss), '', [], [], null, { agentKey: 'sub-3' }); out.third = used.slice();
        // agent con 1 xong lượt → API của nó rảnh, agent mới dùng ngay API đó
        const freed = API_USE.owner.get('sub-1'); API_USE.release(ctls[0]);
        used.length = 0; await callModel(apiCfg(ss), '', [], [], null, { agentKey: 'sub-4' }); out.reuse = [used[0] === freed, freed];
        // tích hợp: việc phụ dùng nhóm đã chọn trong Cài đặt › Agent con
        const origStart = AgentRun.prototype.start, seen = [];
        AgentRun.prototype.start = async function () { seen.push(this.settings.activeProfile); this.chat.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'x' }] }); };
        try {
          const c = newChat(); saveChat(c); const r = new AgentRun(c, settings, { onToolStart() {}, onToolEnd() {}, onRetry() {}, onChange() {}, onStream() {}, onPrompt() {}, onDebug() {} });
          await r.runTool({ id: 'z1', name: 'spawn_agent', input: { task: 'a' } });
          settings.subModel = ''; await r.runTool({ id: 'z2', name: 'spawn_agent', input: { task: 'b' } });
          deleteChats([c.id]);
        } finally { AgentRun.prototype.start = origStart; }
        out.seen = seen;
      } finally {
        window.streamOpenAI = oO; window.streamAnthropic = oA;
        ['main-x', 'sub-1', 'sub-2', 'sub-3', 'sub-4'].forEach(k => API_USE.owner.delete(k));
        settings.profiles = keep.profiles; settings.groups = keep.groups; settings.activeProfile = keep.ap; settings.subModel = keep.sm; saveSettings();
      }
      return out; })()""")
    check(lb["mainBal"] is False and lb["subAct"] == "lbg" and lb["subBal"] is True, f"agent con dùng nhóm API đã chọn và tự chia API; agent chính giữ cách chọn cũ: {lb}")
    check("lbp1" not in lb["two"] and len(set(lb["two"])) == 2, f"agent con tránh API agent chính đang dùng, 2 agent con gọi cùng lúc mỗi agent một API: {lb['two']}")
    check(len(lb["third"]) == 1 and lb["reuse"][0], f"khi mọi API đều có agent dùng thì chọn API ít agent nhất; agent xong lượt thì API đó rảnh lại: {lb}")
    check(lb["seen"] == ["lbg", "lbp1"], f"việc phụ chạy bằng nhóm đã chọn; để 'Giống agent chính' thì dùng mô hình của agent chính: {lb['seen']}")

    print("== Hoạt động của agent con hiện thu nhỏ trong thẻ Giao việc phụ")
    sv = pg.evaluate(r"""(async () => { closeAll();
      const sleep = ms => new Promise(r => setTimeout(r, ms)); const out = {};
      const keepAuto = settings.bgAutoTurn; settings.bgAutoTurn = false;
      const origStart = AgentRun.prototype.start; let gate; const wait = new Promise(r => gate = r);
      AgentRun.prototype.start = async function () {
        const c = this.chat;
        c.plan = { title: 'Kế hoạch con', steps: [{ text: 'Liệt kê thư mục', done: true }, { text: 'Báo kết quả', done: false }] };
        c.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Mình sẽ liệt kê thư mục trước.' }, { type: 'tool_use', id: 'svt1', name: 'bash', input: { command: 'ls -la /root/thu-muc-con' } }] });
        this.h.onChange(); this.h.onToolStart('svt1');
        await wait;
        c.views.svt1 = { isError: false, text: 'a.txt\nb.txt', view: { kind: 'term', cmd: 'ls -la /root/thu-muc-con', out: 'a.txt\nb.txt', cwd: '/root' } };
        this.h.onToolEnd('svt1');
        c.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'svt1', content: 'a.txt\nb.txt' }] });
        c.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Có 2 tệp: a.txt và b.txt.' }] });
        this.h.onChange();
      };
      const c = newChat(); c.title = 'SV thử'; c.messages.push({ role: 'user', content: [{ type: 'text', text: 'giao việc' }] });
      c.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'spv1', name: 'spawn_agent', input: { task: 'Liệt kê thư mục con', background: true } }] });
      saveChat(c); chat = c;
      try {
        let rr = null;
        const hooks = { onToolStart() {}, onToolEnd() {}, onRetry() {}, onChange() {}, onStream() {}, onPrompt() {}, onDebug() {}, onSub: () => render(), onSubLog: (a, b, l) => saveSubLog(a, b, l) };
        const r = new AgentRun(c, chatSettings(c), hooks);
        const res = await r.runTool({ id: 'spv1', name: 'spawn_agent', input: { task: 'Liệt kê thư mục con', background: true } });
        c.views.spv1 = { isError: false, text: typeof res.content === 'string' ? res.content : '' };
        c.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'spv1', content: c.views.spv1.text }] });
        await sleep(500); render();
        const box = () => document.querySelector('#thread .sv-box .sv-wrap');
        out.runLine = box() ? box().querySelector('.trh').textContent.replace(/\s+/g, ' ').trim() : '';
        out.spin = !!(box() && box().querySelector('.trh .spin'));
        box().querySelector('.trh').click(); await sleep(100);
        const b2 = box();
        out.openRows = [...b2.querySelectorAll('.sv .tr .trh')].map(x => x.textContent.replace(/\s+/g, ' ').trim());
        out.planTxt = (b2.querySelector('.sv-plan') || {}).textContent || '';
        out.text1 = [...b2.querySelectorAll('.sv .sv-a')].map(x => x.textContent.trim());
        out.rowSpin = !!b2.querySelector('.sv .tr .trh .spin');
        out.small = parseFloat(getComputedStyle(b2.querySelector('.sv .trh')).fontSize) < parseFloat(getComputedStyle(document.querySelector('#thread .tr .trh')).fontSize);
        gate(); for (let k = 0; k < 40 && SUBS.running(c.id).length; k++) await sleep(100);
        await sleep(500); render();
        const b3 = box();
        out.doneLine = b3 ? b3.querySelector('.trh').textContent.replace(/\s+/g, ' ').trim() : '';
        b3.querySelector('.sv .tr .trh').click(); await sleep(100);
        out.termOut = (box().querySelector('.sv .term') || {}).textContent || '';
        out.text2 = [...box().querySelectorAll('.sv .sv-a')].map(x => x.textContent.trim());
        out.saved = !!(c.subLogs && c.subLogs.spv1 && c.subLogs.spv1.msgs.length === 2);
        const back = loadChat(c.id); out.disk = !!(back && back.subLogs && back.subLogs.spv1 && back.subLogs.spv1.views.svt1);
        // việc phụ chạy trực tiếp (không nền) cũng có phần thu nhỏ
        c.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'spv2', name: 'spawn_agent', input: { task: 'Việc trực tiếp' } }] });
        AgentRun.prototype.start = async function () { this.chat.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'xong trực tiếp' }] }); this.h.onChange(); };
        await r.runTool({ id: 'spv2', name: 'spawn_agent', input: { task: 'Việc trực tiếp' } });
        out.direct = !!(c.subLogs.spv2 && c.subLogs.spv2.status === 'done');
        render(); out.boxes = document.querySelectorAll('#thread .sv-box').length;
        deleteChats([c.id]);
      } finally { AgentRun.prototype.start = origStart; settings.bgAutoTurn = keepAuto; open.clear(); }
      return out; })()""")
    check("Agent con" in sv["runLine"] and "đang chạy" in sv["runLine"] and "Chạy lệnh" in sv["runLine"] and sv["spin"], f"thẻ Giao việc phụ có dòng Agent con đang chạy, kèm công cụ đang dùng: {sv['runLine']}")
    check(any("ls -la /root/thu-muc-con" in x for x in sv["openRows"]) and sv["rowSpin"], f"mở ra thấy từng công cụ agent con gọi, đang chạy có vòng quay: {sv['openRows']}")
    check("Kế hoạch con" in sv["planTxt"] and sv["text1"] == ["Mình sẽ liệt kê thư mục trước."], f"hiện kế hoạch và lời agent con như agent chính: {sv['planTxt']} {sv['text1']}")
    check(sv["small"], "phần của agent con thu nhỏ hơn dòng công cụ của agent chính")
    check("xong" in sv["doneLine"] and "1 công cụ" in sv["doneLine"], f"xong: dòng Agent con báo xong, số công cụ: {sv['doneLine']}")
    check("b.txt" in sv["termOut"] and "Có 2 tệp: a.txt và b.txt." in sv["text2"], f"mở công cụ của agent con thấy kết quả lệnh; có câu trả lời cuối: {sv}")
    check(sv["saved"] and sv["disk"], f"hoạt động agent con được lưu vào đoạn chat, mở lại vẫn xem được: {sv}")
    check(sv["direct"] and sv["boxes"] == 2, f"việc phụ chạy trực tiếp cũng có phần thu nhỏ: {sv}")

    print("== Sao lưu và khôi phục toàn bộ dữ liệu sang máy khác")
    bk = pg.evaluate(r"""(async () => { closeAll();
      const sleep = ms => new Promise(r => setTimeout(r, ms)); const out = {};
      const snap = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('octo:')) snap[k] = localStorage.getItem(k); }
      const keepS = JSON.parse(JSON.stringify(settings)), keepI = JSON.parse(JSON.stringify(index)), keepP = JSON.parse(JSON.stringify(projects));
      window.__bakReload = () => { window.__reloaded = (window.__reloaded || 0) + 1; };
      try {
        settings.profiles = (settings.profiles || []).concat([{ id: 'bkp1', name: 'Khoá sao lưu', provider: 'custom', baseUrl: 'http://bk', model: 'm', key: 'sk-BAKTEST-123456' }]);
        settings.groups = (settings.groups || []).concat([{ id: 'bkg1', name: 'Nhóm sao lưu', mode: 'failover', members: ['bkp1'] }]);
        settings.subParallel = 3; settings.memory = (settings.memory || []).concat([{ id: 'bkm1', text: 'Thích trả lời ngắn' }]); saveSettings();
        const c1 = newChat(); c1.title = 'BK một'; c1.model = 'bkg1'; c1.messages.push({ role: 'user', content: [{ type: 'text', text: 'xin chào sao lưu' }] }, { role: 'assistant', content: [{ type: 'text', text: 'chào bạn' }] }); saveChat(c1);
        const c2 = newChat(); c2.title = 'BK hai'; c2.messages.push({ role: 'user', content: [{ type: 'text', text: 'phiên hai' }] }); saveChat(c2);
        const obj = bakCollect();
        out.collect = [!!obj.chats[c1.id], obj.chats[c1.id] && obj.chats[c1.id].messages.length, obj.settings.subParallel, (obj.settings.profiles || []).some(p => p.key === 'sk-BAKTEST-123456')];
        const enc = await bakPack(obj, 'mk1234'), plain = await bakPack(obj, '');
        const h = JSON.parse(enc); out.head = [h.app, h.enc, h.gz, h.chats >= 2];
        out.hidden = !enc.includes('sk-BAKTEST');
        let wrong = ''; try { await bakUnpack(enc, async t => t < 5 ? 'sai-mat-khau' : null); } catch (e) { wrong = e.message; } out.wrong = wrong;
        out.cancel = (await bakUnpack(enc, async () => null)) === null;
        const back = await bakUnpack(enc, async () => 'mk1234');
        out.round = [back.chats[c1.id].messages[0].content[0].text, back.settings.subParallel, back.index.some(x => x.id === c2.id && x.title === 'BK hai')];
        let bad = ''; try { await bakUnpack('{"x":1}', async () => null); } catch (e) { bad = e.message; } out.bad = bad;
        // "máy khác": xoá sạch dữ liệu rồi thay thế toàn bộ
        Object.keys(snap).forEach(k => localStorage.removeItem(k)); index = []; 
        const r = bakApply(back, 'replace');
        const ss = JSON.parse(Host.read('settings.json')), ix = JSON.parse(Host.read('chats.json')), cc = JSON.parse(Host.read(`chats/${c1.id}.json`));
        out.replace = [r.chats >= 2, ss.profiles.some(p => p.key === 'sk-BAKTEST-123456'), ss.groups.some(g => g.id === 'bkg1'), ss.subParallel, ix.length === Object.keys(back.chats).length, cc.messages[1].content[0].text, (ix.find(x => x.id === c1.id) || {}).model];
        // gộp: máy đang có mô hình + phiên riêng → giữ cái đang có, thêm cái thiếu, phiên mới hơn thì giữ
        Host.write('settings.json', JSON.stringify({ profiles: [{ id: 'other1', name: 'Máy kia', provider: 'custom', key: 'k-other' }], activeProfile: 'other1', subParallel: 7, memory: [{ id: 'bkm1', text: 'Thích trả lời ngắn' }] }));
        const own = { id: 'cown', title: 'Phiên máy này', updated: Date.now() + 100000 }; Host.write('chats/cown.json', JSON.stringify({ id: 'cown', messages: [] }));
        const newer = { id: c2.id, title: 'BK hai (máy này mới hơn)', updated: Date.now() + 100000 };
        Host.write('chats.json', JSON.stringify([own, newer])); Host.write(`chats/${c2.id}.json`, JSON.stringify({ id: c2.id, messages: [{ role: 'user', content: [{ type: 'text', text: 'bản mới hơn' }] }] }));
        bakApply(back, 'merge');
        const ms = JSON.parse(Host.read('settings.json')), mi = JSON.parse(Host.read('chats.json'));
        out.merge = [ms.profiles.map(p => p.id).sort().join(','), ms.activeProfile, ms.subParallel, ms.memory.length, mi.some(x => x.id === 'cown'), mi.some(x => x.id === c1.id), (mi.find(x => x.id === c2.id) || {}).title, JSON.parse(Host.read(`chats/${c2.id}.json`)).messages[0].content[0].text];
        // giao diện: mục Sao lưu & khôi phục, nút Sao lưu ghi tệp, nút Khôi phục đọc tệp và hỏi thay thế / gộp
        Object.keys(snap).forEach(k => localStorage.setItem(k, snap[k]));
        settings = JSON.parse(JSON.stringify(keepS)); index = JSON.parse(JSON.stringify(keepI)); projects = JSON.parse(JSON.stringify(keepP));
        window.__bakLock = false;
        openSettings('bak'); await sleep(300);
        out.ui = [!!document.getElementById('sec-bak'), !!document.getElementById('bak-save'), !!document.getElementById('bak-restore'), (document.querySelector('.bak-warn') || {}).textContent || ''];
        window.__saved = [];
        document.getElementById('bak-pw').value = 'mk1234'; document.getElementById('bak-save').click();
        for (let k = 0; k < 50 && !document.querySelector('.cfm-mask'); k++) await sleep(100);
        const sv = window.__saved.slice(-1)[0] || {}; out.saved = [sv.name || '', sv.mime || '', (document.querySelector('.cfm-msg') || {}).textContent || ''];
        document.querySelector('#cfm-ok') && document.querySelector('#cfm-ok').click(); await sleep(250);
        const f = new File([plain], 'octopus-backup.json', { type: 'application/json' }), dt = new DataTransfer(); dt.items.add(f);
        const inp = document.getElementById('bak-file'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
        for (let k = 0; k < 50 && !document.querySelector('.cfm-btns.col'); k++) await sleep(100);
        out.choice = [...document.querySelectorAll('.cfm-btns.col .cfm-btn')].map(b => b.textContent);
        out.choiceMsg = (document.querySelector('.cfm-msg') || {}).textContent || '';
        document.querySelector('[data-cfm="0"]').click();
        for (let k = 0; k < 30 && !window.__reloaded; k++) await sleep(100);
        out.reloaded = window.__reloaded || 0; out.lock = !!window.__bakLock;
      } finally {
        window.__bakLock = false; delete window.__bakReload;
        for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k.startsWith('octo:')) localStorage.removeItem(k); }
        Object.keys(snap).forEach(k => localStorage.setItem(k, snap[k]));
        settings = keepS; index = keepI; projects = keepP; closeAll();
      }
      return out; })()""")
    check(bk["collect"][0] and bk["collect"][1] == 2 and bk["collect"][2] == 3 and bk["collect"][3], f"sao lưu gom đủ cài đặt, API key, nhóm, agent con, mọi phiên kèm tin nhắn: {bk['collect']}")
    check(bk["head"][0] == "octopus-backup" and bk["head"][1] is True and bk["head"][3] and bk["hidden"], f"tệp có mật khẩu được mã hoá: {bk['head']}")
    check(bk["wrong"] == "Sai mật khẩu" and bk["cancel"], f"sai mật khẩu báo rõ; huỷ nhập thì không khôi phục: {bk['wrong']}")
    check(bk["round"] == ["xin chào sao lưu", 3, True], f"giải mã đúng mật khẩu ra đủ dữ liệu: {bk['round']}")
    check("không phải bản sao lưu" in bk["bad"], f"tệp lạ thì báo không phải bản sao lưu: {bk['bad']}")
    check(bk["replace"][:6] == [True, True, True, 3, True, "chào bạn"] and bk["replace"][6] == "bkg1", f"máy mới: thay thế toàn bộ ra đủ cài đặt, mô hình + key, nhóm API, agent con, phiên và mô hình riêng của phiên: {bk['replace']}")
    check("bkp1" in bk["merge"][0].split(",") and "other1" in bk["merge"][0].split(",") and bk["merge"][1] == "other1" and bk["merge"][2] == 7 and bk["merge"][3] == 1, f"gộp: giữ cài đặt máy đang có, thêm mô hình thiếu, không nhân đôi trí nhớ: {bk['merge']}")
    check(bk["merge"][4] and bk["merge"][5] and bk["merge"][6] == "BK hai (máy này mới hơn)" and bk["merge"][7] == "bản mới hơn", f"gộp: giữ phiên của máy này, thêm phiên thiếu, phiên máy này mới hơn thì giữ: {bk['merge']}")
    check(bk["ui"][0] and bk["ui"][1] and bk["ui"][2] and "API key" in bk["ui"][3], f"Cài đặt có mục Sao lưu & khôi phục, có cảnh báo tệp chứa API key: {bk['ui']}")
    check(bk["saved"][0].startswith("octopus-backup-") and bk["saved"][0].endswith(".json") and bk["saved"][0] in bk["saved"][2] and "API key" in bk["saved"][2], f"bấm Sao lưu ghi tệp và báo nơi lưu: {bk['saved']}")
    check(bk["choice"][:2] == ["Gộp vào dữ liệu hiện có", "Thay thế toàn bộ"] and "đoạn chat" in bk["choiceMsg"], f"bấm Khôi phục đọc tệp, hỏi gộp hay thay thế: {bk['choice']} {bk['choiceMsg'][:80]}")
    check(bk["reloaded"] == 1 and bk["lock"], f"khôi phục xong thì mở lại app, không để dữ liệu cũ ghi đè: {bk}")

    print("== Nhóm API dự phòng: vượt hạn mức thì dùng tiếp API kế, hết vòng mới quay lại API đầu")
    fr = pg.evaluate(r"""(async () => {
      const keep = { profiles: settings.profiles, groups: settings.groups, ap: settings.activeProfile };
      const mk = i => ({ id: 'frp' + i, name: 'API ' + i, provider: 'custom', baseUrl: 'http://fr' + i, model: 'm', key: 'k' + i });
      settings.profiles = (keep.profiles || []).concat([mk(1), mk(2), mk(3)]);
      const g = { id: 'frg', name: 'Vòng', mode: 'failover', members: ['frp1', 'frp2', 'frp3'], fails: {}, disabled: {}, cool: {} };
      settings.groups = (keep.groups || []).concat([g]); settings.activeProfile = 'frg'; SETTINGS = settings;
      const oO = window.streamOpenAI, oA = window.streamAnthropic; let fail = new Set(), calls = [];
      const fake = async cfg => { calls.push(cfg.id); if (fail.has(cfg.id)) throw Object.assign(new Error('Rate limit exceeded: requests per minute (HTTP 429)'), { status: 429 }); return { blocks: [{ type: 'text', text: 'ok' }], stop: 'stop' }; };
      window.streamOpenAI = fake; window.streamAnthropic = fake;
      const out = [];
      const step = async (f, clear) => { fail = new Set(f); (clear || []).forEach(id => delete g.cool[id]); calls = []; const r = await callModel(apiCfg(settings), 'S', [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], [], () => {}, {}); out.push([r.servedBy, calls.join('>')]); };
      try {
        await step(['frp1']);                  // API 1 vượt hạn mức phút → API 2
        await step([], ['frp1']);              // API 1 đã nghỉ xong nhưng vẫn dùng tiếp API 2
        await step([]);
        await step(['frp2'], []);              // API 2 vượt hạn mức → API 3
        await step(['frp3'], ['frp1', 'frp2']);   // API 3 vượt hạn mức → hết danh sách, quay lại API 1
        await step([], ['frp3']);              // dùng tiếp API 1
      } finally {
        window.streamOpenAI = oO; window.streamAnthropic = oA;
        settings.profiles = keep.profiles; settings.groups = keep.groups; settings.activeProfile = keep.ap; saveSettings();
      }
      return out; })()""")
    check([x[0] for x in fr] == ["API 2", "API 2", "API 2", "API 3", "API 1", "API 1"], f"dự phòng: vượt hạn mức thì dùng tiếp API kế, không quay lại API số 1 khi chưa hết vòng: {fr}")
    check(fr[1][1] == "frp2" and fr[2][1] == "frp2" and fr[4][1].endswith("frp3>frp1") and fr[5][1] == "frp1", f"không gọi thử lại API đầu sau khi nó nghỉ xong; hết danh sách mới quay lại API 1: {fr}")

    print("== Danh sách thẻ trình duyệt cho agent")
    tb = pg.evaluate(r"""(async () => {
      const orig = Host.browserCmd;
      Host.browserCmd = async (cmd) => ({ ok: true, result: { tabs: [
        { label: 1, main: true, active: true, shown: false, locked: false, title: 'Agent', url: 'about:blank' },
        { label: 2, main: false, active: false, shown: false, locked: false, title: '', url: 'about:blank' },
        { label: 3, main: false, active: false, shown: true, locked: false, title: 'Kaggle: The World', url: 'https://www.kaggle.com/' },
        { label: 4, main: false, active: false, shown: false, locked: true, title: '(thẻ khoá)', url: '' } ] } });
      try { const r = await TOOL.browser_tab.run(chat || newChat(), { action: 'list' }); return r.text || JSON.stringify(r); }
      finally { Host.browserCmd = orig; } })()""")
    check("Đang mở 4 thẻ" in tb and "#" not in tb and "Thẻ 3" in tb and "Kaggle" in tb and "kaggle.com" in tb and "đang hiện trên màn hình" in tb.split("Thẻ 3")[1].split("\n")[0] and "KHOÁ" in tb and "đang làm việc" in tb.split("Thẻ 1")[1].split("\n")[0], f"agent thấy đủ mọi thẻ, thẻ nào đang hiện, thẻ nào đang làm việc, thẻ khoá: {tb}")

    print("== Hiện phần suy luận của mô hình")
    rz = pg.evaluate(r"""(async () => { closeAll();
      const sleep = ms => new Promise(r => setTimeout(r, ms)); const out = {};
      const keepS = { a: settings.showReasoning, b: settings.geminiThoughts }; settings.showReasoning = true; settings.geminiThoughts = true; SETTINGS = settings;
      const c = newChat(); c.title = 'RZ thử';
      const long = 'Bước 1: đọc đề. '.repeat(1500) + 'KẾT LUẬN-CUỐI';
      c.messages.push({ role: 'user', content: [{ type: 'text', text: 'tính 2+2' }] });
      c.messages.push({ role: 'assistant', reasoning: long, reasoningMs: 8000, content: [{ type: 'text', text: 'Bằng 4.' }] });
      c.messages.push({ role: 'user', content: [{ type: 'text', text: 'cảm ơn' }] });
      c.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Không có gì.' }] });
      saveChat(c); chat = c; render(); await sleep(100);
      const sn = document.querySelectorAll('#thread .rzs');
      out.count = sn.length; out.closed = sn[0] && !sn[0].classList.contains('open') && !!sn[0].querySelector('.rzs-t') && !sn[0].querySelector('.rzs-full');
      out.inAns = !!(sn[0] && sn[0].closest('.rza')); out.order = sn[0] && sn[0].closest('.rza').nextElementSibling ? sn[0].closest('.rza').nextElementSibling.textContent.trim() : '';
      out.oneLine = sn[0] ? sn[0].getBoundingClientRect().height < 30 : false;
      out.noSecs = !/giây/.test(document.getElementById('thread').textContent);
      sn[0].click(); await sleep(100);
      const t = document.querySelector('#thread .rzs .rzs-full'); out.full = t ? t.textContent.length : 0; out.end = t ? t.textContent.endsWith('KẾT LUẬN-CUỐI') : false;
      // nhiều đoạn suy luận quanh lệnh → mỗi đoạn gắn vào đúng bước nó dẫn tới; đoạn ngắn vẫn giữ
      const c3 = newChat(); c3.title = 'RZ nhiều đoạn';
      c3.messages.push({ role: 'user', content: [{ type: 'text', text: 'thời tiết' }] });
      c3.messages.push({ role: 'assistant', reasoning: 'Cần tìm dự báo thời tiết Hà Nội hôm nay trước, rồi mở trang chi tiết.', reasoningMs: 4000, content: [{ type: 'tool_use', id: 'rzm1', name: 'web_search', input: { query: 'thời tiết' } }] });
      c3.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rzm1', content: 'ok' }] });
      c3.messages.push({ role: 'assistant', reasoning: 'ok', reasoningMs: 300, content: [{ type: 'tool_use', id: 'rzm2', name: 'web_search', input: { query: 'thời tiết 2' } }] });
      c3.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rzm2', content: 'ok' }] });
      c3.messages.push({ role: 'assistant', reasoning: '   ', content: [{ type: 'tool_use', id: 'rzm3', name: 'web_search', input: { query: 'thời tiết 3' } }] });
      c3.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rzm3', content: 'ok' }] });
      c3.messages.push({ role: 'assistant', reasoning: 'Đã có đủ số liệu, giờ tóm tắt lại cho người dùng thật ngắn gọn.', reasoningMs: 3000, content: [{ type: 'text', text: 'Trời mát.' }] });
      c3.views = { rzm1: { isError: false, text: 'ok' }, rzm2: { isError: false, text: 'ok' }, rzm3: { isError: false, text: 'ok' } };
      open.delete('rz:1'); chat = c3; render(); await sleep(50);
      const rows = [...document.querySelectorAll('#thread .trw')];
      out.multi = [document.querySelectorAll('#thread .rzs').length, rows.map(w => w.querySelector('.rzs') ? w.querySelector('.rzs').textContent.trim() : '').map(x => x.slice(0, 12)), !!document.querySelector('#thread .rza .rzs'), document.querySelectorAll('#thread .rzl, #thread .rz-sec').length];
      out.firstAbove = rows[0] ? (rows[0].firstElementChild && rows[0].firstElementChild.classList.contains('rzs')) : false;
      document.querySelectorAll('#thread .rzs')[1].click(); await sleep(50);
      out.inlineOpen = [document.querySelectorAll('#thread .rzs.open').length, document.querySelector('#thread .rzs.open .rzs-full') ? document.querySelector('#thread .rzs.open .rzs-full').textContent : ''];
      chat = c; render(); await sleep(50);
      const wire = JSON.stringify(toOpenAI('S', c.messages, false, {}));
      out.notSent = !wire.includes('Bước 1: đọc đề') && wire.includes('Bằng 4.');
      const l1 = turnHTML([{ type: 'reasoning', text: 'Mình cần tìm tin. Trước hết, xem nguồn chính thống rồi so sánh', t0: Date.now() - 3000 }], false, true);
      const l2 = turnHTML([{ type: 'reasoning', text: 'Mình đã nghĩ xong phần này rồi, giờ trả lời thôi.', t0: Date.now() - 5000, t1: Date.now() - 1000 }, { type: 'text', text: 'Trả lời' }], false, true);
      out.live = [/rzg/.test(l1) && /rz-dot/.test(l1), /Trước hết, xem nguồn/.test(l1), !/rzg/.test(l2) && !/rz-dot/.test(l2) && /class="rza"/.test(l2)];
      // luồng OpenAI (OpenRouter/DeepSeek): gom reasoning_content và reasoning
      const oH = Host.stream, ups = []; let bodies = [], mode = 'oai';
      Host.stream = (m, u, h, body, onData) => { bodies.push(JSON.parse(body));
        const ev = mode === 'oai' ? [{ choices: [{ delta: { reasoning_content: 'Nghĩ A. ' } }] }, { choices: [{ delta: { reasoning: 'Nghĩ B.' } }] }, { choices: [{ delta: { content: 'Xong' }, finish_reason: 'stop' }] }]
          : [{ choices: [{ delta: { content: '<thought>Gemini nghĩ ' } }] }, { choices: [{ delta: { content: 'tiếp.</thought>' } }] }, { choices: [{ delta: { content: 'Trả lời Gemini' }, finish_reason: 'stop' }] }];
        const pr = (async () => { if (mode === 'reject' && bodies.length === 1) return { status: 400, text: JSON.stringify({ error: { code: 400, message: 'Invalid JSON payload received. Unknown name "extra_body": Cannot find field.' } }) };
          for (const e of ev) onData('data: ' + JSON.stringify(e) + '\n\n'); onData('data: [DONE]\n\n'); return { status: 200, text: '' }; })(); pr.cancel = () => {}; return pr; };
      const gem = { base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', key: 'k', wire: 'openai', provider: 'gemini', reasoning: 'auto' };
      try {
        const r = await streamOpenAI({ base: 'http://x', model: 'm', key: 'k', wire: 'openai', provider: 'custom' }, 'S', [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], [], b => ups.push(b.map(x => x.type).join(',')), {});
        out.stream = [r.reasoning, r.blocks.map(b => b.type).join(','), ups.some(x => x.startsWith('reasoning')), !('extra_body' in bodies[0])];
        mode = 'gem'; bodies = [];
        const r2 = await streamOpenAI(gem, 'S', [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], [], () => {}, {});
        out.gem = [JSON.stringify(bodies[0].extra_body || null), r2.reasoning, r2.blocks.map(b => b.text).join('|')];
        const lvBody = async (c2, lv) => { bodies = []; await streamOpenAI(Object.assign({}, c2, { reasoning: lv }), 'S', [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], [], () => {}, {}); return bodies[0]; };
        out.gemLv = [JSON.stringify((await lvBody(gem, 'off')).extra_body), JSON.stringify((await lvBody(gem, 'high')).extra_body), 'extra_body' in (await lvBody(gem, undefined))];
        mode = 'oai'; const orc = { base: 'https://openrouter.ai/api/v1', model: 'x', key: 'k', wire: 'openai', provider: 'openrouter' }, oac = { base: 'https://api.example.com/v1', model: 'x', key: 'k', wire: 'openai', provider: 'custom' };
        out.orLv = [JSON.stringify((await lvBody(orc, 'medium')).reasoning), JSON.stringify((await lvBody(orc, 'off')).reasoning), 'reasoning' in (await lvBody(orc, 'auto'))];
        out.oaLv = [(await lvBody(oac, 'low')).reasoning_effort, 'reasoning_effort' in (await lvBody(oac, 'off'))];
        mode = 'gem';
        out.gemOff = true;
        mode = 'reject'; bodies = []; const gem2 = Object.assign({}, gem, { base: 'https://generativelanguage.googleapis.com/v1beta/openai/' });
        const r3 = await streamOpenAI(gem2, 'S', [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], [], () => {}, {});
        out.reject = [bodies.length, 'extra_body' in bodies[0], 'extra_body' in bodies[1], r3.blocks.map(b => b.text).join('|')];
      } catch (e) { out.err = String(e.message || e); }
      finally { Host.stream = oH; }
      // công tắc trong Cài đặt: tắt thì không hiện dòng suy luận
      openSettings('ui'); await sleep(250);
      out.sw = [!!document.getElementById('s-showrz'), !document.getElementById('s-gemrz')];
      document.getElementById('s-showrz').click(); await sleep(50);
      out.swOff = [settings.showReasoning === false, true];
      closeAll(); chat = c; render(); await sleep(50);
      out.hidden = document.querySelectorAll('#thread .rzs').length;
      settings.showReasoning = keepS.a !== false; saveSettings();
      // nút mức suy luận trong khung nhắn tin: chọn mức, nhớ theo phiên, phiên mới dùng mức gần nhất
      const keepLv = settings.reasoningLevel; settings.reasoningLevel = 'auto';
      chat = c; render(); await sleep(50);
      const btn = document.getElementById('btn-rz'); out.chip0 = btn ? [btn.className, !!btn.querySelector('svg path[d^="M3.5"]'), btn.querySelectorAll('.rzbars i').length] : null;
      c.reasoning = 'off'; rzChipSync(); out.chipOff = [btn.classList.contains('off'), !!btn.querySelector('svg path[d^="M3.5"]'), btn.textContent.trim()];
      c.reasoning = 'medium'; rzChipSync(); out.chipMid = [btn.classList.contains('on'), btn.querySelectorAll('.rzbars i.on').length, btn.querySelector('svg').getAttribute('fill'), getComputedStyle(btn).color !== getComputedStyle(document.getElementById('btn-model')).color];
      c.reasoning = 'auto'; rzChipSync();
      btn.click(); await sleep(250);
      out.menu = [...document.querySelectorAll('#sheet .opt b')].map(x => x.textContent);
      document.querySelector('#sheet [data-s="rz:high"]').click(); await sleep(100);
      out.pick = [c.reasoning, document.querySelectorAll('#btn-rz .rzbars i.on').length, document.getElementById('btn-rz').classList.contains('on')];
      // khung nhắn tin không xuống dòng (tên nhóm dài)
      const crow = document.querySelector('.crow'); out.oneLine = [...crow.children].every(el => !el.offsetParent || Math.abs(el.getBoundingClientRect().top - crow.children[0].getBoundingClientRect().top) < 30) && document.getElementById('model-name').getBoundingClientRect().height < 30;
      const c2 = newChat(); out.inherit = c2.reasoning;
      // lượt agent gửi mức của phiên
      let sent = null; const oS = window.streamOpenAI, oAn = window.streamAnthropic; window.streamOpenAI = window.streamAnthropic = async (cfg) => { sent = cfg.reasoning; return { blocks: [{ type: 'text', text: 'ok' }], stop: 'stop' }; };
      try { const r = new AgentRun(c, chatSettings(c), { onStream() {}, onChange() {}, onToolStart() {}, onToolEnd() {}, onRetry() {}, onPrompt() {}, onDebug() {} }); r._maxSteps = 1; await r.start().catch(() => {}); } finally { window.streamOpenAI = oS; window.streamAnthropic = oAn; }
      out.sent = sent;
      settings.reasoningLevel = keepLv || 'auto'; saveSettings();
      deleteChats([c.id]);
      return out; })()""")
    check(rz["count"] == 1 and rz["closed"] and rz["inAns"] and rz["order"] == "Bằng 4." and rz["oneLine"] and rz["noSecs"], f"suy luận là một dòng nhỏ 💭 gắn ngay trên câu trả lời, gọn một dòng, không có dòng 'N giây': {rz}")
    check(rz["multi"][0] == 3 and rz["multi"][1][0].startswith("💭Cần tìm") and rz["multi"][1][1] == "💭ok" and rz["multi"][1][2] == "" and rz["multi"][2] and rz["multi"][3] == 0 and rz["firstAbove"], f"mỗi đoạn suy luận đi theo đúng bước nó dẫn tới (trên dòng lệnh / câu trả lời), đoạn ngắn vẫn giữ, đoạn rỗng bỏ: {rz['multi']} {rz['firstAbove']}")
    check(rz["inlineOpen"] == [1, "ok"], f"chạm vào dòng suy luận thì mở ngay tại chỗ: {rz['inlineOpen']}")
    check(rz["full"] > 20000 and rz["end"], f"chạm mở ra thấy đủ phần suy luận: {rz['full']}")
    check(rz["notSent"], "phần suy luận không bị gửi lại cho model")
    check(rz["live"] == [True, True, True], f"đang suy luận: chỉ một dòng nhỏ của bước hiện tại cập nhật; nghĩ xong thì gắn vào câu trả lời: {rz['live']}")
    check(rz.get("stream") == ["Nghĩ A. Nghĩ B.", "text", True, True], f"OpenRouter/DeepSeek: gom reasoning_content và reasoning, hiện trực tiếp: {rz.get('stream')} {rz.get('err')}")
    check(rz.get("gem") == ['{"google":{"thinking_config":{"include_thoughts":true}}}', "Gemini nghĩ tiếp.", "Trả lời Gemini"], f"Gemini: mặc định xin gửi suy nghĩ, tách phần <thought> ra khỏi câu trả lời: {rz.get('gem')}")
    check(rz.get("gemLv") == ['{"google":{"thinking_config":{"thinking_budget":0}}}', '{"google":{"thinking_config":{"include_thoughts":true,"thinking_budget":24576}}}', False], f"Gemini: mức Tắt → không suy nghĩ; Cao → ngân sách lớn; lời gọi phụ (không phải lượt agent) không xin: {rz.get('gemLv')}")
    check(rz.get("orLv") == ['{"effort":"medium"}', '{"enabled":false}', False] and rz.get("oaLv") == ["low", False], f"OpenRouter: reasoning.effort / tắt; máy chủ kiểu OpenAI: reasoning_effort; Tự động thì không gửi gì: {rz.get('orLv')} {rz.get('oaLv')}")
    check(rz.get("reject") == [2, True, False, "Trả lời Gemini"], f"máy chủ không nhận yêu cầu gửi suy nghĩ → tự bỏ và gửi lại: {rz.get('reject')}")
    check(rz["sw"] == [True, True] and rz["swOff"] == [True, True] and rz["hidden"] == 0, f"Cài đặt chỉ có công tắc hiện/ẩn suy luận (không còn công tắc riêng cho Gemini); tắt thì không hiện: {rz}")
    check(rz.get("chip0") == ["chip-btn rz-btn auto", False, 0] and rz.get("chipOff") == [True, True, "Tắt"] and rz.get("chipMid") == [True, 2, "currentColor", True] and rz.get("menu") == ["Tự động", "Tắt", "Thấp", "Vừa", "Cao"] and rz.get("pick") == ["high", 3, True] and rz.get("oneLine") and rz.get("inherit") == "high" and rz.get("sent") == "high", f"nút 💭 trong khung nhắn tin: chọn mức suy luận, nhớ theo phiên, phiên mới dùng mức gần nhất, lượt agent gửi đúng mức: {rz}")

    # ảnh minh hoạ: suy luận đi theo từng bước + nút mức suy luận
    pg.evaluate(r"""(() => { closeAll(); const c = newChat(); c.title = 'Suy luận'; c.reasoning = 'high';
      c.messages.push({ role: 'user', content: [{ type: 'text', text: 'Tìm 5 tin công nghệ nổi bật hôm nay' }] });
      c.messages.push({ role: 'assistant', reasoning: 'Người dùng muốn 5 tin công nghệ của hôm nay. Mình sẽ tìm bằng tiếng Việt trước.', reasoningMs: 6000, content: [{ type: 'tool_use', id: 'rzs1', name: 'web_search', input: { query: 'tin công nghệ nổi bật hôm nay' } }] });
      c.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rzs1', content: 'ok' }] });
      c.messages.push({ role: 'assistant', reasoning: 'Kết quả tiếng Việt còn ít, tìm thêm bằng tiếng Anh để đủ nguồn.', reasoningMs: 3000, content: [{ type: 'tool_use', id: 'rzs2', name: 'web_search', input: { query: 'top tech news today' } }] });
      c.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rzs2', content: 'ok' }] });
      c.messages.push({ role: 'assistant', reasoning: 'Mở bài đầu tiên để đọc chi tiết.', reasoningMs: 1000, content: [{ type: 'tool_use', id: 'rzs3', name: 'web_fetch', input: { url: 'https://example.com/tin-1' } }] });
      c.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rzs3', content: 'ok' }] });
      c.views = { rzs1: { isError: false, text: 'ok' }, rzs2: { isError: false, text: 'ok' }, rzs3: { isError: false, text: 'ok' } };
      c.messages.push({ role: 'assistant', reasoning: 'Đã có đủ kết quả. Giờ sắp xếp theo mức độ quan trọng và ghi nguồn cho từng tin.', reasoningMs: 3000, content: [{ type: 'text', text: 'Đây là 5 tin công nghệ nổi bật hôm nay, kèm nguồn.' }] });
      saveChat(c); chat = c; settings.reasoningLevel = 'high'; render(); return true; })()""")
    pg.wait_for_timeout(300)
    pg.screenshot(path=f"{SHOTS}/set_rz_1_chat.png")
    pg.evaluate("document.getElementById('btn-rz').click()"); pg.wait_for_timeout(400)
    pg.screenshot(path=f"{SHOTS}/set_rz_2_menu.png")
    pg.evaluate("(() => { closeSheet(); const c = chat; settings.reasoningLevel = 'auto'; deleteChats([c.id]); chat = null; render(); })()")

    print("== Tạo phiên mới từ đây (fork) trên đoạn chat dài")
    r = pg.evaluate("""() => { const c = newChat(); c.title = 'Dài để fork'; const M = c.messages; let k = 0;
      const tu = (name, input, err) => { const id = 'fk' + (k++); M.push({role:'assistant', content:[{type:'text', text:'bước ' + k}, {type:'tool_use', id, name, input}]});
        M.push({role:'user', content:[{type:'tool_result', tool_use_id:id, content: err ? 'Lỗi' : 'ok', is_error: !!err}]}); };
      M.push({role:'user', content:[{type:'text', text:'YEU-CAU-GOC làm việc dài'}]});
      tu('plan_write', {title:'Kế hoạch sớm', steps:['một','hai','ba']});
      tu('notes', {action:'append', text:'GHI-A đường dẫn /root/work/a'});
      tu('notes', {action:'append', text:'GHI-LOI không được lưu'}, true);
      tu('plan_step', {index:1, done:true});
      for (let i = 0; i < 1200; i++) { if (i % 2) M.push({role:'user', content:[{type:'text', text:'tin người dùng ' + i}]}); else M.push({role:'assistant', content:[{type:'text', text:'trả lời ' + i}]}); }
      M.push({role:'user', content:[{type:'text', text:'TIN-CAT tới đây'}]});
      tu('bash', {command:'echo diem-cat'});
      const cutAt = M.length - 2;   // tin assistant gọi bash → fork phải kéo theo kết quả của nó
      tu('notes', {action:'write', text:'GHI-B TUONG-LAI'});
      tu('plan_write', {title:'KE-HOACH-TUONG-LAI', steps:['x']});
      for (let i = 0; i < 800; i++) M.push({role: i % 2 ? 'user' : 'assistant', content:[{type:'text', text:'sau điểm cắt ' + i}]});
      M.slice(0, 400).forEach(m => { m.folded = true; });
      M.push({role:'user', summary:true, content:[{type:'text', text:'[TÓM TẮT HỘI THOẠI] bản tóm tắt cũ'}]});
      c.notes = 'GHI-B TUONG-LAI'; c.plan = {title:'KE-HOACH-TUONG-LAI', steps:[{text:'x', done:false}]}; c.stuckProfile = 'p-test'; c.asOff = true;
      saveChat(c); chat = c; render();
      const srcLen = M.length, srcId = c.id, t0 = performance.now();
      openMsgMenu(cutAt, false);
      const b = document.querySelector('.sheet [data-s="fork"], [data-s="fork"]'); b.click();
      const ms = Math.round(performance.now() - t0), n = chat;
      const tail = n.messages[n.messages.length - 1], prev = n.messages[n.messages.length - 2];
      const txt = JSON.stringify(n.messages);
      return { ms, newId: n.id !== srcId, len: n.messages.length, want: cutAt + 2, srcLen, srcNow: c.messages.length,
        tailOk: tail.role === 'user' && tail.content[0].type === 'tool_result' && tail.content[0].tool_use_id === prev.content[1].id,
        future: /sau điểm cắt|TUONG-LAI|bản tóm tắt cũ/.test(txt), summ: n.messages.filter(m => m.summary).length, folded: n.messages.filter(m => m.folded).length,
        first: (n.messages[0].content[0] || {}).text, plan: n.plan ? n.plan.title + '|' + n.plan.steps.map(s => s.done ? 1 : 0).join('') : null,
        notes: n.notes || '', sp: n.stuckProfile, asOff: n.asOff, title: n.title, cOld: c.notes, cPlan: c.plan && c.plan.title }; }""")
    print("   fork:", r, flush=True)
    check(r["newId"] and r["len"] == r["want"] and r["tailOk"], f"fork: phiên mới có đúng {r['want']} tin tới điểm cắt, kèm kết quả công cụ của tin đó ({r['len']} tin, {r['ms']} ms)")
    check(r["srcNow"] == r["srcLen"] and r["cOld"] == "GHI-B TUONG-LAI" and r["cPlan"] == "KE-HOACH-TUONG-LAI", "fork: đoạn chat gốc giữ nguyên, không bị cắt hay đổi ghi chú/kế hoạch")
    check(not r["future"] and r["summ"] == 0 and r["folded"] == 0, "fork: không mang tin sau điểm cắt, không mang bản tóm tắt cũ, mọi tin được mở nén")
    check("YEU-CAU-GOC" in (r["first"] or ""), "fork: giữ nguyên yêu cầu gốc ở đầu")
    check(r["plan"] == "Kế hoạch sớm|100", f"fork: kế hoạch dựng lại đúng tại điểm cắt ({r['plan']})")
    check(r["notes"] == "- GHI-A đường dẫn /root/work/a", f"fork: ghi chú công việc dựng lại đúng tại điểm cắt, bỏ ghi chú lỗi và ghi chú tương lai ({r['notes']!r})")
    check(r["sp"] == "p-test" and r["asOff"] is True, "fork: giữ lựa chọn model chống kẹt và công tắc chống kẹt của đoạn chat")
    nreq = len(REQS)
    pg.fill("#input", "TIEP-TUC trong phiên mới"); pg.click("#btn-send")
    try:
        wait_idle(pg, 60000)
    except Exception as e:
        print("   chờ lượt fork quá lâu:", e)
    sent = [json.dumps(b, ensure_ascii=False) for (path, b, h) in REQS[nreq:] if "bộ nén ngữ cảnh" not in json.dumps(b, ensure_ascii=False)]
    last = sent[-1] if sent else ""
    check(bool(last) and "GHI-A" in last and "Kế hoạch sớm" in last and "TIEP-TUC" in last, "fork: lượt đầu của phiên mới gửi cho model đúng ghi chú, kế hoạch và tin mới")
    check(bool(last) and "TUONG-LAI" not in last and "sau điểm cắt" not in last, "fork: model không thấy gì từ sau điểm cắt")


    print("\n[i18n] Ngôn ngữ giao diện: theo hệ thống, chọn trong Cài đặt, đổi là áp dụng ngay", flush=True)
    r = pg.evaluate("({ lang: I18N.lang, pref: I18N.pref, sys: I18N.sysLang(), auto: I18N.resolve('auto'), fr: (I18N.LANGS.map(x => x[0]).join(',')) })")
    check(r["sys"] == "vi" and r["auto"] == "vi" and r["lang"] == "vi", f"i18n: máy tiếng Việt → giao diện tiếng Việt ({r})")
    pg.evaluate("closeAll(); openSettings()"); pg.wait_for_timeout(300)
    opts = pg.evaluate("[...document.querySelectorAll('#s-lang option')].map(o => o.value + '=' + o.textContent)")
    print("   tuỳ chọn:", opts)
    check(len(opts) == 7 and opts[0].startswith("auto=Theo hệ thống (Tiếng Việt)") and "ja=日本語" in opts and "es=Español" in opts, "i18n: mục chọn ngôn ngữ ở Cài đặt, mỗi tiếng ghi bằng chính tiếng đó")
    check(pg.evaluate("document.querySelector('#set-body .sec').id") == "sec-lang" and pg.is_visible("#s-lang"), "i18n: mục Ngôn ngữ nằm đầu trang Cài đặt, mở sẵn")
    pg.select_option("#s-lang", "en"); pg.wait_for_timeout(400)
    r = pg.evaluate("""() => ({ lang: I18N.lang, saved: settings.uiLang, html: document.documentElement.lang,
        models: $('#sec-models').textContent.trim(), ph: $('#input').placeholder, toast: $('#toast').textContent,
        sel: $('#s-lang').value, head: $('#sec-lang').textContent.trim() })""")
    print("   en:", r)
    check(r["lang"] == "en" and r["saved"] == "en" and r["html"] == "en", "i18n: chọn English → áp dụng ngay, lưu vào cài đặt")
    check(r["models"] == "Saved AI models" and r["ph"] == "Message Octopus", f"i18n: chữ Cài đặt và ô nhập đã sang tiếng Anh ({r['models']} | {r['ph']})")
    check(r["toast"] == "Interface language changed", f"i18n: thông báo nhỏ cũng được dịch ({r['toast']})")
    check(r["head"] == "🌐 Ngôn ngữ · Language" and r["sel"] == "en", "i18n: tiêu đề mục ngôn ngữ giữ song ngữ để luôn tìm được")
    pg.click("#set-back"); pg.wait_for_timeout(300)
    r = pg.evaluate("""() => ({ user: [...document.querySelectorAll('.u .b')].map(e => e.textContent).join(' | ').slice(-200),
        asst: [...document.querySelectorAll('.a')].map(e => e.textContent).join(' | ').slice(-200) })""")
    check("TIEP-TUC trong phiên mới" in r["user"], f"i18n: tin của người dùng KHÔNG bị dịch ({r['user'][-80:]})")
    pg.screenshot(path=f"{SHOTS}/i18n_en_chat.png")
    pg.evaluate("openSettings()"); pg.wait_for_timeout(300)
    pg.screenshot(path=f"{SHOTS}/i18n_en_settings.png")
    pg.select_option("#s-lang", "ja"); pg.wait_for_timeout(400)
    r = pg.evaluate("({ models: $('#sec-models').textContent.trim(), ph: $('#input').placeholder })")
    check(r["models"] == "保存された AI モデル" and r["ph"] == "Octopus にメッセージ", f"i18n: đổi sang 日本語 áp dụng ngay ({r})")
    pg.screenshot(path=f"{SHOTS}/i18n_ja_settings.png")
    pg.select_option("#s-lang", "vi"); pg.wait_for_timeout(400)
    r = pg.evaluate("({ models: $('#sec-models').textContent.trim(), ph: $('#input').placeholder, lang: I18N.lang })")
    check(r["models"] == "Mô hình AI đã lưu" and r["ph"] == "Nhắn cho Octopus" and r["lang"] == "vi", f"i18n: chọn lại Tiếng Việt → chữ gốc trở lại ({r})")
    pg.select_option("#s-lang", "auto"); pg.wait_for_timeout(300)
    check(pg.evaluate("I18N.lang + '|' + settings.uiLang") == "vi|auto", "i18n: Theo hệ thống → theo ngôn ngữ Android")
    pg.evaluate("$('#set-back').click()")

    print("== Ảnh minh hoạ cho README (giao diện tiếng Anh)")
    pg.evaluate(r"""(() => { closeAll(); settings.uiLang = 'en'; settings.theme = 'light'; saveSettings(); I18N.apply('en'); applyTheme();
      const st = document.createElement('style'); st.id = 'readme-css'; st.textContent = '#toast{display:none!important}'; document.head.appendChild(st);
      const T = n => TOOLS.find(t => t.name === n);
      const P = (name, extra) => { const p = Object.assign({ id: newProjId(), name, created: Date.now(), used: Date.now() }, extra || {}); projects.push(p); return p; };
      const gW = P('Weather'), gC = P('Coding', { instructions: 'Answer with short, tested code.' }), gR = P('Research'); saveProjects();
      const mk = (title, proj, msgs, views) => { const c = newChat(); c.title = title; c.proj = proj; c.messages = msgs; c.views = views || {}; saveChat(c); return c; };
      const txt = t => ({ type: 'text', text: t });
      // 1) thời tiết: tìm kiếm + biểu đồ
      const chIn = { type: 'bar', title: 'Hanoi this week (°C)', unit: '°C', labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], series: [{ name: 'High', data: [24, 26, 25, 22, 21, 23, 25] }, { name: 'Low', data: [17, 18, 18, 16, 15, 16, 17] }] };
      const chRes = T('chart').run(null, chIn);
      const w = mk('Hanoi weather this week', gW.id, [
        { role: 'user', content: [txt('What is the weather in Hanoi this week? Show me a chart.')] },
        { role: 'assistant', content: [txt('I will look up the forecast first.'), { type: 'tool_use', id: 'r1', name: 'web_search', input: { query: 'Hanoi weather forecast this week' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r1', content: '7-day forecast: highs 21–26 °C, lows 15–18 °C, light rain on Thursday.' }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'r2', name: 'chart', input: chIn }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r2', content: chRes.text }] },
        { role: 'assistant', content: [txt('Mild all week, **21–26 °C** in the day. Thursday is the coolest day with light rain, so take an umbrella.')] },
      ], { r1: { text: '7-day forecast', view: null }, r2: { isError: false, text: chRes.text, view: chRes.view } });
      // 2) lập trình: lệnh Linux + công thức + code
      const k = mk('Batch-resize photos', gC.id, [
        { role: 'user', content: [txt('Resize every photo in /sdcard/DCIM/Trip to 1600 px wide.')] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'k1', name: 'bash', input: { command: 'apk add imagemagick && mkdir -p out && for f in /sdcard/DCIM/Trip/*.jpg; do magick "$f" -resize 1600x "out/$(basename "$f")"; done; ls out | wc -l' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'k1', content: '42' }] },
        { role: 'assistant', content: [txt('Done: **42 photos** resized into `out/`. Each keeps its aspect ratio, so the new height is $h = \\frac{1600}{w}\\,h_0$.\n\n```bash\nmagick in.jpg -resize 1600x out.jpg\n```')] },
      ], { k1: { text: '42', view: null } });
      mk('Fix the Python CSV script', gC.id, [{ role: 'user', content: [txt('Why does my CSV script crash?')] }, { role: 'assistant', content: [txt('The file has a header row.')] }]);
      mk('Daily backup of Notes', gC.id, [{ role: 'user', content: [txt('Back up my notes every night.')] }, { role: 'assistant', content: [txt('Scheduled for 23:00 every day.')] }]);
      mk('Compare three phone plans', gR.id, [{ role: 'user', content: [txt('Compare these plans.')] }, { role: 'assistant', content: [txt('Plan B is the cheapest.')] }]);
      mk('Weekend rain in Da Nang', gW.id, [{ role: 'user', content: [txt('Will it rain in Da Nang this weekend?')] }, { role: 'assistant', content: [txt('Light rain on Saturday morning.')] }]);
      window.__rd = { w: w.id, k: k.id, gW: gW.id, gC: gC.id };
      switchProject(gW.id); chat = loadChat(w.id); render(); })()""")
    pg.wait_for_timeout(600)
    pg.evaluate("document.querySelector('#scroll').scrollTop = 0")
    pg.wait_for_timeout(200)
    pg.screenshot(path=f"{SHOTS}/set_readme_1_chat.png")
    pg.evaluate("(() => { switchProject(window.__rd.gC); chat = loadChat(window.__rd.k); render(); })()")
    pg.wait_for_timeout(600)
    pg.screenshot(path=f"{SHOTS}/set_readme_2_linux.png")
    pg.evaluate("openDrawer()")
    pg.wait_for_timeout(400)
    pg.screenshot(path=f"{SHOTS}/set_readme_3_groups.png")
    pg.click("#dr-proj")
    pg.wait_for_timeout(400)
    pg.screenshot(path=f"{SHOTS}/set_readme_4_groups_sheet.png")
    pg.evaluate("closeAll(); openSettings()")
    pg.wait_for_timeout(400)
    pg.screenshot(path=f"{SHOTS}/set_readme_5_settings.png")
    pg.evaluate("(() => { closeAll(); settings.theme = 'dark'; saveSettings(); applyTheme(); switchProject(window.__rd.gW); chat = loadChat(window.__rd.w); render(); })()")
    pg.wait_for_timeout(600)
    pg.evaluate("document.querySelector('#scroll').scrollTop = 1e6")
    pg.wait_for_timeout(200)
    pg.screenshot(path=f"{SHOTS}/set_readme_6_dark.png")
    rd = pg.evaluate("(() => ({ charts: document.querySelectorAll('#scroll .chartbox .ch-bar').length, lang: I18N.lang }))()")
    check(rd["charts"] == 14 and rd["lang"] == "en", f"ảnh README: cuộc trò chuyện mẫu hiện đủ biểu đồ, giao diện tiếng Anh ({rd})")
    pg.evaluate("(() => { const s = document.getElementById('readme-css'); if (s) s.remove(); settings.uiLang = 'auto'; settings.theme = 'auto'; saveSettings(); I18N.apply('auto'); applyTheme(); })()")

    browser.close()

# trang thử chạy qua http nên trình duyệt chặn file:// của ảnh/video thử (trong app trang chạy từ file:// nên tải được)
real = [e for e in errors if "Failed to load resource" not in e and "Not allowed to load local resource: file:///tmp/octo-media/" not in e and "Not allowed to load local resource: file:///storage/emulated/0/Movies/clip.mp4" not in e]
check(not real, f"không có lỗi JS ({real[:3]})")
print(f"\n{'TẤT CẢ ĐẠT' if not fails else f'{fails} LỖI'}  — ảnh: {SHOTS}")
sys.exit(1 if fails else 0)
