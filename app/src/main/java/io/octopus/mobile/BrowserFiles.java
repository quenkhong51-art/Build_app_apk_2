package io.octopus.mobile;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Tải xuống / tải lên trong trình duyệt tích hợp.
 * - Tải xuống (người dùng bấm hoặc agent): http(s) kèm cookie đăng nhập của trình duyệt, data:, blob:.
 *   Lưu vào /sdcard/Download/Octopus (nếu đã cấp quyền bộ nhớ) hoặc /root/Downloads trong Linux tích hợp.
 * - Tải lên: người dùng chọn file bằng trình chọn file Android; agent đưa file thẳng vào ô &lt;input type=file&gt;
 *   hoặc trả file cho hộp chọn file khi bấm nút "Tải lên" của trang.
 */
class BrowserFiles {
    static final int REQ_FILE = 43;
    static final int MAX_KEEP = 30;

    private final MainActivity act;
    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final List<JSONObject> downloads = new ArrayList<>();
    private final Map<String, ByteArrayOutputStream> blobs = new ConcurrentHashMap<>();
    private final Map<String, String[]> blobDone = new ConcurrentHashMap<>();
    private int seq;

    volatile Uri[] pendingUpload;
    volatile boolean uploadConsumed;
    private ValueCallback<Uri[]> userChooser;

    BrowserFiles(MainActivity a) {
        act = a;
    }

    // ── tải xuống ───────────────────────────────────────────────────────
    File downloadDir() {
        if (act.linux.storageGranted()) {
            File d = new File(Environment.getExternalStorageDirectory(), "Download/Octopus");
            //noinspection ResultOfMethodCallIgnored
            d.mkdirs();
            if (d.isDirectory() && d.canWrite()) return d;
        }
        File d = new File(act.linux.rootfs, "bin").exists() ? new File(act.linux.rootfs, "root/Downloads") : new File(act.getFilesDir(), "downloads");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    /** Đường dẫn của file Android khi nhìn từ Linux tích hợp (null nếu Linux không thấy). */
    String linuxPath(File f) {
        String p = f.getAbsolutePath();
        String ext = Environment.getExternalStorageDirectory().getAbsolutePath();
        if (p.startsWith(ext + "/")) return "/sdcard" + p.substring(ext.length());
        String rf = act.linux.rootfs.getAbsolutePath();
        if (p.startsWith(rf + "/")) return p.substring(rf.length());
        return null;
    }

    /** Đường dẫn do agent đưa (Linux hoặc Android) → file Android thật. */
    File resolve(String path) {
        String p = path.trim();
        String ext = Environment.getExternalStorageDirectory().getAbsolutePath();
        if (p.equals("/sdcard") || p.startsWith("/sdcard/")) return new File(ext + p.substring(7));
        if (p.startsWith("~/")) p = "/root/" + p.substring(2);
        if (!p.startsWith("/")) p = "/root/" + p;
        if ((p.startsWith("/storage/") || p.startsWith(act.getFilesDir().getAbsolutePath())) && new File(p).exists()) return new File(p);
        return new File(act.linux.rootfs, p.substring(1));
    }

    synchronized int count() {
        return downloads.size();
    }

    synchronized JSONArray list() {
        JSONArray a = new JSONArray();
        for (int i = downloads.size() - 1; i >= 0; i--) a.put(downloads.get(i));
        return a;
    }

    synchronized List<JSONObject> since(int n) {
        return new ArrayList<>(downloads.subList(Math.min(n, downloads.size()), downloads.size()));
    }

    /** Bắt đầu tải; trả về bản ghi (được cập nhật dần: status downloading → done | error). */
    JSONObject start(String url, String ua, String cd, String mime, String nameHint) {
        final JSONObject d = new JSONObject();
        synchronized (this) {
            try {
                d.put("id", "d" + (++seq));
                d.put("url", url.length() > 300 ? url.substring(0, 300) + "…" : url);
                String name = nameHint != null && !nameHint.trim().isEmpty() ? nameHint.trim() : URLUtil.guessFileName(url, cd, mime);
                d.put("name", safeName(name));
                d.put("mime", mime == null ? "" : mime);
                d.put("status", "downloading");
                d.put("received", 0);
            } catch (Exception ignored) {
            }
            downloads.add(d);
            while (downloads.size() > MAX_KEEP) downloads.remove(0);
        }
        notifyUi(d);
        pool.execute(() -> run(d, url, ua, cd, mime));
        return d;
    }

    private void run(JSONObject d, String url, String ua, String cd, String mime) {
        File out = null;
        try {
            File dir = downloadDir();
            if (url.startsWith("data:")) {
                int comma = url.indexOf(',');
                String meta = url.substring(5, Math.max(5, comma));
                String payload = url.substring(comma + 1);
                byte[] bytes = meta.endsWith(";base64") ? Base64.decode(payload, Base64.DEFAULT) : URLDecoder.decode(payload, "UTF-8").getBytes("UTF-8");
                out = unique(dir, d.optString("name"));
                write(out, bytes);
            } else if (url.startsWith("blob:")) {
                String[] res = fetchBlob(d.optString("id"), url);
                if (res[1] != null && !res[1].isEmpty() && "downloadfile.bin".equals(d.optString("name"))) set(d, "name", safeName(res[1]));
                out = unique(dir, d.optString("name"));
                ByteArrayOutputStream buf = blobs.remove(d.optString("id"));
                write(out, buf == null ? new byte[0] : buf.toByteArray());
            } else {
                out = http(d, url, ua, dir);
            }
            set(d, "status", "done");
            set(d, "size", out.length());
            set(d, "received", out.length());
            set(d, "path", out.getAbsolutePath());
            String lp = linuxPath(out);
            if (lp != null) set(d, "linux_path", lp);
        } catch (Exception e) {
            if (out != null) //noinspection ResultOfMethodCallIgnored
                out.delete();
            set(d, "status", "error");
            set(d, "error", e.getMessage() == null ? e.toString() : e.getMessage());
        }
        notifyUi(d);
        synchronized (d) {
            d.notifyAll();
        }
    }

    private File http(JSONObject d, String url, String ua, File dir) throws Exception {
        String cur = url;
        HttpURLConnection c = null;
        for (int hop = 0; hop < 8; hop++) {
            c = (HttpURLConnection) new URL(cur).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            String cookie = CookieManager.getInstance().getCookie(cur);
            if (cookie != null) c.setRequestProperty("Cookie", cookie);
            c.setRequestProperty("User-Agent", ua != null && !ua.isEmpty() ? ua : act.browser.userAgent);
            String ref = act.browser.curUrl;
            if (ref != null && ref.startsWith("http")) c.setRequestProperty("Referer", ref);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                cur = new URL(new URL(cur), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            if (code >= 400) throw new Exception("HTTP " + code);
            break;
        }
        if (c == null) throw new Exception("Quá nhiều chuyển hướng");
        String cd = c.getHeaderField("Content-Disposition");
        if (cd != null && cd.contains("filename")) set(d, "name", safeName(URLUtil.guessFileName(cur, cd, c.getContentType())));
        long total = c.getContentLengthLong();
        if (total > 0) set(d, "total", total);
        File out = unique(dir, d.optString("name"));
        long got = 0, lastNote = 0;
        try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
            byte[] b = new byte[64 * 1024];
            int n;
            while ((n = in.read(b)) > 0) {
                os.write(b, 0, n);
                got += n;
                if (got - lastNote > 1024 * 1024) {
                    lastNote = got;
                    set(d, "received", got);
                    notifyUi(d);
                }
            }
        } finally {
            c.disconnect();
        }
        return out;
    }

    /** Đọc nội dung blob: trong trang (theo từng khúc base64) qua cầu __octoBlob. Trả {lỗi, tên gợi ý}. */
    private String[] fetchBlob(String token, String url) throws Exception {
        blobs.put(token, new ByteArrayOutputStream());
        String js = "(function(){var t=" + JSONObject.quote(token) + ",u=" + JSONObject.quote(url) + ";"
                + "var nm=(window.__ocLastDl&&window.__ocLastDl.href===u)?window.__ocLastDl.name:'';"
                + "fetch(u).then(function(r){return r.arrayBuffer()}).then(function(ab){var a=new Uint8Array(ab),C=393216;"
                + "for(var i=0;i<a.length;i+=C){var s='',sub=a.subarray(i,Math.min(i+C,a.length));"
                + "for(var k=0;k<sub.length;k+=32768)s+=String.fromCharCode.apply(null,sub.subarray(k,k+32768));__octoBlob.chunk(t,btoa(s));}"
                + "__octoBlob.done(t,nm||'')}).catch(function(e){__octoBlob.fail(t,String(e))})})()";
        act.main.post(() -> act.browser.web.evaluateJavascript(js, null));
        long end = System.currentTimeMillis() + 180000;
        while (System.currentTimeMillis() < end) {
            String[] r = blobDone.remove(token);
            if (r != null) {
                if (r[0] != null) throw new Exception("Không đọc được blob: " + r[0]);
                return r;
            }
            Thread.sleep(100);
        }
        blobs.remove(token);
        throw new Exception("Hết thời gian đọc blob");
    }

    /** Cầu nối JS trong trang → app cho blob (chỉ nhận token do app vừa phát). */
    final Object blobSink = new Object() {
        @JavascriptInterface
        public void chunk(String token, String b64) {
            ByteArrayOutputStream b = blobs.get(token);
            if (b == null) return;
            byte[] x = Base64.decode(b64, Base64.DEFAULT);
            b.write(x, 0, x.length);
        }

        @JavascriptInterface
        public void done(String token, String name) {
            if (blobs.containsKey(token)) blobDone.put(token, new String[]{null, name});
        }

        @JavascriptInterface
        public void fail(String token, String err) {
            if (blobs.containsKey(token)) blobDone.put(token, new String[]{err == null ? "?" : err, null});
        }
    };

    /** Đợi bản ghi tải xong (hoặc hết giờ). */
    JSONObject await(JSONObject d, long ms) throws InterruptedException {
        long end = System.currentTimeMillis() + ms;
        synchronized (d) {
            while ("downloading".equals(d.optString("status")) && System.currentTimeMillis() < end) d.wait(500);
        }
        return d;
    }

    private void notifyUi(JSONObject d) {
        String s;
        synchronized (d) {
            s = d.toString();
        }
        act.js("window.__native&&__native.dl&&__native.dl(" + s + ")");
    }

    private static void set(JSONObject d, String k, Object v) {
        synchronized (d) {
            try {
                d.put(k, v);
            } catch (Exception ignored) {
            }
        }
    }

    static String safeName(String n) {
        String s = n == null ? "" : n.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_").trim();
        if (s.isEmpty() || s.equals(".") || s.equals("..")) s = "download.bin";
        return s.length() > 150 ? s.substring(s.length() - 150) : s;
    }

    private static File unique(File dir, String name) {
        File f = new File(dir, name);
        if (!f.exists()) return f;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; ; i++) {
            f = new File(dir, base + " (" + i + ")" + ext);
            if (!f.exists()) return f;
        }
    }

    private static void write(File f, byte[] b) throws Exception {
        try (FileOutputStream o = new FileOutputStream(f)) {
            o.write(b);
        }
    }

    // ── tải lên ─────────────────────────────────────────────────────────
    /** Trang mở hộp chọn file: nếu agent đang chờ tải lên → trả file ngay; nếu không → trình chọn file Android cho người dùng. */
    boolean onChooser(ValueCallback<Uri[]> cb, WebChromeClient.FileChooserParams p) {
        Uri[] pend = pendingUpload;
        if (pend != null) {
            pendingUpload = null;
            uploadConsumed = true;
            cb.onReceiveValue(pend);
            return true;
        }
        if (userChooser != null) userChooser.onReceiveValue(null);
        userChooser = cb;
        try {
            Intent i = p.createIntent();
            if (p.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            act.startActivityForResult(Intent.createChooser(i, I18n.t("Chọn file để tải lên")), REQ_FILE);
        } catch (Exception e) {
            userChooser = null;
            cb.onReceiveValue(null);
            act.toast(I18n.t("Không mở được trình chọn file"));
        }
        return true;
    }

    void onResult(int res, Intent data) {
        ValueCallback<Uri[]> cb = userChooser;
        userChooser = null;
        if (cb == null) return;
        Uri[] r = null;
        if (res == MainActivity.RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                r = new Uri[clip.getItemCount()];
                for (int i = 0; i < r.length; i++) r[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                r = new Uri[]{data.getData()};
            }
        }
        cb.onReceiveValue(r);
    }

    /** Đoạn mã gắn vào mọi trang: nhớ tên file của link download, hoãn thu hồi blob để kịp tải. */
    static final String PAGE_HOOK = "(function(){if(window.__ocHook)return;window.__ocHook=1;"
            + "document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[download]');"
            + "if(a)window.__ocLastDl={href:a.href,name:a.getAttribute('download')||''}},true);"
            + "var R=URL.revokeObjectURL;URL.revokeObjectURL=function(u){setTimeout(function(){R.call(URL,u)},120000)};"
            + "var C=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){"
            + "if(this.hasAttribute('download'))window.__ocLastDl={href:this.href,name:this.getAttribute('download')||''};return C.call(this)};})();";
}
