package io.octopus.mobile;

import android.os.Build;
import android.util.Log;

/**
 * Tự kiểm tra Linux tích hợp (dùng trong CI với máy ảo Android):
 *   adb shell am start -n io.octopus.mobile/.MainActivity --ez selftest true
 * Kết quả ghi ra logcat với tag OCTOPUS_SELFTEST.
 */
class SelfTest {
    static final String TAG = "OCTOPUS_SELFTEST";

    private static final java.util.concurrent.atomic.AtomicBoolean STARTED = new java.util.concurrent.atomic.AtomicBoolean();

    static void run(MainActivity act) {
        if (!STARTED.compareAndSet(false, true)) return;
        LinuxEnv env = act.linux;
        new Thread(() -> {
            int fails = 0;
            try {
                Log.i(TAG, "START abi=" + LinuxEnv.abi() + " proot=" + env.proot().exists() + " dir=" + env.nativeDir);
                if (!env.installed()) env.install((s, pct, m) -> Log.i(TAG, "PROGRESS " + pct + "% " + m));
                Log.i(TAG, "STATUS " + env.status());

                LinuxEnv.Result r = env.exec("echo hello-from-linux; cat /etc/alpine-release; uname -m; id -u; \"$OCTO_SH\" --version 2>&1 | head -1; echo \"arg1=$1\"",
                        new String[]{"xin chào"}, "/root", 60, null);
                log("basic", r);
                if (r.exitCode != 0 || !r.stdout.contains("hello-from-linux") || !r.stdout.contains("arg1=xin chào")) fails++;

                // giống công cụ bash của agent: cd, timeout, đánh dấu cwd
                String inner = "mkdir -p proj && cd proj && echo data > a.txt && ls\n__octo_rc=$?\nprintf '\\n@@OCTO_CWD@@%s\\n' \"$PWD\" >&2\nexit $__octo_rc";
                r = env.exec("cd -- \"$1\" 2>/dev/null || cd \"$HOME\"; exec timeout -k 5 \"$2\" \"$OCTO_SH\" -c \"$3\" < /dev/null",
                        new String[]{"/root", "30", inner}, "/root", 60, null);
                log("agent-bash", r);
                if (r.exitCode != 0 || !r.stdout.contains("a.txt") || !r.stderr.contains("@@OCTO_CWD@@/root/proj")) fails++;

                r = env.exec("printf '%s' \"$2\" | base64 -d > \"$1\" && cat \"$1\" && base64 \"$1\" | tr -d '\\n'", new String[]{"/root/b.txt", "eGluIGNow6BvIE9jdG9wdXMK"}, "/root", 30, null);
                log("files", r);
                if (r.exitCode != 0 || !r.stdout.contains("xin chào Octopus")) fails++;

                r = env.exec("sleep 30", new String[0], "/root", 3, null);
                log("timeout", r);
                if (!r.timedOut) fails++;

                r = env.exec("wget -q -O - https://example.com 2>&1 | head -c 300 || curl -s https://example.com | head -c 300", new String[0], "/root", 60, null);
                log("network", r);
                if (!r.stdout.contains("Example Domain")) fails++;

                r = env.exec("apk add --no-cache python3 >/dev/null 2>&1; python3 -c 'import sys; print(\"python\", sys.version.split()[0])'", new String[0], "/root", 600, null);
                log("python", r);
                if (!r.stdout.contains("python 3")) fails++;
                // mạng như Termux: ping (qua ping Android), nmap không đặc quyền, lệnh Android trong Linux, ip addr
                r = env.exec("ping -c 1 -W 3 127.0.0.1 2>&1 | tail -2; cmd package list packages 2>&1 | grep -c 'package:' | sed 's/^/pkgs=/'; getprop ro.build.version.sdk | sed 's/^/sdk=/'; ip -4 addr 2>&1 | grep -c inet | sed 's/^/inet=/'; ip route 2>&1 | head -3",
                        new String[0], "/root", 60, null);
                log("net-android", r);
                if (!r.stdout.contains("1 packets transmitted, 1 received") && !r.stdout.contains("1 received")) fails++;
                if (!r.stdout.contains("sdk=" + Build.VERSION.SDK_INT)) fails++;
                if ((r.stdout + r.stderr).contains("proot warning") || (r.stdout + r.stderr).contains("WARNING: linker")) fails++;
                r = env.exec("apk add --no-cache nmap python3 >/dev/null 2>&1; command -v nmap || exit 9; "
                        + "python3 -c 'import socket,time;s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind((\"127.0.0.1\",8099));s.listen(5);time.sleep(40)' & sleep 2; "
                        + "echo '--- mặc định (NMAP_UNPRIVILEGED=1)'; nmap -Pn -p 8099,8098 127.0.0.1 2>&1 | grep -E '8099|8098|Couldn|socket|QUITTING'; "
                        + "echo '--- nếu không có biến (chỉ để so sánh)'; env -u NMAP_UNPRIVILEGED nmap -Pn -p 8099 127.0.0.1 2>&1 | grep -E '8099|Couldn|socket|QUITTING|permitted' | head -3; kill %1 2>/dev/null; true",
                        new String[0], "/root", 600, null);
                log("nmap", r);
                String unpriv = r.stdout.contains("--- nếu") ? r.stdout.substring(0, r.stdout.indexOf("--- nếu")) : r.stdout;
                if (!unpriv.contains("8099/tcp open") || !unpriv.contains("8098/tcp closed")) fails++;
                // shell Android thật (quyền của app) + trạng thái root
                LinuxEnv.Result a = act.root.exec("echo android-sh; id; getprop ro.build.version.release; ls /system | head -3; echo \"arg=$1\"",
                        new String[]{"ok 'quote'"}, null, 30, null, null, false);
                log("android-shell", a);
                if (a.exitCode != 0 || !a.stdout.contains("android-sh") || !a.stdout.contains("arg=ok 'quote'")) fails++;
                Log.i(TAG, "ROOT " + act.root.status());
                LinuxEnv.Result t = act.root.exec("sleep 20", new String[0], null, 2, null, null, false);
                log("android-timeout", t);
                if (t.exitCode == 0) fails++;
                // trình duyệt: người dùng bấm ✕ rồi agent gọi trình duyệt lại → ngăn trình duyệt phải hiện lại
                for (int k = 0; k < 2; k++) {
                    act.main.post(() -> act.browser.closeByUser());
                    Thread.sleep(800);
                    // k=0: chưa bấm ✕ trong đoạn chat (_show=true) → hiện; k=1: đã bấm ✕ (_show=false) → chạy ngầm
                    act.browserCtl.execute("st" + k, k == 0 ? "navigate" : "read", k == 0 ? "{\"url\":\"data:text/html,<title>octo</title><h1>xin chao</h1>\"}" : "{\"_show\":false}");
                    Thread.sleep(4000);
                    final String[] st = new String[1];
                    java.util.concurrent.CountDownLatch l = new java.util.concurrent.CountDownLatch(1);
                    act.main.post(() -> { st[0] = act.browserMode + " vis=" + (act.browser.getVisibility() == android.view.View.VISIBLE) + " h=" + act.browser.getHeight(); l.countDown(); });
                    l.await(5, java.util.concurrent.TimeUnit.SECONDS);
                    Log.i(TAG, "CASE browser-reopen-" + k + " " + st[0]);
                    if (st[0] == null || (k == 0 ? !st[0].startsWith("half vis=true") || st[0].endsWith(" h=0") : !st[0].startsWith("hidden vis=false"))) fails++;
                }
                // công cụ tự tạo: AgentRun.manageTool lưu vào settings, custom tool chạy script Linux thật
                fails += customTool(act, env);
                // tải lên / tải xuống trong trình duyệt tích hợp
                fails += browserFiles(act, env);
            } catch (Throwable t) {
                Log.e(TAG, "EXCEPTION " + Log.getStackTraceString(t));
                fails++;
            }
            final int f = fails;
            // trạng thái giao diện (WebView) để kiểm tra trang đã vẽ được
            act.main.post(() -> act.ui.evaluateJavascript("(function(){try{return 'title='+document.title+' header='+!!document.querySelector('#top')+' h1='+((document.querySelector('.hello h1')||{}).innerText||'-')+' cards='+document.querySelectorAll('.card').length+' w='+innerWidth+' h='+innerHeight}catch(e){return 'ERR '+e}})()",
                    v -> {
                        Log.i(TAG, "UI " + v);
                        Log.i(TAG, "DONE " + (f == 0 ? "PASS" : "FAIL " + f));
                    }));
        }, "octopus-selftest").start();
    }

    /** Kiểm tra hợp đồng chạy của công cụ tự tạo: $1=cwd; shift; ARG_<tên>="$k" (giống customToolDefs.run trong JS). */
    private static int customTool(MainActivity act, LinuxEnv env) throws Exception {
        String prelude = "cd -- \"$1\" 2>/dev/null || cd \"$HOME\"; shift\nARG_ten=\"$1\"\nARG_lan=\"$2\"";
        String script = "for i in $(seq 1 \"$ARG_lan\"); do echo \"Xin chao $ARG_ten\"; done";
        LinuxEnv.Result r = env.exec(prelude + "\n" + script, new String[]{"/root", "Minh Tèo", "2"}, "/root", 60, null);
        log("custom-tool", r);
        int c = 0; int idx = 0;
        while ((idx = r.stdout.indexOf("Xin chao Minh Tèo", idx)) >= 0) { c++; idx++; }
        int fails = (r.exitCode == 0 && c == 2) ? 0 : 1;

        // SELF-EXTENSION: chương trình/driver tự tạo lưu ở ~/.local/bin phải nằm trên PATH và gọi được từ lệnh KHÁC
        env.exec("mkdir -p ~/.local/bin; printf '#!/bin/sh\\necho DRIVER:$1\\n' > ~/.local/bin/mydrv; chmod +x ~/.local/bin/mydrv", new String[0], "/root", 30, null);
        LinuxEnv.Result r2 = env.exec("mydrv hello", new String[0], "/root", 30, null);   // exec riêng → chỉ chạy được nếu đã trên PATH
        log("self-ext-program", r2);
        if (r2.exitCode != 0 || !r2.stdout.contains("DRIVER:hello")) fails++;
        return fails;
    }

    private static String dataUrl(String html) {
        return "data:text/html;base64," + android.util.Base64.encodeToString(html.getBytes(java.nio.charset.StandardCharsets.UTF_8), android.util.Base64.NO_WRAP);
    }

    private static int browserFiles(MainActivity act, LinuxEnv env) throws Exception {
        int fails = 0;
        BrowserController b = act.browserCtl;
        act.main.post(() -> act.applyMode("half"));
        Thread.sleep(800);
        env.exec("printf 'xin chao upload\\n' > /root/up.txt; wc -c < /root/up.txt", new String[0], "/root", 30, null);
        String p1 = "<meta name=viewport content='width=device-width'><title>t</title><body><div><input type=file id=f onchange=\"document.title='got:'+this.files[0].name+':'+this.files[0].size\"></div>"
                + "<div><button id=b style='width:200px;height:60px' onclick=\"var a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['hello blob'],{type:'text/plain'}));a.download='b.txt';document.body.appendChild(a);a.click();URL.revokeObjectURL(a.href)\">dl</button></div></body>";
        b.runSync("navigate", new org.json.JSONObject().put("url", dataUrl(p1)));
        Object up = b.runSync("upload", new org.json.JSONObject().put("selector", "#f").put("paths", new org.json.JSONArray().put("/root/up.txt")));
        Thread.sleep(600);
        String title = ((org.json.JSONObject) b.runSync("state", new org.json.JSONObject())).optString("title");
        Log.i(TAG, "CASE upload-input " + up + " title=" + title);
        if (!"got:up.txt:16".equals(title)) fails++;

        // tải xuống khi bấm link blob (log-only: fetch+revoke blob và thời điểm DownloadListener dễ lệch trên máy ảo)
        org.json.JSONObject clk = (org.json.JSONObject) b.runSync("click", new org.json.JSONObject().put("selector", "#b"));
        org.json.JSONArray dls = clk.optJSONArray("downloads");
        org.json.JSONObject d0 = dls == null || dls.length() == 0 ? new org.json.JSONObject() : dls.getJSONObject(0);
        LinuxEnv.Result r = env.exec("cat \"$1\" 2>/dev/null", new String[]{d0.optString("linux_path", "/nonexistent")}, "/root", 30, null);
        Log.i(TAG, "CASE download-blob(log) " + clk + " linux=" + r.stdout.trim());

        // tải xuống http kèm cookie — đường chính, kiểm tra chặt
        org.json.JSONObject h = (org.json.JSONObject) b.runSync("download", new org.json.JSONObject().put("url", "https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/latest-releases.yaml"));
        Log.i(TAG, "CASE download-http " + h);
        if (!"done".equals(h.optString("status")) || h.optLong("size") < 200 || !h.optString("name").endsWith(".yaml")) fails++;
        LinuxEnv.Result r2 = env.exec("wc -c < \"$1\" 2>/dev/null", new String[]{h.optString("linux_path", "/nonexistent")}, "/root", 30, null);
        log("download-http-linux", r2);
        if (r2.exitCode != 0 || r2.stdout.trim().isEmpty()) fails++;

        // tải lên qua hộp chọn file bằng chạm tổng hợp (log-only: toạ độ chạm dễ lệch trên máy ảo)
        String p2 = "<meta name=viewport content='width=device-width'><title>t2</title><body><button id=c style='width:240px;height:80px;margin:40px' onclick=\"var i=document.createElement('input');i.type='file';"
                + "i.onchange=function(){document.title='chooser:'+i.files[0].name+':'+i.files[0].size};i.click()\">Tải lên</button></body>";
        b.runSync("navigate", new org.json.JSONObject().put("url", dataUrl(p2)));
        try {
            b.runSync("upload", new org.json.JSONObject().put("selector", "#c").put("paths", new org.json.JSONArray().put("/root/up.txt")));
            Thread.sleep(800);
            Log.i(TAG, "CASE upload-chooser(log) title=" + ((org.json.JSONObject) b.runSync("state", new org.json.JSONObject())).optString("title"));
        } catch (Exception e) {
            Log.i(TAG, "CASE upload-chooser(log) " + e.getMessage());
        }
        Log.i(TAG, "CASE downloads-list " + b.runSync("downloads", new org.json.JSONObject()));

        // tải lên ẢNH: trang có 2 ô (accept=image và accept=.pdf) → phải chọn đúng ô ảnh, và nhận file nhị phân
        env.exec("printf '\\x89PNG\\r\\n\\x1a\\n' > /root/pic.png", new String[0], "/root", 30, null);
        String pimg = "<meta name=viewport content='width=device-width'><title>t</title><body>"
                + "<input type=file id=doc accept='.pdf' onchange=\"document.title='DOC'\">"
                + "<input type=file id=img accept='image/*' onchange=\"document.title='IMG:'+this.files[0].name+':'+this.files[0].size\">"
                + "</body>";
        b.runSync("navigate", new org.json.JSONObject().put("url", dataUrl(pimg)));
        Object upi = b.runSync("upload", new org.json.JSONObject().put("paths", new org.json.JSONArray().put("/root/pic.png")));  // không chỉ selector → tự khớp theo loại ảnh
        Thread.sleep(400);
        String ti = ((org.json.JSONObject) b.runSync("state", new org.json.JSONObject())).optString("title");
        Log.i(TAG, "CASE upload-image-match " + upi + " title=" + ti);
        if (!"IMG:pic.png:8".equals(ti)) fails++;

        // danh sách THẺ: đủ mọi thẻ kèm tiêu đề + url (bản cũ đọc WebView từ luồng nền → danh sách rỗng)
        b.runSync("navigate", new org.json.JSONObject().put("url", dataUrl("<title>tab-main</title><h1>main</h1>")));
        b.runSync("tab_new", new org.json.JSONObject().put("url", dataUrl("<title>tab-two</title><h1>two</h1>")));
        Thread.sleep(1500);
        org.json.JSONObject tl = (org.json.JSONObject) b.runSync("tab_list", new org.json.JSONObject());
        org.json.JSONArray tabs = tl.optJSONArray("tabs");
        String tabsStr = String.valueOf(tabs);
        Log.i(TAG, "CASE tab-list " + tabsStr);
        if (tabs == null || tabs.length() < 2 || !tabsStr.contains("tab-main") || !tabsStr.contains("tab-two") || !tabsStr.contains("\"shown\":true")) fails++;
        // đọc thẻ 1 trong khi đang làm việc ở thẻ 2 — không chuyển thẻ, số thẻ = vị trí trên thanh thẻ
        org.json.JSONObject rd1 = (org.json.JSONObject) b.runSync("read", new org.json.JSONObject().put("label", 1));
        String shownAfter = String.valueOf(((org.json.JSONObject) b.runSync("tab_list", new org.json.JSONObject())).optJSONArray("tabs"));
        Log.i(TAG, "CASE tab-read-other title=" + rd1.optString("title") + " tab=" + rd1.optInt("tab") + " after=" + shownAfter);
        if (!"tab-main".equals(rd1.optString("title")) || !String.valueOf(rd1.optString("text")).contains("main")) fails++;
        if (tabs != null && tabs.length() >= 2 && (tabs.getJSONObject(0).optInt("label") != 1 || tabs.getJSONObject(1).optInt("label") != 2)) fails++;
        try { int last = tabs.getJSONObject(tabs.length() - 1).optInt("label"); b.runSync("tab_close", new org.json.JSONObject().put("label", last)); } catch (Exception e) { Log.i(TAG, "CASE tab-close(log) " + e.getMessage()); }

        // gõ vào ô contenteditable (giống composer Facebook/Lexical: bỏ qua textContent, chỉ nghe beforeinput/input)
        String p3 = "<meta name=viewport content='width=device-width'><title>t3</title><body>"
                + "<div id=ed contenteditable=true style='min-height:80px;border:1px solid #ccc' "
                + "oninput=\"document.title='ed:'+ed.textContent.length\">Bạn đang nghĩ gì?</div>"
                + "<script>var ed=document.getElementById('ed');ed.addEventListener('focus',function(){if(ed.textContent==='Bạn đang nghĩ gì?')ed.textContent=''})</script></body>";
        b.runSync("navigate", new org.json.JSONObject().put("url", dataUrl(p3)));
        Object ty = b.runSync("type", new org.json.JSONObject().put("selector", "#ed").put("text", "Xin chào Octopus 123"));
        Thread.sleep(300);
        String t3 = ((org.json.JSONObject) b.runSync("state", new org.json.JSONObject())).optString("title");
        Object edText = b.runSync("eval", new org.json.JSONObject().put("script", "document.getElementById('ed').textContent"));
        Log.i(TAG, "CASE type-contenteditable " + ty + " title=" + t3 + " text=" + edText);
        if (!"Xin chào Octopus 123".equals(String.valueOf(edText)) || !t3.startsWith("ed:")) fails++;
        return fails;
    }

    private static void log(String name, LinuxEnv.Result r) {
        Log.i(TAG, "CASE " + name + " exit=" + r.exitCode + " timedOut=" + r.timedOut);
        for (String line : (r.stdout + "\n--stderr--\n" + r.stderr).split("\n")) Log.i(TAG, "  | " + line);
    }
}
