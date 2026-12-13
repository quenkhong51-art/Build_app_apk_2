"""Probe điều khiển điện thoại (Trợ năng + MediaProjection): gating danh mục & thực thi, dispatch, prompt."""
import json, os, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
HOME = tempfile.mkdtemp(prefix="termux-home-")
PORT = 18956
fails = 0
def check(cond, msg):
    global fails
    print(("  ✓ " if cond else "  ✗ FAIL: ") + msg, flush=True)
    if not cond: fails += 1

NATIVE = """(() => { const store={};
window.__a11y = { on:false, calls:[], tree:{w:1080,h:2400,nodes:[{i:0,click:true,cls:'Button',text:'Đăng nhập',b:[40,100,300,180]},{i:1,edit:true,cls:'EditText',text:'',b:[40,220,1040,300]}]} };
window.__cap = { ok:true };
window.Native = {
  storeRead(n){return n in store?store[n]:null;}, storeWrite(n,t){store[n]=t;return true;},
  storeDelete(n){delete store[n];return true;}, storeList(){return '[]';},
  storeAppend(n,t){store[n]=(store[n]||'')+t;return true;}, storeTail(n,mb){return (store[n]||'').slice(-mb);},
  linuxStatus(){return JSON.stringify({installed:false,proot:true,home:%(home)s,storage:true});},
  rootStatus(){return JSON.stringify({rooted:false,granted:false});},
  info(){return JSON.stringify({device:'T',android:'14',sdk:34,version:'0.2.0',night:false});},
  setTheme(){},keepAwake(){},keepScreen(){},toast(){},notify(){},copy(){},scheduleSync(){return true;},
  pendingScheduled(){return null;},canOverlay(){return true;},overlay(){},browserState(){return '{"url":"about:blank"}';},
  uiReady(){},requestStorage(){},
  a11yOn(){return window.__a11y.on;}, a11yOpen(){window.__a11y.calls.push('open');},
  a11yDump(max){return JSON.stringify(window.__a11y.tree);},
  a11yTap(x,y){window.__a11y.calls.push('tap:'+x+','+y); return true;},
  a11ySwipe(a,b,c,d,e){window.__a11y.calls.push('swipe'); return true;},
  a11yText(s,ap){window.__a11y.calls.push('text:'+s+'/'+ap); return true;},
  a11yGlobal(a){window.__a11y.calls.push('global:'+a); return true;},
  capStatus(){return !!window.__cap.perm;}, capRevoke(){window.__cap.perm=false;},
  capRequest(id){window.__cap.perm=true; setTimeout(()=>__native.capPerm(id,{ok:true}),10);},
  capShot(id,pct){setTimeout(()=>__native.cap(id, window.__cap.ok?{ok:true,image:'/9j/FAKEJPEG',w:648,h:1440}:{ok:false,error:'x'}),10);}
};
window.confirm=()=>true; window.prompt=(a,b)=>b;
})();"""

threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", PORT), partial(SimpleHTTPRequestHandler, directory=ROOT)).serve_forever, daemon=True).start()

NEWRUN = """() => new AgentRun(newChat(), settings, {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){},saveSettings(){},audit(){},chatList(){return[];}})"""
CALL = """async (a) => { const r = window.__newrun(); const res = await r.runTool({id:'t', name:a.name, input:a.input||{}});
  return { err:!!(res&&res.is_error), content: Array.isArray(res.content)? '[img]'+ (res.content[0]&&res.content[0].text||'') : String(res&&res.content||''),
           img: Array.isArray(res.content) && res.content.some(b=>b.type==='image') }; }"""

with sync_playwright() as p:
    try: browser = p.chromium.launch()
    except Exception: browser = p.chromium.launch(channel="chrome")
    pg = browser.new_page(viewport={"width": 392, "height": 830})
    pg.add_init_script(NATIVE % {"home": json.dumps(HOME)})
    pg.goto(f"http://127.0.0.1:{PORT}/ui/index.html")
    pg.wait_for_function("typeof AgentRun === 'function'", timeout=10000)
    pg.evaluate(f"window.__newrun = {NEWRUN}; 0")
    pg.evaluate(f"window.__call = {CALL}; 0")
    names = lambda: pg.evaluate("allTools(settings).map(t=>t.name)")

    print("S1 — gating danh mục theo Cài đặt")
    pg.evaluate("settings.a11yControl=false; settings.screenCap=false; saveSettings();")
    n = names(); check(not any(x in n for x in ['screen_read','screen_tap','screen_shot']), "cả hai TẮT → không có tool điều khiển")
    pg.evaluate("settings.a11yControl=true; settings.screenCap=false; saveSettings();")
    n = names(); check(all(x in n for x in ['screen_read','screen_tap','screen_swipe','screen_input','screen_key']) and 'screen_shot' not in n, "chỉ Trợ năng BẬT → có 5 tool a11y, không có screen_shot")
    pg.evaluate("settings.a11yControl=false; settings.screenCap=true; saveSettings();")
    n = names(); check('screen_shot' in n and 'screen_tap' not in n, "chỉ Chụp màn hình BẬT → chỉ có screen_shot")

    print("S2 — gating LỚP THỰC THI (model tự phát lệnh khi setting tắt)")
    pg.evaluate("settings.a11yControl=false; settings.screenCap=false; saveSettings(); window.__a11y.calls=[];")
    r = pg.evaluate(CALL, {"name": "screen_tap", "input": {"x": 100, "y": 100}})
    r2 = pg.evaluate(CALL, {"name": "screen_shot", "input": {}})
    calls = pg.evaluate("window.__a11y.calls")
    check(r["err"] and r2["err"] and calls == [], f"TẮT → screen_tap & screen_shot bị từ chối, không gọi Host ({calls})")

    print("S3 — Trợ năng BẬT nhưng dịch vụ hệ thống CHƯA bật")
    pg.evaluate("settings.a11yControl=true; saveSettings(); window.__a11y.on=false; window.__a11y.calls=[];")
    r = pg.evaluate(CALL, {"name": "screen_read", "input": {}})
    check(r["err"] and ("Trợ năng" in r["content"]), f"dịch vụ chưa bật → báo lỗi hướng dẫn, không crash ({r['content'][:40]!r})")

    print("S4 — Trợ năng BẬT + dịch vụ ON → đọc & thao tác")
    pg.evaluate("window.__a11y.on=true; window.__a11y.calls=[];")
    r = pg.evaluate(CALL, {"name": "screen_read", "input": {}})
    check(not r["err"] and "Đăng nhập" in r["content"] and "1080" in r["content"], "screen_read → liệt kê phần tử + kích thước màn hình")
    r = pg.evaluate(CALL, {"name": "screen_tap", "input": {"x": 170, "y": 140}})
    calls = pg.evaluate("window.__a11y.calls")
    check(not r["err"] and "tap:170,140" in calls, f"screen_tap → gọi Host.a11yTap đúng toạ độ ({calls})")
    r = pg.evaluate(CALL, {"name": "screen_key", "input": {"button": "home"}})
    check(not r["err"] and "global:home" in pg.evaluate("window.__a11y.calls"), "screen_key home → global:home")

    print("S5 — Chụp màn hình (model có thị giác)")
    pg.evaluate("settings.screenCap=true; saveSettings(); window.__cap.perm=true; window.__cap.ok=true;")
    r = pg.evaluate(CALL, {"name": "screen_shot", "input": {}})
    check(not r["err"] and r["img"], f"screen_shot → trả block ảnh cho model ({r['content'][:30]!r})")

    print("S6 — systemPrompt có ghi chú khi bật / không khi tắt")
    pg.evaluate("settings.a11yControl=true; settings.screenCap=true; saveSettings();")
    sp = pg.evaluate("(()=>{ try { return systemPrompt(newChat(), settings); } catch(e){ return 'ERR:'+e; } })()")
    check("ĐIỀU KHIỂN ĐIỆN THOẠI" in sp or "PHONE CONTROL" in sp, "BẬT → systemPrompt có ghi chú điều khiển điện thoại")
    pg.evaluate("settings.a11yControl=false; settings.screenCap=false; saveSettings();")
    sp2 = pg.evaluate("(()=>{ try { return systemPrompt(newChat(), settings); } catch(e){ return 'ERR:'+e; } })()")
    check("ĐIỀU KHIỂN ĐIỆN THOẠI" not in sp2 and "PHONE CONTROL" not in sp2, "TẮT → không có ghi chú (không rò vào prompt)")

    browser.close()
print("TẤT CẢ ĐẠT" if fails == 0 else f"CÓ {fails} LỖI")
import sys; sys.exit(1 if fails else 0)
