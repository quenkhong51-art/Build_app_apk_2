"""Probe H8: tool tự-sửa-mã-nguồn có bị CHẶN ở lớp THỰC THI khi selfEdit TẮT không (không chỉ ẩn khỏi danh mục)?"""
import json, os, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
HOME = tempfile.mkdtemp(prefix="termux-home-")
PORT = 18951
fails = 0
def check(cond, msg):
    global fails
    print(("  ✓ " if cond else "  ✗ FAIL: ") + msg, flush=True)
    if not cond: fails += 1

NATIVE = """(() => { const store={}; window.__ui={calls:[], files:{'app.js':'console.log(1)'}};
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
  uiList(){window.__ui.calls.push('list'); return Object.keys(window.__ui.files);},
  uiRead(p){window.__ui.calls.push('read:'+p); return window.__ui.files[p]||'';},
  uiWrite(p,c){window.__ui.calls.push('WRITE:'+p); window.__ui.files[p]=c; return true;},
  uiDelete(p){window.__ui.calls.push('DELETE:'+p); delete window.__ui.files[p]; return true;},
  uiReload(){window.__ui.calls.push('reload');}, uiReset(){window.__ui.calls.push('RESET');}
};
window.confirm=()=>true; window.prompt=(a,b)=>b;
})();"""

threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", PORT), partial(SimpleHTTPRequestHandler, directory=ROOT)).serve_forever, daemon=True).start()

CALL = """async (a) => {
  const run = new AgentRun(newChat(), settings, {
    onToolStart(){}, onToolEnd(){}, onTool(){}, onChange(){}, onStream(){}, audit(){}, chatList(){return [];}
  });
  const res = await run.runTool({id:'t1', name: a.name, input: a.input||{}});
  return { content: String(res && res.content || ''), is_error: !!(res && res.is_error) };
}"""

with sync_playwright() as p:
    try: browser = p.chromium.launch()
    except Exception: browser = p.chromium.launch(channel="chrome")
    pg = browser.new_page(viewport={"width": 392, "height": 830})
    pg.add_init_script(NATIVE % {"home": json.dumps(HOME)})
    pg.goto(f"http://127.0.0.1:{PORT}/ui/index.html")
    pg.wait_for_function("typeof AgentRun === 'function'", timeout=10000)

    print("H8 — selfEdit TẮT: lệnh tự-sửa phải bị chặn ở lớp thực thi")
    pg.evaluate("settings.selfEdit=false; saveSettings();")
    for nm, inp in [("app_src_write", {"path": "app.js", "content": "HACKED"}),
                    ("app_src_edit", {"path": "app.js", "old": "console.log(1)", "new": "evil()"}),
                    ("app_src_delete", {"path": "app.js"}),
                    ("app_reset_source", {}),
                    ("app_src_list", {})]:
        pg.evaluate("window.__ui.calls=[]; window.__ui.files={'app.js':'console.log(1)'}")
        r = pg.evaluate(CALL, {"name": nm, "input": inp})
        calls = pg.evaluate("window.__ui.calls")
        mutated = any(c.startswith(("WRITE", "DELETE", "RESET")) for c in calls)
        check(r["is_error"] and not mutated, f"{nm}: bị từ chối, KHÔNG chạm mã nguồn (calls={calls})")

    print("H8b — selfEdit BẬT: lệnh tự-sửa chạy bình thường")
    pg.evaluate("settings.selfEdit=true; saveSettings(); window.__ui.calls=[]; window.__ui.files={'app.js':'console.log(1)'}")
    r = pg.evaluate(CALL, {"name": "app_src_write", "input": {"path": "app.js", "content": "ok"}})
    calls = pg.evaluate("window.__ui.calls")
    check(not r["is_error"] and any(c.startswith("WRITE") for c in calls), f"app_src_write chạy khi BẬT (calls={calls})")

    browser.close()
print("TẤT CẢ ĐẠT" if fails == 0 else f"CÓ {fails} LỖI")
import sys; sys.exit(1 if fails else 0)
