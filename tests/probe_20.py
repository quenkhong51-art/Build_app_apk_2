"""Probe 20 giả thuyết lỗi trải khắp codebase (hàm thuần + qua AgentRun). Mỗi check là một giả thuyết."""
import json, os, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
HOME = tempfile.mkdtemp(prefix="termux-home-")
PORT = 18955
fails = 0
def check(cond, msg):
    global fails
    print(("  ✓ " if cond else "  ✗ FAIL: ") + msg, flush=True)
    if not cond: fails += 1

NATIVE = """(() => { const store={};
window.Native = {
  storeRead(n){return n in store?store[n]:null;}, storeWrite(n,t){store[n]=t;return true;},
  storeDelete(n){delete store[n];return true;}, storeList(){return '[]';},
  storeAppend(n,t){store[n]=(store[n]||'')+t;return true;}, storeTail(n,mb){return (store[n]||'').slice(-mb);},
  linuxStatus(){return JSON.stringify({installed:false,proot:true,home:%(home)s,storage:true});},
  rootStatus(){return JSON.stringify({rooted:false,granted:false});},
  info(){return JSON.stringify({device:'T',android:'14',sdk:34,version:'0.2.0',night:false});},
  setTheme(){},keepAwake(){},keepScreen(){},toast(){},notify(){},copy(){},scheduleSync(){return true;},
  pendingScheduled(){return null;},canOverlay(){return true;},overlay(){},browserState(){return '{"url":"about:blank"}';},
  uiReady(){},requestStorage(){}
};
window.confirm=()=>true; window.prompt=(a,b)=>b;
})();"""

threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", PORT), partial(SimpleHTTPRequestHandler, directory=ROOT)).serve_forever, daemon=True).start()

NEWRUN = """() => new AgentRun(newChat(), settings, {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){},saveSettings(){},audit(){},chatList(){return[];}})"""

with sync_playwright() as p:
    try: browser = p.chromium.launch()
    except Exception: browser = p.chromium.launch(channel="chrome")
    pg = browser.new_page(viewport={"width": 392, "height": 830})
    pg.add_init_script(NATIVE % {"home": json.dumps(HOME)})
    pg.goto(f"http://127.0.0.1:{PORT}/ui/index.html")
    pg.wait_for_function("typeof AgentRun === 'function' && typeof shq === 'function'", timeout=10000)
    pg.evaluate(f"window.__newrun = {NEWRUN}; 0")
    ev = pg.evaluate

    print("— Nhóm A: hàm thuần tiện ích —")
    # G1 shq thoát dấu nháy đơn
    check(ev("shq(\"a'b\")") == "'a'\\''b'", "G1 shq: thoát dấu nháy đơn an toàn")
    # G2 shq giữ nguyên ký tự shell nguy hiểm trong nháy đơn
    check(ev("shq('x $(rm) `id` \"q\"')") == "'x $(rm) `id` \"q\"'", "G2 shq: $() ` \" không bị diễn giải")
    # G3 b64utf8 round-trip tiếng Việt + emoji
    check(ev("decodeURIComponent(escape(atob(b64utf8('Xin chào 🐙 Octopus'))))") == "Xin chào 🐙 Octopus", "G3 b64utf8: round-trip UTF-8 + emoji")
    # G4 normTxt gộp khoảng trắng + thường hoá + trim
    check(ev("normTxt('  Hello   Thế   GIỚI \\n')") == "hello thế giới", "G4 normTxt: lowercase + gộp khoảng trắng + trim")
    # G5 clip: ngắn giữ nguyên, dài bị cắt có hậu tố
    check(ev("clip('abc', 10)") == "abc" and "đã cắt" in ev("clip('x'.repeat(50), 10)"), "G5 clip: ngắn nguyên vẹn, dài có hậu tố cắt")
    # G6 textOf: chỉ lấy block text
    check(ev("textOf([{type:'text',text:'a'},{type:'tool_use',name:'b'},{type:'text',text:'c'}])") == "a\nc", "G6 textOf: chỉ gộp block text")
    # G7 esc: cả 5 ký tự đặc biệt
    check(ev("esc('<>&\\\"\\'')") == "&lt;&gt;&amp;&quot;&#39;", "G7 esc: thoát đủ < > & \" '")
    # G8 isRepeating: đuôi lặp ≥8 lần → true
    check(ev("isRepeating('mở đầu bình thường. ' + 'xin chào bạn ơi '.repeat(40))") == True, "G8 isRepeating: đuôi lặp nhiều lần → phát hiện kẹt")
    # G9 isRepeating: văn xuôi bình thường → false
    check(ev("isRepeating('Đây là một đoạn văn xuôi dài không hề lặp lại gì cả, mỗi câu mỗi khác nhau hoàn toàn. ' + 'Câu kế tiếp cũng vậy, nội dung đa dạng phong phú không trùng lặp.')") == False, "G9 isRepeating: văn xuôi thường → không báo nhầm")

    print("— Nhóm B: lịch sử / tóm tắt / kế hoạch —")
    # G10 pickSummaries: giữ pin + cap mới nhất mỗi tầng
    r = ev("""(() => { const s=[{id:'a',level:1,pin:true},{id:'b',level:1},{id:'c',level:1},{id:'d',level:1}];
      return pickSummaries(s,2).map(x=>x.id); })()""")
    check(r == ['a', 'c', 'd'], f"G10 pickSummaries: giữ pin + 2 mới nhất của tầng ({r})")
    # G11 rebuildPlan: plan_write + plan_step (cascade các bước trước = done)
    r = ev("""(() => { const m=[{role:'assistant',content:[{type:'tool_use',name:'plan_write',input:{title:'T',steps:['a','b','c']}}]},
      {role:'assistant',content:[{type:'tool_use',name:'plan_step',input:{index:2,done:true}}]}]; const p=rebuildPlan(m);
      return [p.steps.length, p.steps[0].done, p.steps[1].done, p.steps[2].done]; })()""")
    check(r == [3, True, True, False], f"G11 rebuildPlan: step 2 done kéo theo step 1 done, step 3 chưa ({r})")
    # G12 cleanTruncated: bỏ summary, mở nén, tỉa views, xoá cache phái sinh
    r = ev("""(() => { const c={messages:[{role:'user',summary:true,content:[{type:'text',text:'s'}]},
      {role:'assistant',folded:true,content:[{type:'tool_use',id:'x',name:'bash',input:{}}]},
      {role:'user',content:[{type:'tool_result',tool_use_id:'x',content:'ok'}]}], views:{x:{},zz:{}}, _ledger:'y', _error:'e'};
      cleanTruncated(c); return [c.messages.length, c.messages[0].folded===false, Object.keys(c.views), c._ledger, c._error]; })()""")
    check(r[0] == 2 and r[1] and r[2] == ['x'] and r[3] is None and r[4] is None, f"G12 cleanTruncated: dọn sạch summary/folded/views/cache ({r})")
    # G13 History.search: tách token theo đường dẫn/IP, tìm thấy
    r = ev("""History.search([{id:'c',title:'t',chat:{messages:[{role:'user',content:[{type:'text',text:'sửa file /etc/hosts và IP 10.0.0.5'}]}]}}], 'hosts').text""")
    check("#1" in r and "khớp" in r, f"G13 History.search: tìm 'hosts' trong /etc/hosts → thấy #1")
    # G14 History.read: from vượt số tin → báo lỗi
    r = ev("""History.read({messages:[{role:'user',content:[{type:'text',text:'a'}]}]}, 9, 2)""")
    check(ev("""History.read({messages:[{role:'user',content:[{type:'text',text:'a'}]}]}, 9, 2).isError""") == True, "G14 History.read: from vượt phạm vi → isError")

    print("— Nhóm C: trí nhớ —")
    # G15 memSave dedup cùng kind+text
    r = ev("""(() => { const r=window.__newrun(); settings.memory=[]; const a=r.memSave('fact','trùng lặp này'); const b=r.memSave('fact','TRÙNG lặp này');
      return [!!a, b, settings.memory.length]; })()""")
    check(r == [True, None, 1], f"G15 memSave: dedup cùng kind+text (khác hoa/thường) ({r})")
    # G16 memSave khác kind KHÔNG dedup
    r = ev("""(() => { const r=window.__newrun(); settings.memory=[]; r.memSave('fact','abc'); r.memSave('pref','abc'); return settings.memory.length; })()""")
    check(r == 2, f"G16 memSave: cùng text khác kind → giữ cả hai ({r})")
    # G17 memSave cap 200 giữ toàn bộ pref
    r = ev("""(() => { const r=window.__newrun(); settings.memory=[];
      for(let i=0;i<150;i++) r.memSave('pref','p'+i);
      for(let i=0;i<60;i++) r.memSave('note','n'+i);
      const L=settings.memory, pref=L.filter(m=>m.kind==='pref').length, note=L.filter(m=>m.kind==='note').length;
      return [L.length, pref, note]; })()""")
    check(r == [200, 150, 50], f"G17 memSave: cap 200, giữ đủ 150 pref, note bị tỉa còn 50 ({r})")
    # G18 memSearch: khớp theo từ, bỏ từ ≤2 ký tự
    r = ev("""(() => { const r=window.__newrun(); settings.memory=[]; r.memSave('fact','máy chủ llama chạy cổng 8080');
      const hit=r.memSearch('llama cổng',5).length; const empty=r.memSearch('ở là',5).length; return [hit, empty]; })()""")
    check(r[0] == 1 and r[1] == 0, f"G18 memSearch: tìm theo từ khoá; truy vấn toàn từ ngắn → rỗng ({r})")

    print("— Nhóm D: runTool / ngữ cảnh —")
    # G19 runTool: đã dừng → từ chối; tool lạ → từ chối
    r = ev("""(async () => { const r=window.__newrun(); r.stopped=true; const a=await r.runTool({id:'1',name:'list_dir',input:{}});
      const r2=window.__newrun(); const b=await r2.runTool({id:'2',name:'khong_ton_tai',input:{}});
      return [a.is_error, /dừng/i.test(a.content||''), b.is_error, /Không có công cụ/i.test(b.content||'')]; })()""")
    check(r == [True, True, True, True], f"G19 runTool: stopped → 'đã dừng'; tool lạ → 'Không có công cụ' ({r})")
    # G20 offloadBig: tắt thì giữ nguyên; history_* luôn giữ nguyên dù dài
    r = ev("""(async () => { const r=window.__newrun(); const big='x'.repeat(9000);
      settings.offloadBig=false; const a=await r.offloadBig({name:'bash'}, {content:big, is_error:false});
      settings.offloadBig=true; const b=await r.offloadBig({name:'history_search'}, {content:big, is_error:false});
      return [a.content.length, b.content.length]; })()""")
    check(r == [9000, 9000], f"G20 offloadBig: offloadBig=false & history_* → không cắt/đẩy file ({r})")

    print("— phụ: _ctxDropped —")
    r = ev("""(() => { const r=window.__newrun(); SETTINGS.ctxDropPct=60;
      r._promptPeak=40000; r._promptLast=10000; const a=r._ctxDropped();
      r._promptLast=20000; const b=r._ctxDropped();
      r._promptPeak=20000; r._promptLast=1000; const c=r._ctxDropped(); return [a,b,c]; })()""")
    check(r == [True, False, False], f"G21 _ctxDropped: chỉ true khi đỉnh>30k và tụt quá ngưỡng ({r})")

    browser.close()
print("TẤT CẢ ĐẠT" if fails == 0 else f"CÓ {fails} LỖI")
import sys; sys.exit(1 if fails else 0)
