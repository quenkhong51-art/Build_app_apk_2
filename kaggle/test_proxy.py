"""Kiểm thử keepalive_proxy.py với một llama-server giả mô phỏng đúng lỗi exceed_context_size_error."""
import json, os, subprocess, sys, threading, time
import urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

N_CTX = 3000          # "token" = ký tự / 4
UP_PORT, PX_PORT, KEY = 18081, 18080, "k3y"
SEEN = []
MODE = {"stream_err": "error_line", "delay": 0.0}
fails = 0


def check(c, m):
    global fails
    print(("  ✓ " if c else "  ✗ FAIL: ") + m, flush=True)
    fails += 0 if c else 1


class Fake(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        if self.path == "/props":
            return self.send(200, {"default_generation_settings": {"n_ctx": N_CTX}})
        self.send(200, {"data": [{"id": "m"}]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        SEEN.append(body)
        items = body.get("messages") or body.get("input")
        toks = len(json.dumps(items, ensure_ascii=False)) // 4
        err = {"code": 400, "message": f"request ({toks} tokens) exceeds the available context size ({N_CTX} tokens), try increasing it",
               "type": "exceed_context_size_error", "n_prompt_tokens": toks, "n_ctx": N_CTX}
        if not body.get("stream"):
            if toks > N_CTX:
                return self.send(400, {"error": err})
            return self.send(200, {"choices": [{"message": {"role": "assistant", "content": f"ok {toks}"}}]})
        self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.send_header("Connection", "close"); self.end_headers()
        time.sleep(MODE["delay"])
        if toks > N_CTX:
            line = ("error: " + json.dumps(err)) if MODE["stream_err"] == "error_line" else ("data: " + json.dumps({"error": err}))
            self.wfile.write((line + "\n\n").encode()); self.wfile.flush()
            return
        for w in ["xin ", "chào ", f"({toks})"]:
            self.wfile.write(("data: " + json.dumps({"choices": [{"delta": {"content": w}}]}) + "\n\n").encode()); self.wfile.flush(); time.sleep(0.05)
        self.wfile.write(b"data: [DONE]\n\n"); self.wfile.flush()
        self.close_connection = True


ThreadingHTTPServer.daemon_threads = True
threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", UP_PORT), Fake).serve_forever, daemon=True).start()
px = subprocess.Popen([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "keepalive_proxy.py")],
                      env={**os.environ, "UPSTREAM": f"http://127.0.0.1:{UP_PORT}", "PROXY_PORT": str(PX_PORT), "PING_SECONDS": "1", "LLM_API_KEY": KEY},
                      stdout=open("/tmp/proxy_test.log", "w"), stderr=subprocess.STDOUT)
for _ in range(50):
    try:
        urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{PX_PORT}/health", headers={"Authorization": f"Bearer {KEY}"}), timeout=1); break
    except Exception:
        time.sleep(0.2)


def call(path, body, key=KEY):
    req = urllib.request.Request(f"http://127.0.0.1:{PX_PORT}{path}", data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read().decode(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(), dict(e.headers)


def convo(turns, big=300):
    """Lịch sử Octopus kiểu chat: mỗi lượt = user, assistant gọi tool, kết quả tool, assistant trả lời."""
    m = [{"role": "system", "content": "Bạn là Octopus." * 10}]
    for t in range(turns):
        m += [{"role": "user", "content": f"yêu cầu {t} " + "x" * 50},
              {"role": "assistant", "content": None, "tool_calls": [{"id": f"c{t}", "type": "function", "function": {"name": "sh", "arguments": "{}"}}]},
              {"role": "tool", "tool_call_id": f"c{t}", "content": f"kết quả {t} " + "y" * big},
              {"role": "assistant", "content": f"xong {t}"}]
    return m


def valid_pairs(msgs):
    """Mỗi tool message phải đi sau assistant có tool_call tương ứng; không mở đầu bằng tool."""
    pending = set()
    for m in msgs:
        if m.get("role") == "assistant":
            pending = {c["id"] for c in (m.get("tool_calls") or [])}
        elif m.get("role") == "tool":
            if m["tool_call_id"] not in pending:
                return False
    return True


print("== xác thực")
check(call("/v1/chat/completions", {"messages": []}, key="sai")[0] == 401, "sai key → 401")

print("== stream nhỏ + giữ nhịp")
MODE["delay"] = 2.5
st, txt, h = call("/v1/chat/completions", {"stream": True, "messages": convo(2)})
check(st == 200 and ": ping" in txt and "xin " in txt and "[DONE]" in txt, "prompt xử lý lâu → có ': ping' trước dữ liệu, nội dung đầy đủ")
MODE["delay"] = 0

print("== tràn ngữ cảnh, không stream (HTTP 400 từ llama-server)")
SEEN.clear()
st, txt, h = call("/v1/chat/completions", {"messages": convo(20), "max_tokens": 200})
check(st == 200 and txt.startswith('{"choices"'), f"proxy lược + gửi lại → 200 ({st})")
check(len(SEEN) == 2 and len(json.dumps(SEEN[1]["messages"])) < len(json.dumps(SEEN[0]["messages"])), "lần gửi lại nhỏ hơn")
last = SEEN[-1]["messages"]
check(last[0]["role"] == "system" and "Ghi chú của máy chủ" in last[1]["content"], "giữ system + chèn ghi chú lược bớt")
check(valid_pairs(last) and last[-4]["content"].startswith("yêu cầu 19"), "giữ nguyên cặp tool_call ↔ kết quả và lượt mới nhất")
check(h.get("X-Octopus-Trimmed") is not None, "header X-Octopus-Trimmed")

print("== lượt 'dính': yêu cầu sau dùng lại tiền tố đã lược (cache)")
SEEN.clear()
st, txt, h = call("/v1/chat/completions", {"messages": convo(21), "max_tokens": 200})
check(st == 200 and len(SEEN) == 1, "không còn lỗi 400 nào (lược trước khi gửi)")
prev = last
cur = SEEN[0]["messages"]
check(cur[:len(prev)] == prev, "tiền tố giống hệt lần trước → llama-server dùng lại prompt cache")

print("== tràn ngữ cảnh khi stream (lỗi giữa luồng dạng 'error:' và 'data: {error}')")
for k, mode in enumerate(("error_line", "data_error")):
    MODE["stream_err"] = mode
    SEEN.clear()
    st, txt, h = call("/v1/chat/completions", {"stream": True, "messages": convo(40, big=500 + k)})
    check(st == 200 and "xin " in txt and "error" not in txt and len(SEEN) >= 2, f"[{mode}] lược + gửi lại, client không thấy lỗi")

print("== không thể vừa (một lượt quá lớn) → trả đúng mã 400, không phải 200")
MODE["stream_err"] = "error_line"
huge = [{"role": "system", "content": "s"}, {"role": "user", "content": "z" * 40000}]
st, txt, h = call("/v1/chat/completions", {"stream": True, "messages": huge})
check(st == 400 and "exceed" in txt, f"stream: HTTP {st} + thông báo rõ ràng (client không 'Reconnecting')")
st, txt, h = call("/v1/chat/completions", {"messages": huge})
check(st == 400, "không stream: HTTP 400")

print("== Responses API (/v1/responses)")
SEEN.clear()
inp = [{"type": "message", "role": "developer", "content": [{"type": "input_text", "text": "dev"}]}]
for t in range(30):
    inp += [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": f"u{t} " + "x" * 60}]},
            {"type": "function_call", "call_id": f"f{t}", "name": "sh", "arguments": "{}"},
            {"type": "function_call_output", "call_id": f"f{t}", "output": "o" * 400}]
st, txt, h = call("/v1/responses", {"stream": True, "input": inp, "instructions": "be nice"})
got = SEEN[-1]["input"]
calls = {i["call_id"] for i in got if i.get("type") == "function_call"}
outs = {i["call_id"] for i in got if i.get("type") == "function_call_output"}
check(st == 200 and len(SEEN) >= 2 and calls == outs and got[0]["role"] == "developer", "lược input của Responses, giữ cặp function_call ↔ output")

print("== cắt output công cụ khổng lồ trong lượt hiện tại")
SEEN.clear()
m = convo(1) + [{"role": "user", "content": "đọc file"},
                {"role": "assistant", "content": None, "tool_calls": [{"id": "b1", "type": "function", "function": {"name": "cat", "arguments": "{}"}}]},
                {"role": "tool", "tool_call_id": "b1", "content": "Q" * 30000},
                {"role": "assistant", "content": None, "tool_calls": [{"id": "b2", "type": "function", "function": {"name": "cat", "arguments": "{}"}}]},
                {"role": "tool", "tool_call_id": "b2", "content": "W" * 200}]
st, txt, h = call("/v1/chat/completions", {"messages": m})
check(st == 200 and "máy chủ đã cắt" in json.dumps(SEEN[-1], ensure_ascii=False), "output dài trong lượt hiện tại được cắt ngắn để vừa")

px.terminate()
print(open("/tmp/proxy_test.log").read()[-1500:])
print("\n" + ("TẤT CẢ ĐẠT" if not fails else f"{fails} LỖI"))
sys.exit(1 if fails else 0)
