"""Probe H9: bộ hẹn giờ (app-open only) — mỗi lịch fire ĐÚNG số lần, không lặp vô hạn trong cùng kỳ."""
import json, os, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
HOME = tempfile.mkdtemp(prefix="termux-home-")
PORT = 18953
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

with sync_playwright() as p:
    try: browser = p.chromium.launch()
    except Exception: browser = p.chromium.launch(channel="chrome")
    pg = browser.new_page(viewport={"width": 392, "height": 830})
    pg.add_init_script(NATIVE % {"home": json.dumps(HOME)})
    pg.goto(f"http://127.0.0.1:{PORT}/ui/index.html")
    pg.wait_for_function("typeof schedDue === 'function'", timeout=10000)
    # Mô phỏng ĐÚNG các thay đổi trạng thái của fireSchedule (chống lặp), không gọi runAgent/DOM.
    SIM = """(s) => {
      const SESS = (typeof _schedSession!=='undefined') ? _schedSession : 0;
      let fires = 0;
      for (let tick = 0; tick < 4; tick++) {           // tick nhiều lần như scheduler 30s
        if (schedDue(s, Date.now())) {
          fires++;
          // bản sao logic fireSchedule (phần cập nhật trạng thái)
          s.lastRun = Date.now(); s._session = SESS; s._day = new Date().toDateString();
          if (s.kind === 'once') s.enabled = false;
        }
      }
      return { fires, enabled: s.enabled };
    }"""
    pg.evaluate(f"window.__sim = {SIM}; 0")

    print("H9a — interval quá hạn → fire 1 lần, các tick kế chưa tới hạn → không lặp")
    r = pg.evaluate("window.__sim({id:'iv', kind:'interval', everyMin:10, enabled:true, lastRun: Date.now()-11*60000})")
    check(r["fires"] == 1, f"interval: fire đúng 1 lần qua 4 tick ({r})")

    print("H9b — once → fire 1 lần rồi tự tắt")
    r = pg.evaluate("window.__sim({id:'on1', kind:'once', at: Date.now()-1000, enabled:true})")
    check(r["fires"] == 1 and r["enabled"] == False, f"once: fire 1 lần + enabled=false ({r})")

    print("H9c — daily đúng phút → fire 1 lần/ngày dù nhiều tick")
    r = pg.evaluate("""(() => { const n=new Date(); const hh=String(n.getHours()).padStart(2,'0')+':'+String(n.getMinutes()).padStart(2,'0');
      return window.__sim({id:'dl', kind:'daily', hhmm:hh, enabled:true}); })()""")
    check(r["fires"] == 1, f"daily: fire đúng 1 lần ({r})")

    print("H9d — open → fire 1 lần/phiên")
    r = pg.evaluate("window.__sim({id:'op', kind:'open', enabled:true})")
    check(r["fires"] == 1, f"open: fire đúng 1 lần/phiên ({r})")

    print("H9e — lịch TẮT không bao giờ fire")
    r = pg.evaluate("window.__sim({id:'off', kind:'interval', everyMin:1, enabled:false, lastRun:0})")
    check(r["fires"] == 0, f"tắt: không fire ({r})")

    print("H9f — daily lỡ phút (mở app trễ 1 phút) → KHÔNG fire (giới hạn cố ý của app-open-only)")
    r = pg.evaluate("""(() => { const n=new Date(Date.now()-60000); const hh=String(n.getHours()).padStart(2,'0')+':'+String(n.getMinutes()).padStart(2,'0');
      return window.__sim({id:'miss', kind:'daily', hhmm:hh, enabled:true}); })()""")
    check(r["fires"] == 0, f"daily lỡ phút không chạy bù — ghi nhận là hành vi thiết kế ({r})")

    browser.close()
print("TẤT CẢ ĐẠT" if fails == 0 else f"CÓ {fails} LỖI")
import sys; sys.exit(1 if fails else 0)
