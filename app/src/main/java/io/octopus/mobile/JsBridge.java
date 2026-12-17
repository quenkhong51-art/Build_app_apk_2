package io.octopus.mobile;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

/** window.Native — API gốc cho giao diện và agent (chạy trên luồng JavaBridge). */
class JsBridge {
    private final MainActivity act;
    private final java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newCachedThreadPool();

    JsBridge(MainActivity a) {
        act = a;
    }

    // ── Mã nguồn UI của app (bản sao ghi được trong filesDir/ui) — cho tính năng agent tự sửa app ──
    private java.io.File uiFile(String p) {
        String name = new java.io.File(p == null ? "" : p).getName();   // chỉ cho phép tên tệp, chặn ../
        return new java.io.File(new java.io.File(act.getFilesDir(), "ui"), name);
    }
    @JavascriptInterface public void uiReady() { act.uiReady = true; }
    @JavascriptInterface public String uiDir() { return new java.io.File(act.getFilesDir(), "ui").getAbsolutePath(); }
    @JavascriptInterface public String uiList() {
        try {
            java.io.File dir = new java.io.File(act.getFilesDir(), "ui");
            org.json.JSONArray a = new org.json.JSONArray();
            java.io.File[] fs = dir.listFiles();
            if (fs != null) for (java.io.File f : fs) if (f.isFile() && !f.getName().startsWith(".")) a.put(f.getName());
            return a.toString();
        } catch (Exception e) { return "[]"; }
    }
    @JavascriptInterface public String uiRead(String p) {
        try { return act.readFileStr(uiFile(p)); } catch (Exception e) { throw new RuntimeException("Không đọc được " + p + ": " + e.getMessage()); }
    }
    @JavascriptInterface public String uiWrite(String p, String content) {
        try { act.writeFileStr(uiFile(p), content == null ? "" : content); return "ok"; } catch (Exception e) { throw new RuntimeException("Không ghi được " + p + ": " + e.getMessage()); }
    }
    @JavascriptInterface public String uiDelete(String p) {
        try { java.io.File f = uiFile(p); boolean ok = f.delete(); return ok ? "ok" : "không xoá được"; } catch (Exception e) { throw new RuntimeException(e.getMessage()); }
    }
    @JavascriptInterface public void uiReload() { act.main.post(() -> act.ui.loadUrl(act.uiIndexUrl())); }
    @JavascriptInterface public void uiReset() { act.main.post(() -> { act.restoreUiSource(); act.ui.loadUrl(act.uiIndexUrl()); }); }

    // ── HTTP ────────────────────────────────────────────────────────────
    @JavascriptInterface
    public void http(String id, String method, String url, String headersJson, String body) {
        act.http.request(id, method, url, headersJson, body, false);
    }

    @JavascriptInterface
    public void httpStream(String id, String method, String url, String headersJson, String body) {
        act.http.request(id, method, url, headersJson, body, true);
    }

    @JavascriptInterface
    public void httpCancel(String id) {
        act.http.cancel(id);
    }

    // ── Linux tích hợp ──────────────────────────────────────────────────
    @JavascriptInterface
    public String linuxStatus() {
        return act.linux.status().toString();
    }

    @JavascriptInterface
    public void linuxInstall() {
        if (act.linux.installing) return;
        new Thread(() -> {
            JSONObject done = new JSONObject();
            try {
                act.linux.install((stage, pct, msg) -> {
                    JSONObject o = new JSONObject();
                    try {
                        o.put("stage", stage);
                        o.put("pct", pct);
                        o.put("msg", msg);
                    } catch (Exception ignored) {
                    }
                    act.js("window.__linuxProgress&&__linuxProgress(" + o + ")");
                });
                done.put("ok", true);
            } catch (Exception e) {
                try {
                    done.put("ok", false);
                    done.put("error", e.getMessage() == null ? e.toString() : e.getMessage());
                } catch (Exception ignored) {
                }
            }
            act.js("window.__linuxDone&&__linuxDone(" + done + ")");
        }, "linux-install").start();
    }

    /** Chạy script (sh/bash -c) trong Linux với $1.. = args. Kết quả: __native.exec(id, {stdout,stderr,exitCode,...}). */
    @JavascriptInterface
    public void linuxExec(String id, String script, String argsJson, String cwd, int timeoutSec, String stdin) {
        pool.execute(() -> {
            String[] args;
            try {
                JSONArray a = new JSONArray(argsJson == null || argsJson.isEmpty() ? "[]" : argsJson);
                args = new String[a.length()];
                for (int i = 0; i < args.length; i++) args[i] = a.getString(i);
            } catch (Exception e) {
                args = new String[0];
            }
            LinuxEnv.Result r = act.linux.exec(script, args, cwd, timeoutSec, id, stdin);
            act.js("__native.exec(" + JSONObject.quote(id) + "," + r.json() + ")");
        });
    }

    @JavascriptInterface
    public void linuxCancel(String id) {
        ProcRunner.cancel(id);
    }

    @JavascriptInterface
    public void linuxReset() {
        pool.execute(() -> {
            act.linux.reset();
            act.js("window.__resumed&&__resumed()");
        });
    }

    // ── shell Android / root ────────────────────────────────────────────
    @JavascriptInterface
    public String rootStatus() {
        return act.root.status().toString();
    }

    /** Xin quyền root (hiện hộp thoại của Magisk/KernelSU). Kết quả: __native.root(id, {ok,error,output}). */
    @JavascriptInterface
    public void rootRequest(String id) {
        pool.execute(() -> act.js("__native.root(" + JSONObject.quote(id) + "," + act.root.request() + ")"));
    }

    @JavascriptInterface
    public void rootRevoke() {
        act.root.revoke();
    }

    /** Chạy lệnh trong shell Android thật (root=true: qua su). Kết quả: __native.exec(id, …). */
    @JavascriptInterface
    public void androidExec(String id, String script, String argsJson, String cwd, int timeoutSec, String stdin, boolean root) {
        pool.execute(() -> {
            String[] args;
            try {
                JSONArray a = new JSONArray(argsJson == null || argsJson.isEmpty() ? "[]" : argsJson);
                args = new String[a.length()];
                for (int i = 0; i < args.length; i++) args[i] = a.getString(i);
            } catch (Exception e) {
                args = new String[0];
            }
            LinuxEnv.Result r = act.root.exec(script, args, cwd, timeoutSec, id, stdin, root);
            act.js("__native.exec(" + JSONObject.quote(id) + "," + r.json() + ")");
        });
    }

    @JavascriptInterface
    public void keepScreen(boolean on) {
        act.setScreenAlways(on);
    }

    @JavascriptInterface
    public void requestStorage() {
        act.requestStorage();
    }

    // ── trình duyệt ─────────────────────────────────────────────────────
    @JavascriptInterface
    public void browserCmd(String id, String cmd, String argsJson) {
        act.browserCtl.execute(id, cmd, argsJson);
    }

    @JavascriptInterface
    public void browser(String mode) {
        act.setBrowserMode(mode);
    }

    @JavascriptInterface
    public void browserOpen(String url) {
        act.openInBrowser(url);
    }

    @JavascriptInterface
    public String browserState() {
        JSONObject o = new JSONObject();
        try {
            boolean locked = act.browser.agentBlocked();
            o.put("url", locked ? "(thẻ đã khoá)" : act.browser.curUrl);
            o.put("title", locked ? "(thẻ đã khoá)" : act.browser.curTitle);
            o.put("mode", act.browserMode);
            o.put("locked", locked);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    // ── lưu trữ ─────────────────────────────────────────────────────────
    @JavascriptInterface
    public String storeRead(String name) {
        return act.store.read(name);
    }

    @JavascriptInterface
    public boolean storeWrite(String name, String text) {
        return act.store.write(name, text);
    }

    @JavascriptInterface
    public String storeList(String dir) {
        return act.store.list(dir);
    }

    @JavascriptInterface
    public boolean storeAppend(String name, String text) {
        return act.store.append(name, text);
    }

    @JavascriptInterface
    public String storeTail(String name, int maxBytes) {
        return act.store.tail(name, maxBytes);
    }

    @JavascriptInterface
    public boolean storeDelete(String name) {
        return act.store.delete(name);
    }

    // ── tiện ích ────────────────────────────────────────────────────────
    @JavascriptInterface
    public String info() {
        JSONObject o = new JSONObject();
        try {
            o.put("sdk", Build.VERSION.SDK_INT);
            int night = act.getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
            o.put("night", night == android.content.res.Configuration.UI_MODE_NIGHT_YES);
            o.put("android", Build.VERSION.RELEASE);
            o.put("device", Build.MANUFACTURER + " " + Build.MODEL);
            o.put("abi", Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "");
            PackageInfo pi = act.getPackageManager().getPackageInfo(act.getPackageName(), 0);
            o.put("version", pi.versionName);
            o.put("filesDir", act.getFilesDir().getPath());
            o.put("rootfs", act.linux.rootfs.getPath());
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    @JavascriptInterface
    public void setTheme(boolean dark) {
        act.applyTheme(dark);
    }

    @JavascriptInterface
    public void copy(String text) {
        act.main.post(() -> {
            ClipboardManager cm = (ClipboardManager) act.getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("octopus", text));
            if (Build.VERSION.SDK_INT < 33) act.toast(I18n.t("Đã sao chép"));
        });
    }

    @JavascriptInterface
    public void toast(String text) {
        act.toast(text);
    }

    @JavascriptInterface
    public void notify(String title, String text) {
        act.notifyUser(title, text);
    }

    @JavascriptInterface
    public void scheduleSync(String json) {
        Scheduler.sync(act.getApplicationContext(), json);
    }

    @JavascriptInterface
    public String pendingScheduled() {
        return act.takePendingScheduled();
    }

    @JavascriptInterface
    public void overlay(boolean show, String status) {
        if (show) act.showOverlay(status); else act.hideOverlay();
    }

    @JavascriptInterface
    public boolean canOverlay() {
        return act.canOverlay();
    }

    @JavascriptInterface
    public void requestOverlay() {
        act.requestOverlayPermission();
    }

    @JavascriptInterface
    public void openExternal(String url) {
        act.openExternal(url);
    }

    @JavascriptInterface
    public void speak(String text) {
        act.speak(text);
    }

    @JavascriptInterface
    public void stopSpeaking() {
        act.stopSpeaking();
    }

    @JavascriptInterface
    public void listen(String lang) {
        act.listen(lang);
    }

    @JavascriptInterface
    public void keepAwake(boolean on) {
        act.keepAwake(on);
    }

    // ── Điều khiển điện thoại không cần root: Trợ năng + chụp màn hình ──
    @JavascriptInterface public boolean a11yOn() { return A11yService.isOn(); }
    @JavascriptInterface public void a11yOpen() { act.openA11ySettings(); }
    @JavascriptInterface public String a11yDump(int max) {
        A11yService s = A11yService.instance;
        if (s == null) return "{\"nodes\":[],\"error\":\"Dịch vụ Trợ năng chưa bật.\"}";
        return s.dump(max <= 0 ? 120 : Math.min(300, max));
    }
    @JavascriptInterface public boolean a11yTap(int x, int y) { return act.a11yGesture(x, y, x, y, 60, false); }
    @JavascriptInterface public boolean a11ySwipe(int x1, int y1, int x2, int y2, int dur) { return act.a11yGesture(x1, y1, x2, y2, Math.max(50, dur), true); }
    @JavascriptInterface public boolean a11yText(String text, boolean append) { A11yService s = A11yService.instance; return s != null && s.typeText(text, append); }
    @JavascriptInterface public boolean a11yGlobal(String action) { A11yService s = A11yService.instance; return s != null && s.global(action); }

    @JavascriptInterface public boolean appLaunch(String target) { return act.launchApp(target); }

    @JavascriptInterface public void bubbleAlways(boolean on) { act.ovAlways = on; }

    @JavascriptInterface public void progress(String status, boolean show) { act.progressNotif(status, show); }

    /** Giao diện web gửi bảng chữ của ngôn ngữ đang chọn (để thông báo, bong bóng nổi, trình duyệt cùng ngôn ngữ). */
    @JavascriptInterface public void setI18n(String lang, String json) { I18n.set(act, lang, json); act.runOnUiThread(act::onI18nChanged); }

    @JavascriptInterface public boolean capStatus() { return act.screenCap.hasPermission(); }
    @JavascriptInterface public void capRequest(String id) { act.requestProjection(id); }
    @JavascriptInterface public void capRevoke() { act.screenCap.revoke(); }
    /** Chụp một khung. Kết quả: __native.cap(id, {ok,image,w,h,error}). */
    @JavascriptInterface public void capShot(String id, int scalePct) {
        pool.execute(() -> act.js("__native.cap(" + JSONObject.quote(id) + "," + act.screenCap.capture(scalePct) + ")"));
    }
}
