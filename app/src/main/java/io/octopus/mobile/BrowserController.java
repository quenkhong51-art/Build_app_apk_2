package io.octopus.mobile;

import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Thực thi lệnh trình duyệt của agent trong trình duyệt tích hợp. Kết quả: __native.browser(id, {ok,result|error}). */
class BrowserController {
    private final MainActivity act;
    private final ExecutorService pool = Executors.newSingleThreadExecutor();

    BrowserController(MainActivity a) {
        act = a;
    }

    void execute(String id, String cmd, String argsJson) {
        pool.execute(() -> {
            JSONObject out = new JSONObject();
            try {
                JSONObject a = argsJson == null || argsJson.isEmpty() ? new JSONObject() : new JSONObject(argsJson);
                boolean show = a.optBoolean("_show", true);
                a.remove("_show");
                act.agentUsingBrowser(show);
                out.put("ok", true);
                out.put("result", handle(cmd, a));
            } catch (Exception e) {
                try {
                    out.put("ok", false);
                    out.put("error", e.getMessage() == null ? e.toString() : e.getMessage());
                } catch (Exception ignored) {
                }
            }
            act.js("__native.browser(" + JSONObject.quote(id) + "," + out + ")");
        });
    }

    /** Chạy lệnh đồng bộ (dùng trong SelfTest, không chạy trên luồng UI). */
    Object runSync(String cmd, JSONObject a) throws Exception {
        act.agentUsingBrowser(true);
        return handle(cmd, a);
    }

    private Object handle(String cmd, JSONObject a) throws Exception {
        BrowserPane p = act.browser;
        // ── Quản lý THẺ (agent tự mở/đóng/chuyển, trừ thẻ khoá) ──
        if (cmd.equals("tab_list")) return new JSONObject().put("tabs", tabsNow(p));
        if (cmd.equals("tab_new")) {
            final String u = a.optString("url", "about:blank");
            final boolean[] full = {false};
            ui(() -> { if (p.newAgentTab(u) == null) full[0] = true; });
            if (full[0]) throw new Exception("Đã đạt tối đa " + BrowserPane.MAX_TABS + " thẻ — đóng bớt thẻ trước.");
            return new JSONObject().put("tabs", tabsNow(p));
        }
        if (cmd.equals("tab_switch")) {
            final int n = a.optInt("label", -1);
            final boolean[] ok = {false};
            ui(() -> ok[0] = p.agentSwitch(n));
            if (!ok[0]) throw new Exception("Không chuyển được sang thẻ #" + n + " (không tồn tại hoặc là thẻ khoá).");
            return new JSONObject().put("tabs", tabsNow(p));
        }
        if (cmd.equals("tab_close")) {
            final int n = a.optInt("label", -1);
            final boolean[] ok = {false};
            ui(() -> ok[0] = p.agentClose(n));
            if (!ok[0]) throw new Exception("Không đóng được thẻ #" + n + " (thẻ chính, thẻ khoá, hoặc không tồn tại).");
            return new JSONObject().put("tabs", tabsNow(p));
        }
        // Đọc một thẻ cụ thể (label) mà KHÔNG chuyển thẻ đang hiện
        if (cmd.equals("read") && a.has("label") && !a.isNull("label")) {
            final int n = a.optInt("label", -1);
            final WebView[] t = {null}; final String[] err = {null};
            ui(() -> { WebView w = p.byLabel(n); if (w == null) err[0] = "Không có thẻ " + n + " (đang mở " + p.tabs.size() + " thẻ)."; else if (p.locked.contains(w)) err[0] = "Thẻ " + n + " là thẻ khoá riêng tư của người dùng — không đọc được."; else t[0] = w; });
            if (err[0] != null) throw new Exception(err[0]);
            JSONObject r = evalJsonOn(t[0], "JSON.stringify(__oc.read(" + Math.max(1000, Math.min(a.optInt("max_chars", 12000), 60000)) + "))");
            r.put("tab", n);
            return r;
        }
        // Mọi lệnh thao tác trang: bảo đảm agent đang ở thẻ KHÔNG khoá (nếu thẻ hiện tại khoá/đóng → tự về thẻ dùng được)
        ui(() -> p.ensureAgentTab());
        switch (cmd) {
            case "navigate": {
                String u = BrowserPane.normalize(a.optString("url"));
                int f = p.finished;
                ui(() -> p.load(u));
                waitNav(f, 25000);
                return state();
            }
            case "back": {
                int f = p.finished;
                ui(() -> { if (p.web.canGoBack()) p.web.goBack(); });
                waitNav(f, 10000);
                return state();
            }
            case "read":
                return evalJson("JSON.stringify(__oc.read(" + Math.max(1000, Math.min(a.optInt("max_chars", 12000), 60000)) + "))");
            case "click": {
                int f = p.finished, nDl = act.files.count();
                JSONObject r = evalJson("JSON.stringify(__oc.click(" + idx(a) + "," + sel(a) + "))");
                if (!r.optBoolean("ok")) throw new Exception(r.optString("error", "click thất bại"));
                settle(f);
                JSONObject st = state();
                r.put("url", st.optString("url"));
                r.put("title", st.optString("title"));
                // click bắt đầu tải file → đợi tải xong rồi báo đường dẫn
                nap(700);
                List<JSONObject> dls = act.files.since(nDl);
                if (!dls.isEmpty()) {
                    JSONArray arr = new JSONArray();
                    for (JSONObject d : dls) arr.put(act.files.await(d, 300000));
                    r.put("downloads", arr);
                }
                return r;
            }
            case "download": {
                String u = a.optString("url", "");
                String name = a.optString("filename", "");
                if (u.isEmpty()) {
                    JSONObject h = evalJson("(function(){var e=__oc.find(" + idx(a) + "," + sel(a) + ");if(!e)return JSON.stringify({error:'Không tìm thấy phần tử'});"
                            + "return JSON.stringify({url:e.href||e.currentSrc||e.src||'',name:e.getAttribute('download')||''})})()");
                    if (h.has("error")) throw new Exception(h.optString("error"));
                    u = h.optString("url");
                    if (name.isEmpty()) name = h.optString("name");
                }
                if (u.isEmpty()) throw new Exception("Cần url, hoặc index/selector của link/ảnh/video có địa chỉ");
                if (!u.matches("(?is)^(https?|data|blob):.*")) u = new java.net.URL(new java.net.URL(p.curUrl), u).toString();
                JSONObject d = act.files.await(act.files.start(u, null, null, null, name), 600000);
                if ("error".equals(d.optString("status"))) throw new Exception("Tải xuống lỗi: " + d.optString("error"));
                return d;
            }
            case "downloads":
                return act.files.list();
            case "upload":
                return upload(a);
            case "type": {
                int f = p.finished;
                JSONObject r = evalJson("JSON.stringify(__oc.type(" + idx(a) + "," + sel(a) + "," + JSONObject.quote(a.optString("text")) + "," + a.optBoolean("submit") + "))");
                if (!r.optBoolean("ok")) throw new Exception(r.optString("error", "nhập liệu thất bại"));
                if (a.optBoolean("submit")) settle(f);
                r.put("url", state().optString("url"));
                return r;
            }
            case "scroll":
                return evalJson("JSON.stringify(__oc.scroll(" + JSONObject.quote(a.optString("direction", "down")) + "," + a.optDouble("amount", 0.85) + "))");
            case "eval": {
                JSONObject r = evalJson("(function(){try{var __r=eval(" + JSONObject.quote(a.optString("script")) + ");" +
                        "return JSON.stringify({ok:true,value:(__r!==null&&typeof __r==='object')?JSON.stringify(__r):String(__r)})}" +
                        "catch(e){return JSON.stringify({ok:false,error:String(e)})}})()");
                if (!r.optBoolean("ok")) throw new Exception(r.optString("error"));
                String v = r.optString("value");
                return v.length() > 30000 ? v.substring(0, 30000) + "…" : v;
            }
            case "screenshot": {
                final String[] holder = new String[1];
                CountDownLatch l = new CountDownLatch(1);
                ui(() -> p.screenshot(v -> { holder[0] = v; l.countDown(); }));
                if (!l.await(15, TimeUnit.SECONDS) || holder[0] == null) throw new Exception("Không chụp được trình duyệt (ngăn trình duyệt đang ẩn?)");
                String[] parts = holder[0].split(":", 2);
                String[] wh = parts[0].split("x");
                JSONObject r = state();
                r.put("w", Integer.parseInt(wh[0]));
                r.put("h", Integer.parseInt(wh[1]));
                r.put("jpeg_b64", parts[1]);
                return r;
            }
            case "state":
                return state();
            default:
                throw new Exception("Lệnh trình duyệt không hỗ trợ: " + cmd);
        }
    }

    /** Agent tải file lên trang: đưa thẳng vào &lt;input type=file&gt;; nếu không có thì bấm thật vào nút và trả file cho hộp chọn file. */
    private JSONObject upload(JSONObject a) throws Exception {
        JSONArray ps = a.optJSONArray("paths");
        if (ps == null || ps.length() == 0) throw new Exception("Cần paths: đường dẫn file (Linux, ví dụ /root/a.pdf hoặc /sdcard/Download/a.jpg)");
        List<java.io.File> fs = new ArrayList<>();
        for (int i = 0; i < ps.length(); i++) {
            java.io.File f = act.files.resolve(ps.optString(i));
            if (!f.isFile()) throw new Exception("Không thấy file: " + ps.optString(i));
            if (!f.canRead()) throw new Exception("Không đọc được file: " + ps.optString(i));
            fs.add(f);
        }
        long total = 0;
        for (java.io.File f : fs) total += f.length();
        String mime0 = java.net.URLConnection.guessContentTypeFromName(fs.get(0).getName());
        String want = mime0 == null ? "" : mime0.startsWith("image/") ? "image" : mime0.startsWith("video/") ? "video" : mime0.startsWith("audio/") ? "audio" : "";
        JSONObject t = evalJson("JSON.stringify(__oc.fileTarget(" + idx(a) + "," + sel(a) + "," + JSONObject.quote(want) + "))");
        if (!t.optBoolean("ok")) throw new Exception(t.optString("error", "Không tìm thấy ô/nút tải file trên trang — browser_read để xem chỉ số"));
        if (fs.size() > 1 && t.optBoolean("input") && !t.optBoolean("multiple")) throw new Exception("Ô chọn file này chỉ nhận 1 file");

        android.net.Uri[] uris = new android.net.Uri[fs.size()];
        for (int i = 0; i < uris.length; i++) uris[i] = android.net.Uri.fromFile(fs.get(i));
        JSONArray names = new JSONArray();
        for (java.io.File f : fs) names.put(f.getName() + " (" + f.length() + " B)");

        // Cách 1 (hợp mọi kích thước, kể cả video lớn): mở hộp chọn file của trang rồi trả file thẳng cho WebView
        // (WebView đọc trực tiếp file://, không phải nạp vào JS). Ưu tiên khi có <input type=file>.
        if (t.optBoolean("input")) {
            act.files.uploadConsumed = false;
            act.files.pendingUpload = uris;
            rawEval("try{window.__ocFileInput&&window.__ocFileInput.click()}catch(e){}");
            long end = System.currentTimeMillis() + 4000;
            while (!act.files.uploadConsumed && System.currentTimeMillis() < end) nap(80);
            if (act.files.uploadConsumed) { nap(500); return new JSONObject().put("ok", true).put("method", "picker").put("files", names); }
            act.files.pendingUpload = null;   // trình duyệt chặn click lập trình → sang cách 2
        }

        // Cách 2: nhét file thẳng vào <input type=file> bằng DataTransfer (giới hạn kích thước vì phải nạp vào JS)
        if (t.optBoolean("input") && total <= 100L * 1024 * 1024) {
            JSONArray metas = new JSONArray();
            for (int k = 0; k < fs.size(); k++) {
                java.io.File f = fs.get(k);
                String key = "u" + System.nanoTime() + "_" + k;
                byte[] bytes = readAll(f);
                String b64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP);
                rawEval("(window.__ocUp=window.__ocUp||{})[" + JSONObject.quote(key) + "]=[];1");
                for (int i = 0; i < b64.length(); i += 1 << 20)
                    rawEval("window.__ocUp[" + JSONObject.quote(key) + "].push('" + b64.substring(i, Math.min(b64.length(), i + (1 << 20))) + "');1");
                String mime = java.net.URLConnection.guessContentTypeFromName(f.getName());
                metas.put(new JSONObject().put("key", key).put("name", f.getName()).put("type", mime == null ? "" : mime));
            }
            JSONObject r = evalJson("JSON.stringify(__oc.setFiles(" + metas + "))");
            if (!r.optBoolean("ok")) throw new Exception(r.optString("error", "Không gắn được file"));
            r.put("method", "input");
            return r;
        }

        // Cách 3: không có <input> (chỉ có nút "Tải lên") → chạm thật vào nút để trang tự mở hộp chọn file
        act.files.uploadConsumed = false;
        act.files.pendingUpload = uris;
        final double x = t.optDouble("x"), y = t.optDouble("y"), vw = t.optDouble("vw", 1);
        ui(() -> {
            android.webkit.WebView w = act.browser.web;
            float s = (float) (w.getWidth() / Math.max(1.0, vw));
            float px = (float) (x * s), py = (float) (y * s);
            long now = android.os.SystemClock.uptimeMillis();
            android.view.MotionEvent dn = android.view.MotionEvent.obtain(now, now, android.view.MotionEvent.ACTION_DOWN, px, py, 0);
            android.view.MotionEvent up = android.view.MotionEvent.obtain(now, now + 60, android.view.MotionEvent.ACTION_UP, px, py, 0);
            w.dispatchTouchEvent(dn);
            w.dispatchTouchEvent(up);
            dn.recycle();
            up.recycle();
        });
        long end = System.currentTimeMillis() + 5000;
        while (!act.files.uploadConsumed && System.currentTimeMillis() < end) nap(100);
        if (!act.files.uploadConsumed) {
            act.files.pendingUpload = null;
            throw new Exception("Không mở được hộp chọn file (ngăn trình duyệt cần đang hiện để chạm vào nút). Bấm 🌐 để hiện trình duyệt rồi thử lại.");
        }
        nap(800);
        return new JSONObject().put("ok", true).put("method", "chooser").put("files", names);
    }

    private static byte[] readAll(java.io.File f) throws Exception {
        try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
            java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream((int) Math.min(f.length(), Integer.MAX_VALUE - 8));
            byte[] b = new byte[65536];
            int n;
            while ((n = in.read(b)) > 0) o.write(b, 0, n);
            return o.toByteArray();
        }
    }

    private void rawEval(String js) throws Exception {
        CountDownLatch l = new CountDownLatch(1);
        act.main.post(() -> act.browser.web.evaluateJavascript(js, v -> l.countDown()));
        if (!l.await(20, TimeUnit.SECONDS)) throw new Exception("Trang không phản hồi JavaScript");
    }

    private static String idx(JSONObject a) {
        return a.has("index") && !a.isNull("index") ? String.valueOf(a.optInt("index")) : "null";
    }

    private static String sel(JSONObject a) {
        String s = a.optString("selector", "");
        return s.isEmpty() ? "null" : JSONObject.quote(s);
    }

    private JSONObject state() throws Exception {
        final JSONObject o = new JSONObject();
        ui(() -> {
            try {
                o.put("url", act.browser.web.getUrl());
                o.put("title", act.browser.web.getTitle());
            } catch (Exception ignored) {
            }
        });
        return o;
    }

    /** Danh sách thẻ lấy trên luồng giao diện. */
    private org.json.JSONArray tabsNow(BrowserPane p) throws Exception {
        final String[] s = {"[]"};
        ui(() -> s[0] = p.tabsJson());
        return new org.json.JSONArray(s[0]);
    }

    private void ui(Runnable r) throws InterruptedException {
        CountDownLatch l = new CountDownLatch(1);
        act.main.post(() -> {
            try {
                r.run();
            } finally {
                l.countDown();
            }
        });
        if (!l.await(10, TimeUnit.SECONDS)) throw new InterruptedException("UI không phản hồi");
    }

    private JSONObject evalJson(String expr) throws Exception { return evalJsonOn(null, expr); }
    private JSONObject evalJsonOn(WebView w, String expr) throws Exception {
        final String[] holder = new String[1];
        CountDownLatch l = new CountDownLatch(1);
        act.main.post(() -> { if (w == null) act.browser.eval(expr, v -> { holder[0] = v; l.countDown(); }); else act.browser.evalOn(w, expr, v -> { holder[0] = v; l.countDown(); }); });
        if (!l.await(20, TimeUnit.SECONDS)) throw new Exception("Trang không phản hồi JavaScript");
        String v = holder[0];
        if (v == null || v.equals("null")) throw new Exception("Trang chưa sẵn sàng");
        Object o = new JSONTokener(v).nextValue();
        if (o instanceof String) return new JSONObject((String) o);
        if (o instanceof JSONObject) return (JSONObject) o;
        throw new Exception("Kết quả JS không hợp lệ");
    }

    private void waitNav(int before, long maxMs) {
        long end = System.currentTimeMillis() + maxMs;
        while (System.currentTimeMillis() < end && act.browser.finished == before) nap(100);
        nap(600);
    }

    private void settle(int before) {
        long end = System.currentTimeMillis() + 1500;
        while (System.currentTimeMillis() < end && !act.browser.loading && act.browser.finished == before) nap(100);
        if (act.browser.loading) waitNav(before, 20000);
        else nap(500);
    }

    private static void nap(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }
}
