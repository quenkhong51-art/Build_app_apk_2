"""Probe: tự kiểm thử các giả thuyết lỗi quanh uiPrompt (H1 giá trị trả, H2 ký tự đặc biệt, H4 chồng lần gọi)."""
import json, os, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
HOME = tempfile.mkdtemp(prefix="termux-home-")
PORT = 18950
fails = 0
def check(cond, msg):
    global fails
    print(("  ✓ " if cond else "  ✗ FAIL: ") + msg, flush=True)
    if not cond: fails += 1

NATIVE = """(() => { const store = {};
window.Native = {
  storeRead(n){return n in store?store[n]:null;}, storeWrite(n,t){store[n]=t;return true;},
  storeDelete(n){delete store[n];return true;}, storeList(){return '[]';},
  storeAppend(n,t){store[n]=(store[n]||'')+t;return true;}, storeTail(n,mb){return (store[n]||'').slice(-mb);},
  linuxStatus(){return JSON.stringify({installed:false,installing:false,proot:true,home:%(home)s,storage:true});},
  rootStatus(){return JSON.stringify({rooted:false,granted:false});},
  info(){return JSON.stringify({device:'T',android:'14',sdk:34,version:'0.2.0',night:false});},
  setTheme(){}, keepAwake(){}, keepScreen(){}, toast(){}, notify(){}, copy(){}, scheduleSync(){return true;},
  pendingScheduled(){return null;}, canOverlay(){return true;}, overlay(){}, browserState(){return '{"url":"about:blank"}';},
  uiReady(){}, requestStorage(){}
};
window.confirm=()=>true; window.prompt=(a,b)=>b;
})();"""

threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", PORT), partial(SimpleHTTPRequestHandler, directory=ROOT)).serve_forever, daemon=True).start()

with sync_playwright() as p:
    try: browser = p.chromium.launch()
    except Exception: browser = p.chromium.launch(channel="chrome")
    pg = browser.new_page(viewport={"width": 392, "height": 830}, device_scale_factor=2)
    pg.add_init_script(NATIVE % {"home": json.dumps(HOME)})
    pg.goto(f"http://127.0.0.1:{PORT}/ui/index.html")
    pg.wait_for_function("typeof uiPrompt === 'function'", timeout=10000)

    print("H1 — giá trị trả về")
    # OK trả chuỗi (đã sửa input)
    r = pg.evaluate("""async () => {
      const pr = uiPrompt('x', 'cũ'); await new Promise(r=>requestAnimationFrame(r));
      document.querySelector('#cfm-in').value = 'mới'; document.querySelector('#cfm-ok').click();
      return await pr; }""")
    check(r == 'mới', f"OK → trả đúng giá trị input ('{r}')")
    pg.wait_for_timeout(220)  # chờ hiệu ứng mờ-dần (remove hoãn 160ms)
    check(pg.eval_on_selector_all(".cfm-mask", "e=>e.length") == 0, "OK → lớp phủ được gỡ khỏi DOM sau hiệu ứng")
    # Huỷ trả null
    r = pg.evaluate("""async () => { const pr=uiPrompt('x','cũ'); await new Promise(r=>requestAnimationFrame(r));
      document.querySelector('#cfm-cancel').click(); return await pr; }""")
    check(r is None, "Huỷ → trả null (guard bỏ qua, không đổi tên)")
    # Bấm nền trả null
    r = pg.evaluate("""async () => { const pr=uiPrompt('x','cũ'); await new Promise(r=>requestAnimationFrame(r));
      const m=document.querySelector('.cfm-mask'); m.dispatchEvent(new MouseEvent('click',{bubbles:true}));
      return await pr; }""")
    check(r is None, "bấm ra nền → trả null")
    # Enter trả chuỗi
    r = pg.evaluate("""async () => { const pr=uiPrompt('x',''); await new Promise(r=>requestAnimationFrame(r));
      const i=document.querySelector('#cfm-in'); i.value='qua-enter';
      i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return await pr; }""")
    check(r == 'qua-enter', f"Enter → trả giá trị ('{r}')")
    # OK với chuỗi rỗng/toàn khoảng trắng → guard phải loại (trả '' nhưng trim rỗng)
    r = pg.evaluate("""async () => { const pr=uiPrompt('x',''); await new Promise(r=>requestAnimationFrame(r));
      document.querySelector('#cfm-in').value='   '; document.querySelector('#cfm-ok').click(); return await pr; }""")
    check(r == '   ' and r.strip() == '', "OK chuỗi toàn-khoảng-trắng → guard (n.trim()) loại, không áp dụng")

    print("H2 — ký tự đặc biệt trong giá trị mặc định")
    r = pg.evaluate("""async () => { const t='a\\"b<c>&d\\'e'; const pr=uiPrompt('Đổi tên', t);
      await new Promise(r=>requestAnimationFrame(r)); const shown=document.querySelector('#cfm-in').value;
      document.querySelector('#cfm-ok').click(); const out=await pr; return {shown, out, t}; }""")
    check(r["shown"] == r["t"], f"giá trị có \" < > & ' hiển thị nguyên trong ô ({r['shown']!r})")
    check(r["out"] == r["t"], "OK → trả lại đúng chuỗi gốc (không bị cắt ở dấu nháy)")

    print("H4 — mở lần 2 khi lần 1 còn mở")
    r = pg.evaluate("""async () => {
      let r1='CHUA'; const p1 = uiPrompt('một',''); p1.then(v=>{r1=v;});
      await new Promise(r=>requestAnimationFrame(r));
      const p2 = uiPrompt('hai',''); await new Promise(r=>requestAnimationFrame(r));
      const n = document.querySelectorAll('.cfm-mask').length;
      document.querySelector('#cfm-in').value='ok2'; document.querySelector('#cfm-ok').click();
      const r2 = await p2; await new Promise(r=>setTimeout(r,30));
      return {n, r2, r1}; }""")
    check(r["n"] == 1, f"chỉ còn 1 lớp phủ trong DOM sau lần mở thứ 2 (thấy {r['n']})")
    check(r["r2"] == 'ok2', "lần mở thứ 2 resolve đúng")
    check(r["r1"] is None, f"lần mở thứ 1 bị thay thế cũng resolve (null), KHÔNG treo await (r1={r['r1']!r})")

    browser.close()
print("TẤT CẢ ĐẠT" if fails == 0 else f"CÓ {fails} LỖI")
import sys; sys.exit(1 if fails else 0)
