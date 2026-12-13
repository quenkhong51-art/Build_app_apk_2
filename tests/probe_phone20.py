"""20 giả thuyết lỗi cho tính năng ĐIỀU KHIỂN ĐIỆN THOẠI (Trợ năng + Chụp màn hình phụ trợ)."""
import json, os, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
HOME = tempfile.mkdtemp(prefix="termux-home-")
PORT = 18960
fails = 0
def check(cond, msg):
    global fails
    print(("  ✓ " if cond else "  ✗ FAIL: ") + msg, flush=True)
    if not cond: fails += 1

NATIVE = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "probe_screen.py")).read().split('NATIVE = """')[1].split('"""')[0]
threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", PORT), partial(SimpleHTTPRequestHandler, directory=ROOT)).serve_forever, daemon=True).start()

NEWRUN = """() => new AgentRun(newChat(), settings, {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){},saveSettings(){},audit(){},chatList(){return[];}})"""
CALL = """async (a) => { const r = window.__newrun(); const res = await r.runTool({id:'t', name:a.name, input:a.input||{}});
  return { err:!!(res&&res.is_error), content: Array.isArray(res.content)? ('[img]'+(res.content[0]&&res.content[0].text||'')) : String(res&&res.content||''),
           img: Array.isArray(res.content) && res.content.some(b=>b.type==='image') }; }"""

with sync_playwright() as p:
    try: browser = p.chromium.launch()
    except Exception: browser = p.chromium.launch(channel="chrome")
    pg = browser.new_page(viewport={"width": 392, "height": 830})
    pg.add_init_script(NATIVE % {"home": json.dumps(HOME)})
    pg.goto(f"http://127.0.0.1:{PORT}/ui/index.html")
    pg.wait_for_function("typeof AgentRun === 'function' && typeof openSettings === 'function'", timeout=10000)
    pg.evaluate(f"window.__newrun = {NEWRUN}; 0")
    ev = pg.evaluate
    names = lambda: ev("allTools(settings).map(t=>t.name)")
    vis = lambda i: ev(f"(()=>{{const e=document.getElementById('{i}'); return e? getComputedStyle(e).display!=='none':'MISSING';}})()")
    def confirm():
        pg.wait_for_timeout(120)
        if ev("!!document.querySelector('#cfm-ok')"): ev("document.querySelector('#cfm-ok').click()")
        pg.wait_for_timeout(180)

    print("— A. Cài đặt: mục con phụ trợ —")
    check(ev("DEFAULTS.a11yControl===false && DEFAULTS.screenCap===false"), "P1 mặc định cả hai TẮT")
    ev("window.__a11y.on=true; settings.a11yControl=false; settings.screenCap=false; saveSettings(); openSettings('phone')"); pg.wait_for_timeout(250)
    check(vis('row-screencap') == False, "P2 Trợ năng TẮT → hàng chụp màn hình bị ẩn")
    check(ev("document.getElementById('row-screencap').textContent").find("phụ trợ") >= 0, "P3 nhãn ghi rõ 'phụ trợ'")
    ev("document.getElementById('s-a11y').click()"); confirm()
    check(vis('row-screencap') == True, "P4 Trợ năng BẬT → hiện hàng chụp màn hình (mục con)")
    ev("document.getElementById('s-screencap').click()"); pg.wait_for_timeout(200)
    on1 = ev("settings.screenCap")
    ev("document.getElementById('s-a11y').click()"); pg.wait_for_timeout(200)   # tắt cha
    check(on1 == True and ev("settings.screenCap") == False and vis('row-screencap') == False, "P5 tắt Trợ năng → chụp màn hình tắt theo + ẩn")
    # click chụp màn hình khi cha đang tắt → bị từ chối
    ev("settings.a11yControl=false; settings.screenCap=false; saveSettings(); openSettings('phone')"); pg.wait_for_timeout(200)
    ev("const e=document.getElementById('s-screencap'); if(e){e.style.display=''; e.click();}"); pg.wait_for_timeout(150)
    check(ev("settings.screenCap") == False, "P6 bật chụp màn hình khi Trợ năng tắt → bị chặn")
    # class 'on' phản ánh a11y && screenCap (trạng thái cũ screenCap=true, a11y=false)
    cls = ev("(()=>{ settings.a11yControl=false; settings.screenCap=true; saveSettings(); openSettings('phone'); const e=document.getElementById('s-screencap'); return e? e.classList.contains('on'):'MISSING'; })()")
    check(cls == False, "P7 trạng thái cũ screenCap=true nhưng cha tắt → toggle KHÔNG hiện 'on'")

    print("— B. Gating danh mục —")
    check(ev("(()=>{settings.a11yControl=false;settings.screenCap=false;return allTools(settings).filter(t=>t.name.startsWith('screen_')).length;})()") == 0, "P8 cả hai TẮT → 0 tool screen_*")
    n = ev("(()=>{settings.a11yControl=true;settings.screenCap=false;return allTools(settings).map(t=>t.name);})()")
    check(all(x in n for x in ['screen_read','screen_tap','screen_swipe','screen_input','screen_key']) and 'screen_shot' not in n, "P9 chỉ Trợ năng → 5 tool a11y, không screen_shot")
    n = ev("(()=>{settings.a11yControl=true;settings.screenCap=true;return allTools(settings).map(t=>t.name);})()")
    check('screen_shot' in n, "P10 cả hai BẬT → có screen_shot")
    n = ev("(()=>{settings.a11yControl=false;settings.screenCap=true;return allTools(settings).map(t=>t.name);})()")
    check('screen_shot' not in n, "P11 STALE (screenCap=true, a11y=false) → screen_shot KHÔNG hiện (cần cả hai)")

    print("— C. Gating lớp thực thi —")
    ev("settings.a11yControl=false; settings.screenCap=false; window.__a11y.calls=[];")
    res = {nm: ev(CALL, {"name": nm, "input": {"x": 1, "y": 1}}) for nm in ['screen_read', 'screen_tap', 'screen_swipe', 'screen_input', 'screen_key']}
    check(all(r["err"] for r in res.values()) and ev("window.__a11y.calls") == [], "P12 a11y TẮT → mọi tool a11y bị từ chối, không gọi Host")
    r = ev(CALL, {"name": "screen_shot", "input": {}})
    check(r["err"], "P13 screenCap TẮT → screen_shot bị từ chối")
    r = ev("(async()=>{settings.a11yControl=false;settings.screenCap=true; const run=window.__newrun(); const res=await run.runTool({id:'z',name:'screen_shot',input:{}}); return res.is_error;})()")
    check(r == True, "P14 STALE screenCap=true a11y=false → screen_shot bị từ chối ở runTool")

    print("— D. Hành vi tool Trợ năng —")
    ev("settings.a11yControl=true; settings.screenCap=true; saveSettings(); window.__a11y.on=false; window.__a11y.calls=[];")
    r = ev(CALL, {"name": "screen_read", "input": {}})
    check(r["err"] and "Trợ năng" in r["content"], "P15 dịch vụ hệ thống chưa bật → báo lỗi hướng dẫn")
    ev("window.__a11y.on=true;")
    r = ev(CALL, {"name": "screen_read", "input": {}})
    check(not r["err"] and "1080" in r["content"] and "Đăng nhập" in r["content"], "P16 đọc màn hình → kích thước + phần tử")
    r = ev(CALL, {"name": "screen_tap", "input": {"x": 169.6, "y": 140.4}})
    check("tap:170,140" in ev("window.__a11y.calls"), "P17 screen_tap → làm tròn toạ độ đúng (170,140)")
    r = ev(CALL, {"name": "screen_tap", "input": {"y": 5}})
    check(r["err"], "P18 screen_tap thiếu x → báo lỗi")
    ev("window.__a11y.calls=[]")
    r = ev(CALL, {"name": "screen_swipe", "input": {"x1": 1, "y1": 2, "x2": 3, "y2": 4}})
    check(not r["err"] and "swipe" in ev("window.__a11y.calls"), "P19 screen_swipe không truyền duration → vẫn chạy (mặc định 300)")
    ev("window.__a11y.calls=[]")
    r = ev(CALL, {"name": "screen_input", "input": {"text": "xin chào", "append": True}})
    check("text:xin chào/true" in ev("window.__a11y.calls"), "P20 screen_input → truyền text + append đúng")
    ev("window.__a11y.calls=[]")
    ev(CALL, {"name": "screen_key", "input": {"button": "home"}}); ev(CALL, {"name": "screen_key", "input": {}})
    calls = ev("window.__a11y.calls")
    check("global:home" in calls and "global:back" in calls, "P21 screen_key: home→home, thiếu→back")

    print("— E. Chụp màn hình —")
    ev("window.__cap.perm=true; window.__cap.ok=true;")
    r = ev(CALL, {"name": "screen_shot", "input": {}})
    check(not r["err"] and r["img"], "P22 model thị giác + quyền → trả block ảnh")
    r = ev("(async()=>{ const c=newChat(); c._noImg=true; const run=new AgentRun(c, settings, {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){},saveSettings(){},audit(){},chatList(){return[];}}); const res=await run.runTool({id:'b',name:'screen_shot',input:{}}); return {err:res.is_error, c:String(res.content||'')}; })()")
    check(r["err"] and "thị giác" in r["c"], "P23 model KHÔNG thị giác → báo dùng screen_read, không trả ảnh")
    ev("window.__cap.ok=false;")
    r = ev(CALL, {"name": "screen_shot", "input": {}})
    check(r["err"] and "thất bại" in r["content"], "P24 capShot ok:false → lỗi được surface")

    print("— F. Prompt —")
    sp = lambda: ev("(()=>{ try { return systemPrompt(newChat(), settings); } catch(e){ return 'ERR'; } })()")
    ev("settings.a11yControl=true; settings.screenCap=false; saveSettings();")
    s1 = sp()
    check(("screen_read" in s1) and ("screen_shot" not in s1), "P25 chỉ Trợ năng → prompt nhắc screen_read, không nhắc screen_shot")
    ev("settings.a11yControl=true; settings.screenCap=true; saveSettings();")
    check("screen_shot" in sp(), "P26 cả hai → prompt nhắc screen_shot")

    browser.close()
print("TẤT CẢ ĐẠT" if fails == 0 else f"CÓ {fails} LỖI")
import sys; sys.exit(1 if fails else 0)
