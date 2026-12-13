"""Proxy trước llama-server cho Octopus (OpenAI chat/completions và /v1/responses).

1. Giữ nhịp: với yêu cầu stream, nếu sau PING giây llama-server chưa trả byte nào (đang xử lý prompt dài) thì
   gửi trước tiêu đề 200 + dòng chú thích `: ping` định kỳ → Cloudflare (cắt sau ~100 giây) không ngắt kết nối.
2. Trả đúng mã lỗi: lỗi đến sớm (sai key, prompt quá dài…) được trả nguyên mã HTTP (400/401…) thay vì 200 rồi lỗi
   giữa luồng → client (Codex/Octopus) không "Reconnecting… 1/5…5/5" vô ích.
3. Chống tràn ngữ cảnh: khi llama-server báo `exceed_context_size_error`, tự lược các lượt hội thoại CŨ NHẤT
   (giữ system/developer, giữ nguyên cặp tool call ↔ kết quả, giữ lượt hiện tại) rồi gửi lại. Các lượt đã lược được
   nhớ ("dính"), nên các yêu cầu sau có cùng tiền tố → prompt cache của llama-server vẫn dùng lại được.
4. Ghi log mỗi yêu cầu (đường dẫn, kích thước, mã trả về, thời gian, số lượt đã lược) ra stdout.
"""
import asyncio
import hashlib
import json
import os
import re
import time

from aiohttp import ClientSession, ClientTimeout, web

UP = os.environ.get("UPSTREAM", "http://127.0.0.1:8081")
PORT = int(os.environ.get("PROXY_PORT", "8080"))
PING = float(os.environ.get("PING_SECONDS", "15"))
KEY = os.environ.get("LLM_API_KEY", "")
TARGET = float(os.environ.get("TRIM_TARGET", "0.6"))     # sau khi lược, prompt còn ~60% ngữ cảnh → còn chỗ để lớn dần
MAX_RETRY = int(os.environ.get("TRIM_RETRIES", "4"))
HOP = {"connection", "keep-alive", "transfer-encoding", "content-length", "host", "accept-encoding",
       "upgrade", "te", "trailer", "proxy-authorization", "proxy-authenticate"}
NOTE = ("[Ghi chú của máy chủ: phần đầu cuộc hội thoại đã được lược bớt để vừa cửa sổ ngữ cảnh của mô hình. "
        "Nếu cần thông tin cũ, hãy đọc lại file hoặc hỏi lại người dùng.]")
CTX_KEYS = ("exceed_context_size_error", "exceeds the available context size", "context_length_exceeded",
            "maximum context length", "context window", "prompt is too long")
DROPPED = {}           # dấu vân tay của các lượt đã lược → thời điểm (dùng lại cho các yêu cầu sau)
STATE = {"n_ctx": None}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def clean(h):
    return {k: v for k, v in h.items() if k.lower() not in HOP}


def sse(obj):
    return b"data: " + json.dumps(obj, ensure_ascii=False).encode() + b"\n\n"


def ctx_error(text):
    """(n_prompt_tokens, n_ctx) nếu là lỗi tràn ngữ cảnh, ngược lại None."""
    if not text or not any(k in text for k in CTX_KEYS):
        return None
    n_prompt = n_ctx = None
    for m in re.finditer(r"\{.*\}", text, re.S):
        try:
            j = json.loads(m.group(0))
            e = j.get("error", j) if isinstance(j, dict) else {}
            if isinstance(e, dict):
                n_prompt, n_ctx = e.get("n_prompt_tokens"), e.get("n_ctx")
            break
        except Exception:
            continue
    if not (n_prompt and n_ctx):
        m = re.search(r"\((\d+) tokens\) exceeds the available context size \((\d+) tokens\)", text)
        if m:
            n_prompt, n_ctx = int(m.group(1)), int(m.group(2))
    return (int(n_prompt or 0), int(n_ctx or STATE["n_ctx"] or 0))


# ── lược hội thoại ───────────────────────────────────────────────────────
def _size(x):
    return len(json.dumps(x, ensure_ascii=False))


def _fp(group):
    return hashlib.sha1(json.dumps(group, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _items(body):
    """Trả (danh sách mục, kiểu) cho chat.completions ('messages') hoặc responses ('input')."""
    if isinstance(body.get("messages"), list):
        return body["messages"], "chat"
    if isinstance(body.get("input"), list):
        return body["input"], "responses"
    return None, None


def _role(it):
    return it.get("role") if isinstance(it, dict) and (it.get("type") in (None, "message")) else None


def _is_head(it):
    return _role(it) in ("system", "developer")


def _is_user(it):
    return _role(it) == "user" and not (isinstance(it.get("content"), str) and it["content"] == NOTE)


def _is_note(it):
    c = it.get("content") if isinstance(it, dict) else None
    if isinstance(c, list) and c and isinstance(c[0], dict):
        c = c[0].get("text")
    return c == NOTE


def _shorten_outputs(groups, limit, keep_last):
    """Cắt ngắn kết quả công cụ dài (chừa keep_last mục cuối)."""
    flat = [it for g in groups for it in g]
    for it in flat[:max(0, len(flat) - keep_last)]:
        if not isinstance(it, dict):
            continue
        key = "content" if it.get("role") == "tool" else "output" if it.get("type", "").endswith("_call_output") else None
        if key and isinstance(it.get(key), str) and len(it[key]) > limit:
            v = it[key]
            it[key] = v[: int(limit * 0.7)] + f"\n…[máy chủ đã cắt {len(v) - limit} ký tự]…\n" + v[-int(limit * 0.3):]


def trim(body, target_chars=None):
    """Lược body tại chỗ. Luôn bỏ các lượt đã từng bị lược (giữ tiền tố ổn định cho cache); nếu có target_chars thì
    lược thêm lượt cũ nhất cho tới khi vừa. Trả về số lượt đã bỏ ở lần này (kể cả lượt 'dính')."""
    items, kind = _items(body)
    if not items:
        return 0
    head = []
    i = 0
    while i < len(items) and _is_head(items[i]):
        head.append(items[i])
        i += 1
    rest = [it for it in items[i:] if not _is_note(it)]
    groups, cur = [], []
    for it in rest:
        if _is_user(it) and cur:
            groups.append(cur)
            cur = []
        cur.append(it)
    if cur:
        groups.append(cur)
    dropped = 0
    while len(groups) > 1 and _fp(groups[0]) in DROPPED:          # lượt đã lược trước đó → bỏ luôn
        groups.pop(0)
        dropped += 1
    if target_chars:
        total = _size(head) + sum(_size(g) for g in groups) + _size(body.get("tools", [])) + len(body.get("instructions") or "")
        while total > target_chars and len(groups) > 1:
            g = groups.pop(0)
            DROPPED[_fp(g)] = time.time()
            total -= _size(g)
            dropped += 1
        if total > target_chars:   # một lượt quá lớn (vd. nhiều output công cụ dài): cắt bớt output
            _shorten_outputs(groups, 4000, keep_last=2)
            total = _size(head) + sum(_size(g) for g in groups)
            if total > target_chars:
                _shorten_outputs(groups, 1200, keep_last=1)
    if len(DROPPED) > 20000:
        for k in sorted(DROPPED, key=DROPPED.get)[:10000]:
            DROPPED.pop(k, None)
    note = []
    if dropped:
        note = [{"role": "user", "content": NOTE}] if kind == "chat" else [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": NOTE}]}]
    new = head + note + [it for g in groups for it in g]
    if kind == "chat":
        body["messages"] = new
    else:
        body["input"] = new
    return dropped


def target_for(body, n_prompt, n_ctx):
    chars = _size(body)
    reserve = int(body.get("max_tokens") or body.get("max_completion_tokens") or body.get("max_output_tokens") or 4096)
    tokens = min(n_ctx * TARGET, n_ctx - min(reserve, n_ctx // 4) - 1024)
    per_tok = chars / max(1, n_prompt)
    return max(2000, int(tokens * per_tok))


def first_event(text):
    """Sự kiện SSE đầu tiên (bỏ qua dòng chú thích): (tên sự kiện, dữ liệu)."""
    for block in text.replace("\r", "").split("\n\n"):
        ev, data = None, []
        for line in block.split("\n"):
            if not line or line.startswith(":"):
                continue
            if line.startswith("event:"):
                ev = line[6:].strip()
            elif line.startswith("data:"):
                data.append(line[5:].lstrip())
            elif line.startswith("error:"):          # llama-server có bản gửi lỗi dạng "error: {...}"
                ev = "error"
                data.append(line[6:].lstrip())
        if ev or data:
            return ev, "\n".join(data)
    return None, None


def is_error_event(ev, data):
    if ev in ("error", "response.failed"):
        return True
    try:
        j = json.loads(data)
        return isinstance(j, dict) and "error" in j and not j.get("choices")
    except Exception:
        return False


# ── xử lý yêu cầu ────────────────────────────────────────────────────────
async def handle(req):
    t0 = time.time()
    raw = await req.read()
    headers = clean(req.headers)
    if KEY and req.headers.get("Authorization", "") != f"Bearer {KEY}":
        return web.json_response({"error": {"message": "Invalid API Key", "type": "authentication_error", "code": 401}}, status=401)
    body = None
    if req.method == "POST" and raw[:1] == b"{":
        try:
            body = json.loads(raw)
        except Exception:
            body = None
    stream = bool(body and body.get("stream"))
    s = req.app["session"]
    url = UP + req.rel_url.path_qs
    trimmed = 0
    if body and _items(body)[0] is not None and DROPPED:
        trimmed = trim(body)          # áp dụng các lần lược trước (tiền tố ổn định)
    resp = None                       # StreamResponse khi đã cam kết 200 với client
    tag = f"{req.method} {req.rel_url.path} {'stream' if stream else ''}".strip()

    async def commit():
        nonlocal resp
        if resp is None:
            resp = web.StreamResponse(status=200, headers={"Content-Type": "text/event-stream", "Cache-Control": "no-cache",
                                                           "X-Accel-Buffering": "no"})
            await resp.prepare(req)
            await resp.write(b": connected\n\n")
        return resp

    for attempt in range(MAX_RETRY + 1):
        data = json.dumps(body, ensure_ascii=False).encode() if body is not None else raw
        q = asyncio.Queue()

        async def pump(q=q, data=data):      # gắn q/data của lần thử này (tránh closure muộn)
            try:
                async with s.request(req.method, url, data=data, headers=headers) as r:
                    await q.put(("status", r.status, clean(r.headers)))
                    async for chunk in r.content.iter_any():
                        await q.put(("data", chunk))
            except Exception as e:
                await q.put(("exc", str(e)))
            finally:
                await q.put(("end",))

        task = asyncio.create_task(pump())
        try:
            # chờ mã trạng thái + phần đầu phản hồi, gửi ping nếu lâu
            status, up_headers, buf, ended, exc = None, {}, b"", False, None
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=PING)
                except asyncio.TimeoutError:
                    if stream:
                        await (await commit()).write(b": ping\n\n")
                    continue
                if ev[0] == "status":
                    status, up_headers = ev[1], ev[2]
                elif ev[0] == "data":
                    buf += ev[1]
                elif ev[0] == "exc":
                    exc = ev[1]
                else:
                    ended = True
                # đủ để quyết định: lỗi HTTP / hết luồng / không stream / đã có sự kiện SSE đầu tiên
                if ended or exc or (status is not None and status != 200 and not stream):
                    break
                if stream and status == 200 and b"\n\n" in buf and first_event(buf.decode("utf8", "ignore"))[0:2] != (None, None):
                    break
                if stream and status not in (None, 200) and ended:
                    break
            if not stream and not ended and not exc:      # đọc nốt phản hồi thường
                while True:
                    ev = await q.get()
                    if ev[0] == "data":
                        buf += ev[1]
                    elif ev[0] == "exc":
                        exc = ev[1]
                    else:
                        break
                ended = True
            text = buf[:20000].decode("utf8", "ignore")
            ev_name, ev_data = first_event(text) if stream and status == 200 else (None, None)
            head_err = (status is not None and status != 200) or (stream and is_error_event(ev_name, ev_data or ""))
            ce = ctx_error(text) if (head_err and not exc) else None
            if ce and body is not None and _items(body)[0] is not None and attempt < MAX_RETRY:
                n_prompt, n_ctx = ce
                if n_ctx:
                    STATE["n_ctx"] = n_ctx
                n_ctx = n_ctx or STATE["n_ctx"] or 32768
                tgt = target_for(body, n_prompt or n_ctx * 2, n_ctx)
                tgt = int(tgt * (0.85 ** attempt))
                before = _size(body)
                d = trim(body, tgt)
                if _size(body) < before:
                    trimmed += d
                    log(f"{tag}: prompt {n_prompt} > ngữ cảnh {n_ctx} token → lược {d} lượt cũ, gửi lại (lần {attempt + 1})")
                    task.cancel()
                    continue
                log(f"{tag}: prompt {n_prompt} > ngữ cảnh {n_ctx} token và không thể lược thêm")
            if exc and resp is None and not buf:
                log(f"{tag}: lỗi kết nối llama-server: {exc}")
                return web.json_response({"error": {"message": f"proxy: {exc}", "type": "server_error", "code": 502}}, status=502)
            if head_err and resp is None:
                # lỗi đến trước khi cam kết 200 → trả đúng mã lỗi (client không thử lại vô ích)
                code = status if status and status != 200 else 400 if ce else 500
                try:
                    payload = json.loads(ev_data if ev_data else text)
                    if isinstance(payload, dict) and "error" not in payload:
                        payload = {"error": payload}
                    pc = payload["error"].get("code") if isinstance(payload.get("error"), dict) else None
                    if status == 200 and isinstance(pc, int) and 400 <= pc < 600:
                        code = pc
                except Exception:
                    payload = {"error": {"message": text[:2000] or "lỗi không rõ", "code": code}}
                if ce:
                    e = payload.setdefault("error", {}) if isinstance(payload, dict) else {}
                    if isinstance(e, dict):
                        e["message"] = (e.get("message") or "") + " — proxy đã lược hội thoại nhưng vẫn không vừa; hãy bắt đầu task/đoạn chat mới hoặc tăng ngữ cảnh."
                log(f"{tag}: → {code} ({time.time() - t0:.1f}s) {text[:160]!r}")
                return web.json_response(payload, status=code)
            if not stream:
                log(f"{tag}: → {status} ({time.time() - t0:.1f}s, {len(raw)//1024}KB vào, {len(buf)//1024}KB ra)" + (f", lược {trimmed} lượt" if trimmed else ""))
                h = clean(up_headers)
                if trimmed:
                    h["X-Octopus-Trimmed"] = str(trimmed)
                return web.Response(status=status or 502, body=buf, headers=h)
            # stream: cam kết 200 rồi chuyển tiếp phần còn lại, kèm ping khi im lặng
            out = await commit()
            if buf:
                await out.write(buf)
            n = len(buf)
            while not ended:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=PING)
                except asyncio.TimeoutError:
                    await out.write(b": ping\n\n")
                    continue
                if ev[0] == "data":
                    n += len(ev[1])
                    await out.write(ev[1])
                elif ev[0] == "exc":
                    await out.write(sse({"error": {"message": f"proxy: {ev[1]}"}}))
                else:
                    ended = True
            await out.write_eof()
            log(f"{tag}: → 200 stream ({time.time() - t0:.1f}s, {len(raw)//1024}KB vào, {n//1024}KB ra)" + (f", lược {trimmed} lượt" if trimmed else ""))
            return out
        finally:
            task.cancel()        # client ngắt / xong → đóng kết nối tới llama-server để nó dừng sinh
    return web.json_response({"error": {"message": "proxy: quá số lần thử", "code": 500}}, status=500)


async def on_start(app):
    app["session"] = ClientSession(timeout=ClientTimeout(total=None, sock_connect=10))
    try:
        async with app["session"].get(UP + "/props", headers={"Authorization": f"Bearer {KEY}"}) as r:
            j = await r.json(content_type=None)
            STATE["n_ctx"] = int((j.get("default_generation_settings") or {}).get("n_ctx") or j.get("n_ctx") or 0) or None
    except Exception:
        pass
    log(f"proxy :{PORT} → {UP}, ping {PING:g}s, ngữ cảnh {STATE['n_ctx']}")


async def on_stop(app):
    await app["session"].close()


app = web.Application(client_max_size=256 * 1024 * 1024)
app.on_startup.append(on_start)
app.on_cleanup.append(on_stop)
app.router.add_route("*", "/{tail:.*}", handle)

if __name__ == "__main__":
    web.run_app(app, host="127.0.0.1", port=PORT, print=None, access_log=None)
