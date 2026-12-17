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
    if "bộ nén ngữ cảnh" in s or "context compressor" in s:
        TURN["compact"] = TURN.get("compact", 0) + 1
        TURN["compact_kb"] = TURN.get("compact_kb", 0) + len(raw) // 1024
        return self.sse(a_msg([a_text(0, "- Mục tiêu: kiểm thử tải nặng\n- Đã làm: nhiều lượt chạy lệnh, tìm ZEBRA")], "end_turn"), delay=0)
    msgs = body.get("messages", [])
    k = None
    for i in range(len(msgs) - 1, -1, -1):
        m = msgs[i]
        c = m.get("content")
        txt = c if isinstance(c, str) else " ".join(b.get("text", "") for b in (c or []) if isinstance(b, dict) and b.get("type") == "text")
        # chỉ tin người dùng GÕ (khối text), không lấy kết quả công cụ có chứa chữ STRESS (vd history_read đọc lại tin cũ)
        if m.get("role") == "user" and "chạy thử mọi công cụ" in txt and "STRESS-" in txt:
            k = i; break
    if k is None or not body.get("tools"):
        TURN.setdefault("other", []).append(s[-300:])
        return self.sse(a_msg([a_text(0, "Đã xong.")], "end_turn"), delay=0)
    tag = re.search(r"STRESS-([\w-]+) chạy thử", json.dumps(msgs[k]["content"], ensure_ascii=False)).group(1)
    sysTxt = json.dumps(body.get("system", ""), ensure_ascii=False)
    TURN.setdefault("reqs", []).append({"kb": len(raw) // 1024, "msgs": len(msgs), "tag": True,
        "note": ("GHI-CHU-" + tag) in s, "plan": ("Kiểm thử " + tag) in sysTxt or ("Kiểm thử " + tag) in s,
        "first": ("STRESS-" + TURN.get("first", "@@")) in s})
    done = sum(1 for m in msgs[k + 1:] if m.get("role") == "assistant" and any(isinstance(b, dict) and b.get("type") == "tool_use" for b in m.get("content", [])))
    if done >= 1:
        TURN.setdefault("results", []).append(json.dumps(msgs[-1].get("content"), ensure_ascii=False)[:4000])
    steps = [
        [("notes", {"action": "append", "text": "GHI-CHU-" + tag + ": điều quan trọng phải nhớ"})],
        [("plan_write", {"title": "Kiểm thử " + tag, "steps": ["Chạy lệnh", "Tìm tin cũ", "Đọc tin cũ", "Trả lời"]})],
        [("bash", {"command": f"echo stress-{tag} && pwd"})],
        [("history_search", {"query": "ZEBRA mã " + tag.split("-")[0]})],
        [("history_read", {"from": 1, "count": 3})],
        [("plan_step", {"index": j, "done": True, "note": "ok"}) for j in range(1, 5)],
    ]
    if done < len(steps):
        blocks = [a_tool(j, f"s{tag}_{done}_{j}", name, inp) for j, (name, inp) in enumerate(steps[done])]
        return self.sse(a_msg(blocks, "tool_use"), delay=0)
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



def agent_turn(pg, tag, timeout=240000, first=None):
    """Gửi 'STRESS-<tag>' và chờ agent chạy xong. Trả số đo + chẩn đoán khi treo."""
    TURN.clear()
    if first: TURN["first"] = first
    pg.evaluate("toLatest()")
    pg.fill("#input", f"STRESS-{tag} chạy thử mọi công cụ")
    t0 = time.time(); pg.evaluate("document.querySelector('#btn-send').click()")
    out = {}
    try:
        pg.wait_for_function("Object.keys(runs).length === 0 && document.querySelector('#thread').innerText.includes('Xong STRESS-" + tag + "')", timeout=timeout)
        out["ms"] = int((time.time() - t0) * 1000)
    except Exception:
        out["ms"] = "TREO"
        out["diag"] = pg.evaluate("""() => JSON.stringify({runs: Object.keys(runs), retry: Object.values(runs).map(x => x.retryMsg || ''), ask: !!document.querySelector('.card.ask, .cfm-mask'),
          last: (chat ? chat.messages.slice(-4) : []).map(m => m.role + ':' + JSON.stringify(m.content).slice(0, 160))})""") + " other=" + json.dumps(TURN.get("other", [])[-2:], ensure_ascii=False)[:600]
        pg.screenshot(path=os.path.join(SHOTS, f"stress_hang_{tag}.png"))
        pg.evaluate("for (const id of Object.keys(runs)) { try { runs[id].run.stop(); } catch (e) {} }"); pg.wait_for_timeout(1500)
    reqs = TURN.get("reqs", [])
    out["max_kb"] = max([q["kb"] for q in reqs] + [0])
    out["compact"] = TURN.get("compact", 0)
    out["compact_kb"] = TURN.get("compact_kb", 0)
    out["reqs"] = reqs
    out["res"] = " ".join(TURN.get("results", []))
    out["plan_ok"] = pg.evaluate("!!(chat && chat.plan && chat.plan.steps && chat.plan.steps.length === 4 && chat.plan.steps.every(s => s.done))")
    return out


rows = []
with sync_playwright() as p:
    browser = p.chromium.launch(args=["--enable-precise-memory-info", "--js-flags=--expose-gc"])
    errors = []
    pg = browser.new_page(viewport={"width": 392, "height": 830}, device_scale_factor=2, locale="vi-VN")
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
                r["back_bottom"] = ms(pg, "toLatest(); await new Promise(r => setTimeout(r, 0))")
                tail_ok = pg.evaluate("(() => { const t = document.querySelector('#thread').innerText; return t.includes('Xong bước'); })()")
                check(tail_ok, f"{N} tin: quay về cuối đoạn chat được")
            # công cụ tìm/đọc tin cũ (gọi thẳng History)
            r["hsearch"] = ms(pg, f"window.__hs = History.search([{{id: chat.id, title: chat.title, chat}}], 'ZEBRA mã {N}', 8, {{}})")
            hs = pg.evaluate("JSON.stringify(window.__hs).slice(0, 3000)")
            if N >= 3:
                check(f"ZEBRA mã {N}" in hs, f"{N} tin: history_search tìm ra tin rất cũ")
            r["hread"] = ms(pg, "window.__hr = History.read(chat, 1, 3)")
            # một lượt agent thật (mô hình giả): notes → plan_write → bash → history_search → history_read → plan_step×4 → trả lời
            t = agent_turn(pg, str(N))
            r.update({"turn": t["ms"], "req_kb": t["max_kb"], "compact": t["compact"]})
            check(t["ms"] != "TREO", f"{N} tin: lượt agent chạy xong (notes → plan_write → bash → history_search → history_read → plan_step → trả lời) {t.get('diag', '')}")
            check(f"stress-{N}" in t["res"], f"{N} tin: bash chạy thật và trả kết quả")
            if N >= 3:
                check(f"ZEBRA mã {N}" in t["res"], f"{N} tin: agent gọi history_search tìm ra tin rất cũ")
            check(t["plan_ok"], f"{N} tin: plan_write tạo kế hoạch 4 bước và plan_step đánh dấu xong cả 4")
            check(t["max_kb"] < 900, f"{N} tin: prompt gửi mô hình được giữ gọn ({t['max_kb']} KB/lần, nén {t['compact']} lần)")
            r["heap2"] = heap(pg)
            r["save2"] = ms(pg, "saveChat(chat)")
            # tạo phiên mới từ một tin ở GIỮA đoạn chat dài: đúng số tin, có ghi chú & kế hoạch tại điểm cắt, gốc giữ nguyên
            fk = pg.evaluate("""() => { const src = chat, all = src.messages, mid = Math.floor(all.length / 2), t0 = performance.now();
              forkFrom(mid); const n = chat, ms = Math.round(performance.now() - t0);
              let want = Math.min(mid + 1, all.length); while (want < all.length && all[want].role === 'user' && (all[want].content || []).every(b => b.type === 'tool_result')) want++;
              const out = { ms, ok: n !== src && n.messages.length === want && all.length === src.messages.length,
                same: JSON.stringify(n.messages[want - 1].content) === JSON.stringify(all[want - 1].content), summ: n.messages.some(m => m.summary || m.folded) };
              chat = src; render(); return out; }""")
            r["fork"] = fk["ms"]
            check(fk["ok"] and fk["same"] and not fk["summ"], f"{N} tin: tạo phiên mới từ tin ở giữa đúng số tin và nội dung ({fk['ms']} ms)")
        except Exception as e:
            check(False, f"{N} tin: lỗi khi chạy ({str(e)[:300]})")
        bad = [e for e in errors if "ResizeObserver" not in e]
        check(not bad, f"{N} tin: không có lỗi JavaScript ({bad[:3]})")
        rows.append(r)
        print("   " + json.dumps(r, ensure_ascii=False), flush=True)
        pg.evaluate("if (window.__c) { Host.write && 0; } window.__c = null; window.__c2 = null; chat = null; render()")
        pg.evaluate("for (const k of Object.keys(window.__store)) if (k.startsWith('chats/')) delete window.__store[k]")

    # ───── So sánh NÉN CŨ (phân tầng) và NÉN MỚI (giống Claude) ở chat rất dài, ngữ cảnh mô hình 32k token ─────
    CROWS = []
    CLEVELS = [int(x) for x in os.environ.get("COMPACT_LEVELS", "1000,10000,100000").split(",")]
    pg.evaluate("window.__pS = upsertProfile({provider:'anthropic', model:'claude-sonnet-5-5', key:'sk-ant-test', ctx: 32000, name:'nhỏ'}, true).id; saveSettings()")
    for mode in ["tier", "claude"]:
        for N in CLEVELS:
            print(f"== Nén {'CŨ (phân tầng)' if mode == 'tier' else 'MỚI (giống Claude)'} · {N} tin · ngữ cảnh 32k", flush=True)
            errors.clear()
            pg.evaluate(f"settings.compactMode = '{mode}'; saveSettings(); window.__c = __build({N}); saveChat(window.__c); chat = window.__c; render()")
            for k in (1, 2, 3):
                tag = f"{N}-{mode}-{k}"
                t = agent_turn(pg, tag, timeout=300000, first=f"{N}-{mode}-1" if k > 1 else None)
                reqs = t["reqs"]
                st = pg.evaluate("""() => ({sum: chat.messages.filter(m => m.summary && !m.superseded).length, folded: chat.messages.filter(m => m.folded).length,
                   total: chat.messages.length, notes: String(chat.notes || '').length})""")
                c = {"mode": "cũ" if mode == "tier" else "mới", "N": N, "lượt": k, "ms": t["ms"], "nén": t["compact"], "nén_kb": t["compact_kb"], "max_kb": t["max_kb"],
                     "tin/lần": max([q["msgs"] for q in reqs] + [0]), "ghi_chú": all(q["note"] for q in reqs[1:]) if len(reqs) > 1 else None,
                     "kế_hoạch": all(q["plan"] for q in reqs[2:]) if len(reqs) > 2 else None, "còn_lượt_1": any(q["first"] for q in reqs) if k > 1 else None,
                     "tóm_tắt": st["sum"], "đã_nén": st["folded"], "heap": heap(pg)}
                CROWS.append(c)
                print("   " + json.dumps(c, ensure_ascii=False), flush=True)
                check(t["ms"] != "TREO", f"nén {c['mode']} · {N} tin · lượt {k}: agent chạy xong {t.get('diag', '')}")
                check(t["max_kb"] <= 160, f"nén {c['mode']} · {N} tin · lượt {k}: prompt vừa ngữ cảnh 32k ({t['max_kb']} KB/lần)")
                check(c["ghi_chú"] is not False, f"nén {c['mode']} · {N} tin · lượt {k}: ghi chú (notes) còn trong mọi lần gửi")
                check(c["kế_hoạch"] is not False, f"nén {c['mode']} · {N} tin · lượt {k}: kế hoạch còn trong mọi lần gửi")
                check(f"ZEBRA mã {N}" in t["res"], f"nén {c['mode']} · {N} tin · lượt {k}: history_search vẫn tìm ra tin cũ đã bị nén")
                check(t["plan_ok"], f"nén {c['mode']} · {N} tin · lượt {k}: kế hoạch đánh dấu xong đủ 4 bước")
            bad = [e for e in errors if "ResizeObserver" not in e]
            check(not bad, f"nén {'cũ' if mode == 'tier' else 'mới'} · {N} tin: không có lỗi JavaScript ({bad[:3]})")
            pg.evaluate("window.__c = null; chat = null; render(); for (const k of Object.keys(window.__store)) if (k.startsWith('chats/')) delete window.__store[k]")
    pg.evaluate("settings.compactMode = 'claude'; saveSettings()")
    browser.close()

cols = ["N", "build", "save", "mb", "load", "open", "dom", "heap", "more_old", "find", "jump_old", "dom_jump", "find_next", "back_bottom", "hsearch", "hread", "turn", "req_kb", "compact", "heap2", "save2", "fork"]
print("\n== Bảng số đo (ms trừ khi ghi khác; mb = dung lượng file chat; dom = số nút trang; heap = MB bộ nhớ JS)")
print(" | ".join(cols))
for r in rows:
    print(" | ".join(str(r.get(c, "-")) for c in cols))
ccols = ["mode", "N", "lượt", "ms", "nén", "nén_kb", "max_kb", "tin/lần", "ghi_chú", "kế_hoạch", "còn_lượt_1", "tóm_tắt", "đã_nén", "heap"]
print("\n== So sánh nén cũ / mới (ngữ cảnh 32k; nén = số lần gọi mô hình tóm tắt; max_kb = lần gửi lớn nhất; tin/lần = số tin trong lần gửi lớn nhất)")
print(" | ".join(ccols))
for c in CROWS:
    print(" | ".join(str(c.get(k, "-")) for k in ccols))
with open(os.path.join(SHOTS, "stress.json"), "w") as f:
    json.dump({"levels": rows, "compact": CROWS}, f, ensure_ascii=False, indent=1)
print(f"\n{'ALL PASSED' if not fails else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
