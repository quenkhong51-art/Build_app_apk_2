"""Probe H7/H11: sub-agent — chặn độ sâu (>=2) và clamp max_steps (3..200, mặc định theo Cài đặt)."""
import json, os, tempfile, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "src", "main", "assets")
HOME = tempfile.mkdtemp(prefix="termux-home-")
PORT = 18954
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

# Chạy spawn_agent với _depth cho trước và (tuỳ chọn) max_steps; stub start() để bắt trạng thái con.
RUN = """async (a) => {
  window.__spawned = [];
  const orig = AgentRun.prototype.start;
  AgentRun.prototype.start = async function () { window.__spawned.push({ depth: this._depth, maxSteps: this._maxSteps }); };
  try {
    settings.subAgentSteps = a.subAgentSteps;
    const run = new AgentRun(newChat(), settings, {onToolStart(){},onToolEnd(){},onTool(){},onChange(){},onStream(){},onPrompt(){},onDebug(){},onRetry(){},audit(){},chatList(){return[];}});
    run._depth = a.depth;
    const input = { task: 'việc phụ' }; if (a.max_steps !== null) input.max_steps = a.max_steps;
    const res = await run.runTool({ id:'s1', name:'spawn_agent', input });
    return { err: !!(res && res.is_error), content: String(res && res.content || ''), spawned: window.__spawned };
  } finally { AgentRun.prototype.start = orig; }
}"""

with sync_playwright() as p:
    try: browser = p.chromium.launch()
    except Exception: browser = p.chromium.launch(channel="chrome")
    pg = browser.new_page(viewport={"width": 392, "height": 830})
    pg.add_init_script(NATIVE % {"home": json.dumps(HOME)})
    pg.goto(f"http://127.0.0.1:{PORT}/ui/index.html")
    pg.wait_for_function("typeof AgentRun === 'function'", timeout=10000)
    pg.evaluate(f"window.__run = {RUN}; 0")

    print("H7 — chặn độ sâu")
    r = pg.evaluate("window.__run({depth:2, max_steps:null, subAgentSteps:50})")
    check(r["err"] and len(r["spawned"]) == 0, f"depth=2 → từ chối, KHÔNG đẻ con ({r['content'][:40]!r})")
    r = pg.evaluate("window.__run({depth:0, max_steps:null, subAgentSteps:50})")
    check(not r["err"] and len(r["spawned"]) == 1 and r["spawned"][0]["depth"] == 1, f"depth=0 → đẻ 1 con, con có depth=1 ({r['spawned']})")
    r = pg.evaluate("window.__run({depth:1, max_steps:null, subAgentSteps:50})")
    check(len(r["spawned"]) == 1 and r["spawned"][0]["depth"] == 2, f"depth=1 → con depth=2 (sát trần) ({r['spawned']})")

    print("H11 — clamp max_steps (3..200, mặc định theo Cài đặt)")
    r = pg.evaluate("window.__run({depth:0, max_steps:null, subAgentSteps:50})")
    check(r["spawned"][0]["maxSteps"] == 50, f"không truyền → lấy subAgentSteps=50 ({r['spawned'][0]['maxSteps']})")
    r = pg.evaluate("window.__run({depth:0, max_steps:1000, subAgentSteps:50})")
    check(r["spawned"][0]["maxSteps"] == 200, f"1000 → kẹp trần 200 ({r['spawned'][0]['maxSteps']})")
    r = pg.evaluate("window.__run({depth:0, max_steps:1, subAgentSteps:50})")
    check(r["spawned"][0]["maxSteps"] == 3, f"1 → kẹp sàn 3 ({r['spawned'][0]['maxSteps']})")
    r = pg.evaluate("window.__run({depth:0, max_steps:0, subAgentSteps:70})")
    check(r["spawned"][0]["maxSteps"] == 70, f"0 (falsy) → rơi về subAgentSteps=70 ({r['spawned'][0]['maxSteps']})")

    browser.close()
print("TẤT CẢ ĐẠT" if fails == 0 else f"CÓ {fails} LỖI")
import sys; sys.exit(1 if fails else 0)
