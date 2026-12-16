"""Kiểm thử tải nặng: đoạn chat từ 1 tới 100.000 tin.
Mỗi mức: dựng chat → lưu/đọc lại → vẽ → cuộn lên tin cũ → tìm trong chat (↓ qua các chỗ khớp) → nhảy tới tin rất cũ
→ history_search / history_read → một lượt agent thật (plan_write → bash → history_search → history_read → trả lời) qua mô hình giả.
In bảng số đo (ms, MB) và báo FAIL khi một tính năng sai/treo/lỗi.  Chạy: python3 tests/stress_ui.py"""
import json, os, re, sys, time
SRC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "e2e_ui.py"), encoding="utf-8").read()
exec(compile(SRC[:SRC.index("with sync_playwright() as p:")], "e2e_harness", "exec"))   # dùng chung máy chủ giả + Native giả

LEVELS = [int(x) for x in os.environ.get("LEVELS", "1,10,100,1000,10000,100000").split(",")]
TURN = {}   # thống kê lượt agent hiện tại
_orig_post = Mock.do_POST


def _stress_post(self):
    if not self.path.endswith("/v1/messages"):
        return _orig_post(self)
    n = int(self.headers.get("Content-Length") or 0); raw = self.rfile.read(n); body = json.loads(raw or b"{}")
    s = raw.decode("utf-8", "ignore")
    TURN.setdefault("reqs", []).append(len(s))
    if "bộ nén ngữ cảnh" in s or "context compressor" in s:
        TURN["compact"] = TURN.get("compact", 0) + 1
        return self.sse(a_msg([a_text(0, "- Mục tiêu: kiểm thử tải nặng\n- Đã làm: nhiều lượt chạy lệnh, tìm ZEBRA")], "end_turn"), delay=0)
    msgs = body.get("messages", [])
    k = None
    for i in range(len(msgs) - 1, -1, -1):
        m = msgs[i]
        if m.get("role") == "user" and "STRESS-" in json.dumps(m.get("content"), ensure_ascii=False):
            k = i; break
    if k is None or not body.get("tools"):
        return self.sse(a_msg([a_text(0, "Đã xong.")], "end_turn"), delay=0)
    done = sum(1 for m in msgs[k + 1:] if m.get("role") == "assistant" and any(isinstance(b, dict) and b.get("type") == "tool_use" for b in m.get("content", [])))
    tag = re.search(r"STRESS-(\d+)", json.dumps(msgs[k]["content"], ensure_ascii=False)).group(1)
    if done >= 1:   # lưu kết quả công cụ lượt trước để kiểm
        TURN.setdefault("results", []).append(json.dumps(msgs[-1].get("content"), ensure_ascii=False)[:4000])
    steps = [
        ("plan_write", {"title": "Kiểm thử " + tag, "steps": ["Chạy lệnh", "Tìm tin cũ", "Đọc tin cũ", "Trả lời"]}),
        ("bash", {"command": f"echo stress-{tag} && pwd"}),
        ("history_search", {"query": f"ZEBRA mã {tag}"}),
        ("history_read", {"from": 1, "count": 3}),
    ]
    if done < len(steps):
        name, inp = steps[done]
        return self.sse(a_msg([a_tool(0, f"s{tag}_{done}", name, inp)], "tool_use"), delay=0)
    return self.sse(a_msg([a_text(0, f"Xong STRESS-{tag}: mọi bước ổn.")], "end_turn"), delay=0)


Mock.do_POST = _stress_post

BUILD = r"""(N) => {
  const c = newChat(); c.title = 'Tải nặng ' + N; c.views = {};
  const ms = c.messages; let i = 0;
  while (ms.length < N) {
    const r = ms.length % 4;
    if (r === 0) ms.push({role:'user', content:[{type:'text', text: (i === 2 ? 'ZEBRA mã ' + N + ' nằm ở tin rất cũ. ' : '') + 'Câu hỏi số ' + i + ' về chủ đề kw' + i + ' và thiết lập máy chủ'}]});
    else if (r === 1) ms.push({role:'assistant', content:[{type:'text', text:'Em chạy lệnh kiểm tra số ' + i}, {type:'tool_use', id:'tu' + i, name:'bash', input:{command:'ls -la /root/work/job' + i + ' && cat log' + i + '.txt'}}]});
    else if (r === 2) { const out = 'total ' + i + '\n-rw-r--r-- 1 root root ' + (i * 7) + ' log' + i + '.txt\nkết quả bước ' + i; ms.push({role:'user', content:[{type:'tool_result', tool_use_id:'tu' + i, content: out}]}); c.views['tu' + i] = {isError:false, text: out, view:{kind:'term', cwd:'/root/work', cmd:'ls -la /root/work/job' + i, out}}; }
    else { ms.push({role:'assistant', content:[{type:'text', text:'Xong bước ' + i + '. Ghi chú: ' + (i % 997 === 3 ? 'ZEBRA phụ ' : '') + 'mọi thứ chạy ổn.'}]}); i++; }
  }
  return c;
}"""


def ms(pg, js):
    return pg.evaluate("async () => { const t0 = performance.now(); " + js + "; return Math.round(performance.now() - t0); }")


def heap(pg):
    return pg.evaluate("() => { if (window.gc) gc(); return performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1; }")


rows = []
with sync_playwright() as p:
    browser = p.chromium.launch(args=["--enable-precise-memory-info", "--js-flags=--expose-gc"])
    errors = []
    pg = browser.new_page(viewport={"width": 392, "height": 830}, device_scale_factor=2)
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("dialog", lambda d: d.accept())
    pg.add_init_script(NATIVE % {"mock": MOCK, "home": json.dumps(HOME), "night": "false", "installed": "true"})
    pg.goto(f"http://127.0.0.1:{MOCK + 1}/ui/index.html"); pg.wait_for_timeout(500)
    pg.evaluate("upsertProfile({provider:'anthropic', model:'claude-sonnet-5-5', key:'sk-ant-test'}, true); settings.permission = 'auto'; saveSettings(); render()")
    pg.evaluate("window.__build = " + BUILD)
    base_heap = heap(pg)
    print(f"== Bộ nhớ lúc mở app: {base_heap} MB", flush=True)
    for N in LEVELS:
        print(f"== {N} tin", flush=True)
        errors.clear(); r = {"N": N}
        try:
            r["build"] = ms(pg, f"window.__c = __build({N})")
            r["save"] = ms(pg, "saveChat(window.__c)")
            r["mb"] = round(pg.evaluate("(window.__store['chats/' + window.__c.id + '.json'] || '').length") / 1048576, 1)
            r["load"] = ms(pg, "window.__c2 = loadChat(window.__c.id)")
            check(pg.evaluate("window.__c2 && window.__c2.messages.length") == N, f"{N} tin: lưu và đọc lại đủ tin")
            r["open"] = ms(pg, "chat = window.__c2; render(); await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))")
            r["dom"] = pg.evaluate("document.querySelectorAll('#thread *').length")
            r["heap"] = heap(pg)
            # cuộn lên: bấm "Hiện thêm tin cũ" 3 lần
            t_old = []
            for _ in range(3):
                if not pg.evaluate("!!document.querySelector('[data-act=\"more-old\"]')"): break
                t_old.append(ms(pg, "document.querySelector('[data-act=\"more-old\"]').click(); await new Promise(r => setTimeout(r, 0))"))
            r["more_old"] = max(t_old) if t_old else 0
            # tìm trong đoạn chat
            r["find"] = ms(pg, f"openFind('ZEBRA mã {N}')")
            hits = pg.evaluate("document.querySelectorAll('#sheet .find-res').length")
            if N >= 3:
                r["jump_old"] = ms(pg, "document.querySelector('#sheet .find-res').click(); await new Promise(r => setTimeout(r, 300))")
                v = pg.evaluate("""() => { const m = document.querySelector('mark.find-hit.cur'), sc = document.querySelector('#scroll'); if (!m) return [false, 0];
                  const a = m.getBoundingClientRect(), s = sc.getBoundingClientRect(); return [a.top >= s.top - 2 && a.bottom <= s.bottom + 2, document.querySelectorAll('#thread *').length]; }""")
                check(hits >= 1 and v[0], f"{N} tin: tìm 'ZEBRA mã {N}' (tin số 3, rất cũ) → nhảy tới và tô đúng chữ ({hits} kết quả, chữ hiện trên màn hình: {v[0]}, DOM {v[1]} nút)")
                r["dom_jump"] = v[1]
                tn = []
                pg.evaluate("findClear(); FIND = null; findBarSync(); closeAll && closeAll()")
                pg.evaluate("openFind('ZEBRA')"); pg.wait_for_timeout(50)
                if pg.evaluate("document.querySelectorAll('#sheet .find-res').length"):
                    pg.evaluate("document.querySelector('#sheet .find-res').click()"); pg.wait_for_timeout(200)
                    for _ in range(3):
                        tn.append(ms(pg, "document.querySelector('#find-bar [data-f=\"next\"]').click(); await new Promise(r => setTimeout(r, 0))"))
                r["find_next"] = max(tn) if tn else 0
                cur = pg.evaluate("(() => { const m = document.querySelector('mark.find-hit.cur'); return m ? m.textContent : null; })()")
                check(cur is not None and cur.lower() == "zebra", f"{N} tin: ↓ trong thanh tìm vẫn tới chỗ khớp ({cur})")
                pg.evaluate("findClear(); FIND = null; findBarSync(); if (typeof closeAll === 'function') closeAll()")
                r["back_bottom"] = ms(pg, "if (typeof jumpBottom === 'function') jumpBottom(); else { oldShown = 0; render(); }; await new Promise(r => setTimeout(r, 0))")
                tail_ok = pg.evaluate("(() => { const t = document.querySelector('#thread').innerText; return t.includes('Xong bước'); })()")
                check(tail_ok, f"{N} tin: quay về cuối đoạn chat được")
            # công cụ tìm/đọc tin cũ (gọi thẳng History)
            r["hsearch"] = ms(pg, f"window.__hs = History.search([{{id: chat.id, title: chat.title, chat}}], 'ZEBRA mã {N}', 8, {{}})")
            hs = pg.evaluate("JSON.stringify(window.__hs).slice(0, 3000)")
            if N >= 3:
                check(f"ZEBRA mã {N}" in hs, f"{N} tin: history_search tìm ra tin rất cũ")
            r["hread"] = ms(pg, "window.__hr = History.read(chat, 1, 3)")
            # một lượt agent thật
            TURN.clear()
            pg.fill("#input", f"STRESS-{N} chạy thử mọi công cụ")
            t0 = time.time(); pg.click("#btn-send")
            try:
                pg.wait_for_function("Object.keys(runs).length === 0 && document.querySelector('#thread').innerText.includes('Xong STRESS-" + str(N) + "')", timeout=240000)
                r["turn"] = int((time.time() - t0) * 1000)
            except Exception as e:
                r["turn"] = "TREO"
            res = " ".join(TURN.get("results", []))
            r["req_kb"] = round(max(TURN.get("reqs", [0])) / 1024)
            r["compact"] = TURN.get("compact", 0)
            check(r["turn"] != "TREO", f"{N} tin: lượt agent chạy xong (plan_write → bash → history_search → history_read → trả lời)")
            check(f"stress-{N}" in res, f"{N} tin: bash chạy thật và trả kết quả")
            if N >= 3:
                check(f"ZEBRA mã {N}" in res, f"{N} tin: agent gọi history_search tìm ra tin rất cũ")
            check(pg.evaluate("!!(chat.plan && chat.plan.steps && chat.plan.steps.length === 4)"), f"{N} tin: plan_write tạo kế hoạch")
            check(r["req_kb"] < 900, f"{N} tin: prompt gửi mô hình được giữ gọn ({r['req_kb']} KB/lần, nén {r['compact']} lần)")
            r["heap2"] = heap(pg)
            r["save2"] = ms(pg, "saveChat(chat)")
        except Exception as e:
            check(False, f"{N} tin: lỗi khi chạy ({str(e)[:300]})")
        bad = [e for e in errors if "ResizeObserver" not in e]
        check(not bad, f"{N} tin: không có lỗi JavaScript ({bad[:3]})")
        rows.append(r)
        print("   " + json.dumps(r, ensure_ascii=False), flush=True)
        pg.evaluate("if (window.__c) { Host.write && 0; } window.__c = null; window.__c2 = null; chat = null; render()")
        pg.evaluate("for (const k of Object.keys(window.__store)) if (k.startsWith('chats/')) delete window.__store[k]")
    browser.close()

cols = ["N", "build", "save", "mb", "load", "open", "dom", "heap", "more_old", "find", "jump_old", "dom_jump", "find_next", "back_bottom", "hsearch", "hread", "turn", "req_kb", "compact", "heap2", "save2"]
print("\n== Bảng số đo (ms trừ khi ghi khác; mb = dung lượng file chat; dom = số nút trang; heap = MB bộ nhớ JS)")
print(" | ".join(cols))
for r in rows:
    print(" | ".join(str(r.get(c, "-")) for c in cols))
with open(os.path.join(SHOTS, "stress.json"), "w") as f:
    json.dump(rows, f, ensure_ascii=False, indent=1)
print(f"\n{'ALL PASSED' if not fails else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
