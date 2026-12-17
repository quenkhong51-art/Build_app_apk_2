package io.octopus.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognizerIntent;
import android.speech.tts.TextToSpeech;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Màn hình chính: phía trên là giao diện Octopus (WebView chạy assets/ui/index.html),
 * phía dưới là trình duyệt tích hợp mà agent điều khiển được — giống ngăn trình duyệt của Claude.
 */
public class MainActivity extends Activity {
    static final int REQ_SPEECH = 41;
    static final int REQ_STORAGE = 42;
    static final int REQ_NOTIF = 44;
    static final int REQ_PROJECTION = 45;
    static final int BG_DARK = 0xFF262624;
    static final int BG_LIGHT = 0xFFFAF9F5;
    static volatile MainActivity instance;

    final Handler main = new Handler(Looper.getMainLooper());
    WebView ui;
    BrowserPane browser;
    View divider;
    String browserMode = "hidden";
    LinuxEnv linux;
    RootShell root;
    volatile boolean screenAlways = true, working = false;
    volatile boolean ovSuppress = false;   // tạm ẩn bong bóng nổi khi CHỤP màn hình (để không dính vào ảnh → agent khỏi hiểu nhầm)
    volatile boolean ovAlways = false;     // người dùng bật "luôn hiện bong bóng" — native tự nhớ (không phụ thuộc JS có thể bị treo khi chạy nền)
    BrowserController browserCtl;
    BrowserFiles files;
    NativeHttp http;
    Store store;
    boolean dark = true;
    TextToSpeech tts;
    boolean ttsReady;
    ScreenCap screenCap;
    String pendingCapReqId;   // id lời gọi JS đang chờ kết quả hộp xin quyền chụp màn hình

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        I18n.ensure(this);
        instance = this;
        linux = new LinuxEnv(this);
        root = new RootShell(this);
        acquireMulticast();
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // Android 13+: xin quyền thông báo (để báo khi xong việc dài / lịch chạy)
        if (android.os.Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            try { requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF); } catch (Exception ignored) { }
        }
        http = new NativeHttp(this);
        store = new Store(this);
        screenCap = new ScreenCap(this);
        browserCtl = new BrowserController(this);
        int night = getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
        dark = night != android.content.res.Configuration.UI_MODE_NIGHT_NO;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(dark ? BG_DARK : BG_LIGHT);
        rootView = root;

        ui = new WebView(this);
        setupUi();
        files = new BrowserFiles(this);
        browser = new BrowserPane(this);
        divider = new View(this);
        divider.setBackgroundColor(0x33888888);

        root.addView(ui, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(divider, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
        root.addView(browser, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1.15f));
        setContentView(root);
        applyMode("hidden");
        applyTheme(dark);

        ui.loadUrl(uiIndexUrl());
        // Tự khôi phục: nếu giao diện KHÔNG báo sẵn sàng trong 8 giây (vd mã nguồn bị sửa hỏng) → chép lại bản gốc & nạp lại 1 lần.
        main.postDelayed(() -> {
            if (!uiReady && !uiAutoRestored) { uiAutoRestored = true; restoreUiSource(); ui.loadUrl(uiIndexUrl()); }
        }, 8000);

        tts = new TextToSpeech(this, status -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (ttsReady) tts.setLanguage(new Locale("vi", "VN"));
        });
        handleShare(getIntent());
        handleScheduled(getIntent());
        if (getIntent() != null && getIntent().getBooleanExtra("selftest", false)) SelfTest.run(this);
    }

    private void setupUi() {
        WebSettings s = ui.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        ui.setBackgroundColor(dark ? BG_DARK : BG_LIGHT);
        ui.setOverScrollMode(View.OVER_SCROLL_NEVER);
        ui.addJavascriptInterface(new JsBridge(this), "Native");
        ui.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage m) {
                android.util.Log.i("OCTOPUS_JS", m.messageLevel() + " " + m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
            // Mặc định WebView KHÔNG hiện hộp thoại JS (confirm trả false luôn) → tự dựng AlertDialog
            @Override
            public boolean onJsConfirm(WebView v, String url, String msg, android.webkit.JsResult r) {
                new android.app.AlertDialog.Builder(MainActivity.this)
                    .setMessage(msg)
                    .setPositiveButton("OK", (d, w) -> r.confirm())
                    .setNegativeButton(I18n.t("Huỷ"), (d, w) -> r.cancel())
                    .setOnCancelListener(d -> r.cancel())
                    .show();
                return true;
            }
            @Override
            public boolean onJsAlert(WebView v, String url, String msg, android.webkit.JsResult r) {
                new android.app.AlertDialog.Builder(MainActivity.this)
                    .setMessage(msg)
                    .setPositiveButton("OK", (d, w) -> r.confirm())
                    .setOnCancelListener(d -> r.cancel())
                    .show();
                return true;
            }
            // prompt(): hộp nhập có tiêu đề riêng (không hiện "Trang web tại file://…" mặc định xấu của WebView)
            @Override
            public boolean onJsPrompt(WebView v, String url, String msg, String def, android.webkit.JsPromptResult r) {
                final android.widget.EditText in = new android.widget.EditText(MainActivity.this);
                in.setText(def == null ? "" : def);
                in.setSelectAllOnFocus(true);
                int p = dp(20);
                android.widget.FrameLayout wrap = new android.widget.FrameLayout(MainActivity.this);
                wrap.setPadding(p, dp(8), p, 0);
                wrap.addView(in);
                new android.app.AlertDialog.Builder(MainActivity.this)
                    .setTitle(msg == null ? "" : msg)
                    .setView(wrap)
                    .setPositiveButton("OK", (d, w) -> r.confirm(in.getText().toString()))
                    .setNegativeButton(I18n.t("Huỷ"), (d, w) -> r.cancel())
                    .setOnCancelListener(d -> r.cancel())
                    .show();
                return true;
            }
            // Cho phép <input type=file> trong giao diện chat mở trình chọn ảnh/tệp của Android (đính vào tin nhắn)
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                return files.onChooser(cb, params);
            }
        });
        ui.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String u = req.getUrl().toString();
                if (u.startsWith("file:")) return false;
                openInBrowser(u);
                return true;
            }
        });
    }

    LinearLayout rootView;
    volatile boolean uiReady = false;
    private boolean uiAutoRestored = false;

    /** URL index.html để nạp: ưu tiên bản sao GHI ĐƯỢC trong filesDir/ui (để agent sửa được mã nguồn);
     *  nếu có trục trặc thì rơi về assets chỉ-đọc (an toàn, như cũ). */
    String uiIndexUrl() {
        try {
            java.io.File dir = new java.io.File(getFilesDir(), "ui");
            java.io.File ver = new java.io.File(dir, ".uiver");
            java.io.File index = new java.io.File(dir, "index.html");
            String cur = String.valueOf(appVersionCode());
            String have = ver.exists() ? readFileStr(ver).trim() : "";
            if (!index.exists() || !cur.equals(have)) {   // lần đầu, hoặc APK mới hơn → chép đè bản gốc (bản APK thắng)
                deleteRec(dir); copyAssetDir("ui", dir); writeFileStr(ver, cur);
            }
            if (index.exists()) return "file://" + index.getAbsolutePath();
        } catch (Throwable t) { android.util.Log.e("OCTOPUS", "uiIndexUrl", t); }
        return "file:///android_asset/ui/index.html";
    }

    /** Khôi phục mã nguồn UI về bản gốc đi kèm APK. */
    void restoreUiSource() {
        try {
            java.io.File dir = new java.io.File(getFilesDir(), "ui");
            deleteRec(dir); copyAssetDir("ui", dir);
            writeFileStr(new java.io.File(dir, ".uiver"), String.valueOf(appVersionCode()));
        } catch (Throwable t) { android.util.Log.e("OCTOPUS", "restoreUi", t); }
    }

    int appVersionCode() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode; } catch (Exception e) { return 0; }
    }
    private void copyAssetDir(String assetPath, java.io.File dest) throws Exception {
        String[] kids = getAssets().list(assetPath);
        if (kids == null || kids.length == 0) {   // là tệp
            if (dest.getParentFile() != null) dest.getParentFile().mkdirs();
            java.io.InputStream in = getAssets().open(assetPath);
            java.io.OutputStream out = new java.io.FileOutputStream(dest);
            byte[] buf = new byte[8192]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            in.close(); out.close(); return;
        }
        dest.mkdirs();
        for (String k : kids) copyAssetDir(assetPath + "/" + k, new java.io.File(dest, k));
    }
    private void deleteRec(java.io.File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) { java.io.File[] c = f.listFiles(); if (c != null) for (java.io.File x : c) deleteRec(x); }
        f.delete();
    }
    String readFileStr(java.io.File f) throws Exception {
        java.io.InputStream in = new java.io.FileInputStream(f);
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192]; int n; while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        in.close(); return new String(bo.toByteArray(), "UTF-8");
    }
    void writeFileStr(java.io.File f, String s) throws Exception {
        if (f.getParentFile() != null) f.getParentFile().mkdirs();
        java.io.OutputStream out = new java.io.FileOutputStream(f);
        out.write(s.getBytes("UTF-8")); out.close();
    }

    /** Đồng bộ màu thanh trạng thái / điều hướng / trình duyệt với giao diện sáng-tối. */
    void applyTheme(boolean d) {
        main.post(() -> {
            dark = d;
            int bg = d ? BG_DARK : BG_LIGHT;
            Window w = getWindow();
            w.setStatusBarColor(bg);
            w.setNavigationBarColor(bg);
            int flags = w.getDecorView().getSystemUiVisibility();
            if (d) flags &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | 0x10);
            else flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | (android.os.Build.VERSION.SDK_INT >= 26 ? 0x10 : 0);
            w.getDecorView().setSystemUiVisibility(flags);
            if (rootView != null) rootView.setBackgroundColor(bg);
            ui.setBackgroundColor(bg);
            if (browser != null) browser.applyTheme(d);
        });
    }

    private android.os.PowerManager.WakeLock agentWake;   // giữ CPU khi agent chạy nền + tắt màn hình (chống Doze làm đứng)

    /** Agent đang chạy: giữ app sống (dịch vụ tiền cảnh) + giữ CPU + giữ màn hình sáng. */
    void keepAwake(boolean on) {
        working = on;
        KeepAliveService.set(this, on);
        try {
            if (on) {
                if (agentWake == null) {
                    android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
                    agentWake = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "octopus:agent");
                    agentWake.setReferenceCounted(false);
                }
                if (!agentWake.isHeld()) agentWake.acquire(3 * 60 * 60 * 1000L);   // tối đa 3 giờ an toàn
            } else if (agentWake != null && agentWake.isHeld()) {
                agentWake.release();
            }
        } catch (Exception ignored) { }
        updateScreenFlag();
    }

    /** Cài đặt "Giữ màn hình luôn sáng khi mở app". */
    void setScreenAlways(boolean on) {
        screenAlways = on;
        updateScreenFlag();
    }

    private void updateScreenFlag() {
        main.post(() -> {
            if (screenAlways || working) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    void js(String code) {
        main.post(() -> ui.evaluateJavascript(code, null));
    }

    void toast(String t) {
        main.post(() -> Toast.makeText(this, t, Toast.LENGTH_SHORT).show());
    }

    // ── cửa sổ nổi (overlay): tiến trình + nút + tin nhắn, thu nhỏ/phóng to được ──
    private android.view.View overlayView;
    private android.widget.TextView overlayText;
    private android.widget.ImageView overlayBrand;
    private android.widget.LinearLayout overlayMsgBox, overlayBtnRow, overlayBottom, overlayCtrl, overlayCard, overlayConfirmRow, overlayHeader, overlayTiny, overlayTopIcons;
    private android.widget.TextView overlayResize, overlayGear, overlayTinyText;
    private android.widget.EditText overlayInput;                 // ô chat trên bong bóng
    private android.widget.TextView overlaySend;                  // nút gửi (➤) — đổi thành ⏹ để DỪNG khi agent đang chạy
    volatile boolean ovRunning = false;                           // agent có đang chạy không (để đổi nút gửi ↔ dừng)
    private android.widget.LinearLayout overlayCompose, overlaySessRow, overlaySessList;
    private boolean ovSessOpen = false;
    private android.graphics.drawable.GradientDrawable overlayCardBg;
    private android.view.WindowManager.LayoutParams overlayLp;
    private int ovState = 2;        // 2 = đầy đủ (tin + nút) · 1 = thanh (nút, không tin) · 0 = mini (chỉ tiến trình)
    private int ovW = 0, ovH = 0;   // kích thước khi ở trạng thái đầy đủ (kéo góc ⤢ để đổi)
    private String ovStatus = "";
    private final java.util.List<String> ovMsgs = new java.util.ArrayList<>();
    private final android.view.View[] overlaySwatch = new android.view.View[2];   // 2 ô chọn nền Đen/Trắng
    private int ovShown = -1;   // số tin đang hiện (để khi kéo chỉ dựng lại khi số tin đổi)
    static volatile boolean FG = false;   // bản 232: app đang hiện trên màn hình (báo thức hẹn giờ khỏi hiện thông báo thừa)
    private boolean uiForeground = true, ovPolling = false;   // native tự kéo overlay khi chạy nền (timer JS bị throttle)
    private boolean ovCtrlOpen = false;      // đang mở bảng chỉnh độ mờ / màu nền?
    private float ovAlpha = 0.95f;           // độ mờ nền bong bóng (0.30–1.0)
    private int ovBgIdx = 0;                  // màu nền đang chọn (chỉ số trong OV_BG)
    // màu nền bong bóng: chỉ Đen và Trắng
    private static final int[] OV_BG = { 0x121212, 0xF4F4F4 };
    private static final String[] OV_BG_NAME = { "Đen", "Trắng" };
    private boolean ovLight() { return ovBgIdx == 1; }   // nền trắng → chữ tối
    private String planFraction(String s) {   // lấy "N/M" (tiến trình kế hoạch) từ chuỗi trạng thái
        if (s == null) return "";
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(\\d+)\\s*/\\s*(\\d+)").matcher(s);
        return m.find() ? m.group(1) + "/" + m.group(2) : "";
    }

    private void ovLoadPrefs() {
        try {
            android.content.SharedPreferences sp = getSharedPreferences("octopus_overlay", MODE_PRIVATE);
            ovAlpha = sp.getFloat("alpha", 0.95f);
            ovBgIdx = Math.max(0, Math.min(OV_BG.length - 1, sp.getInt("bg", 0)));
        } catch (Exception ignored) { }
    }
    private void ovSavePrefs() {
        try {
            getSharedPreferences("octopus_overlay", MODE_PRIVATE).edit()
                    .putFloat("alpha", ovAlpha).putInt("bg", ovBgIdx).apply();
        } catch (Exception ignored) { }
    }
    private void applyCardBg() {
        if (overlayCardBg == null) return;
        int a = Math.max(60, Math.min(255, Math.round(ovAlpha * 255)));
        overlayCardBg.setColor((a << 24) | OV_BG[ovBgIdx]);
        overlayCardBg.setStroke(dp(1), ovLight() ? 0x33000000 : 0x40FFFFFF);
    }

    boolean canOverlay() {
        return android.os.Build.VERSION.SDK_INT < 23 || android.provider.Settings.canDrawOverlays(this);
    }

    void requestOverlayPermission() {
        try {
            startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            toast(I18n.t("Mở Cài đặt › Hiển thị trên ứng dụng khác để cấp quyền"));
        }
    }

    /** Hiện/cập nhật cửa sổ nổi. payload = JSON {status, msgs:[...]} (hoặc chuỗi trạng thái thuần). */
    /** Tạm ẩn/hiện bong bóng nổi quanh lúc chụp màn hình (ScreenCap gọi) — ảnh không dính bong bóng. */
    void suppressOverlay(boolean s) {
        // CHẶN chờ luồng main áp dụng xong (kẻo lúc agent đang stream, main bận → lệnh ẩn chưa chạy đã chụp → dính bong bóng)
        final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
        main.post(() -> {
            try {
                ovSuppress = s;
                // GỠ HẲN cửa sổ bong bóng khỏi màn hình khi chụp (chắc chắn không lọt vào ảnh), gắn lại sau khi chụp xong.
                android.view.WindowManager wm = (android.view.WindowManager) getSystemService(WINDOW_SERVICE);
                if (overlayView != null) {
                    if (s) {
                        try { wm.removeViewImmediate(overlayView); } catch (Exception ignored) {}
                    } else {
                        overlayView.setVisibility(android.view.View.VISIBLE);
                        if (overlayLp != null) { try { wm.addView(overlayView, overlayLp); } catch (Exception ignored) {} }
                    }
                }
            } finally { done.countDown(); }
        });
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            try { done.await(800, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        }
    }

    private static boolean ptIn(int x, int y, int[] loc, int w, int h) {
        return x >= loc[0] && x <= loc[0] + w && y >= loc[1] && y <= loc[1] + h;
    }

    /**
     * Chạm/vuốt qua Trợ năng, NHƯNG nếu toạ độ rơi trúng vùng bong bóng đang hiện thì TẠM GỠ bóng
     * (kẻo cú chạm trúng bóng chứ không xuống app/game bên dưới), làm cử chỉ xong rồi gắn bóng lại.
     */
    boolean a11yGesture(int x1, int y1, int x2, int y2, int dur, boolean swipe) {
        A11yService s = A11yService.instance;
        if (s == null) return false;
        final boolean[] cover = { false };
        final java.util.concurrent.CountDownLatch l = new java.util.concurrent.CountDownLatch(1);
        main.post(() -> {
            try {
                if (overlayView != null && !ovSuppress && overlayView.getVisibility() == android.view.View.VISIBLE
                        && overlayView.isAttachedToWindow()) {
                    int[] loc = new int[2]; overlayView.getLocationOnScreen(loc);
                    int w = overlayView.getWidth(), h = overlayView.getHeight();
                    if (w > 0 && h > 0) {
                        int n = swipe ? 12 : 0;   // lấy nhiều điểm DỌC THEO vệt vuốt (kể cả đoạn giữa đi xuyên bóng), tap chỉ 1 điểm
                        for (int k = 0; k <= n && !cover[0]; k++) {
                            int px = x1 + (x2 - x1) * k / (n == 0 ? 1 : n);
                            int py = y1 + (y2 - y1) * k / (n == 0 ? 1 : n);
                            if (ptIn(px, py, loc, w, h)) cover[0] = true;
                        }
                    }
                }
            } finally { l.countDown(); }
        });
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            try { l.await(500, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        }
        if (cover[0]) {
            suppressOverlay(true);   // gỡ bóng (chặn tới khi gỡ xong)
            try { Thread.sleep(50); } catch (InterruptedException ignored) {}   // chờ hệ thống cập nhật vùng chạm xong hẳn rồi mới chạm
        }
        boolean ok = swipe ? s.swipe(x1, y1, x2, y2, dur) : s.tap(x1, y1);
        if (cover[0]) main.postDelayed(() -> suppressOverlay(false), Math.max(300, dur + 160));   // gắn bóng lại SAU khi cử chỉ chạy xong
        return ok;
    }

    void showOverlay(String payload) {
        main.post(() -> {
            if (!canOverlay()) return;
            if (ovSuppress) { if (overlayView != null) overlayView.setVisibility(android.view.View.GONE); return; }
            ovMsgs.clear(); ovStatus = "";
            try {
                if (payload != null && payload.startsWith("{")) {
                    org.json.JSONObject o = new org.json.JSONObject(payload);
                    ovStatus = o.optString("status", "");
                    ovRunning = o.optBoolean("running", false);   // để đổi nút gửi ↔ dừng
                    org.json.JSONArray a = o.optJSONArray("msgs");
                    if (a != null) for (int i = 0; i < a.length(); i++) ovMsgs.add(a.optString(i));
                } else if (payload != null) ovStatus = payload;
            } catch (Exception ex) { ovStatus = payload == null ? "" : payload; }
            android.view.WindowManager wm = (android.view.WindowManager) getSystemService(WINDOW_SERVICE);
            if (ovW == 0) { ovW = dp(258); ovH = dp(300); ovLoadPrefs(); }
            if (overlayView == null) buildOverlay(wm);
            renderOverlay(wm);
            overlayView.setVisibility(android.view.View.VISIBLE);
        });
    }

    private void buildOverlay(android.view.WindowManager wm) {
        int type = android.os.Build.VERSION.SDK_INT >= 26
                ? android.view.WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : android.view.WindowManager.LayoutParams.TYPE_PHONE;
        overlayLp = new android.view.WindowManager.LayoutParams(
                android.view.WindowManager.LayoutParams.WRAP_CONTENT,
                android.view.WindowManager.LayoutParams.WRAP_CONTENT, type,
                android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                android.graphics.PixelFormat.TRANSLUCENT);
        overlayLp.gravity = android.view.Gravity.TOP | android.view.Gravity.START;
        overlayLp.x = dp(8); overlayLp.y = dp(48);

        android.widget.LinearLayout card = new android.widget.LinearLayout(this);
        card.setOrientation(android.widget.LinearLayout.VERTICAL);
        card.setPadding(dp(11), dp(9), dp(11), dp(9));
        overlayCardBg = new android.graphics.drawable.GradientDrawable();
        overlayCardBg.setCornerRadius(dp(18)); overlayCardBg.setStroke(dp(1), 0x40FFFFFF);
        applyCardBg();
        card.setBackground(overlayCardBg);
        overlayCard = card;

        // hàng tiêu đề: 🐙 (chạm thu còn tí hon) · trạng thái (kéo để di chuyển)
        android.widget.LinearLayout header = new android.widget.LinearLayout(this);
        header.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        header.setGravity(android.view.Gravity.CENTER_VERTICAL);
        overlayHeader = header;
        android.widget.TextView icon = new android.widget.TextView(this);
        icon.setText("🐙"); icon.setTextSize(23); icon.setPadding(dp(4), dp(2), dp(10), dp(2));   // to & vùng chạm rộng cho dễ bấm
        icon.setOnClickListener(v -> { ovState = 0; renderOverlay(wm); });   // chạm 🐙: thu về TÍ HON (chỉ vòng xoay + tiến trình)
        header.addView(icon);
        overlayText = new android.widget.TextView(this);
        overlayText.setTextColor(0xFFECECEC); overlayText.setTextSize(13);
        overlayText.setMaxLines(2); overlayText.setEllipsize(android.text.TextUtils.TruncateAt.END);
        overlayText.setOnTouchListener(dragOpenListener(wm));   // kéo để DI CHUYỂN cả cửa sổ; chạm để mở app
        header.addView(overlayText, new android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        // chừa đủ chỗ cho HÀNG icon ＋ ☰ ⚙ ở góc trên phải (kẻo chữ tiêu đề chạy xuống dưới & bị đè)
        header.addView(new android.widget.Space(this), new android.widget.LinearLayout.LayoutParams(dp(112), dp(1)));
        card.addView(header);

        // BẢNG CHỈNH (ẩn, bấm ⚙ để mở) — 2 hàng: độ mờ + màu, và chỉnh CỠ bằng nút (đáng tin, không cần kéo)
        overlayCtrl = new android.widget.LinearLayout(this);
        overlayCtrl.setOrientation(android.widget.LinearLayout.VERTICAL);
        android.widget.LinearLayout.LayoutParams clp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        clp.topMargin = dp(6); overlayCtrl.setLayoutParams(clp);
        // hàng 1: 🌗 độ mờ + swatch Đen/Trắng
        android.widget.LinearLayout row1 = new android.widget.LinearLayout(this);
        row1.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        row1.setGravity(android.view.Gravity.CENTER_VERTICAL);
        android.widget.TextView moon = new android.widget.TextView(this);
        moon.setText("🌗"); moon.setTextSize(15); moon.setPadding(0, 0, dp(6), 0);
        row1.addView(moon);
        android.widget.SeekBar seek = new android.widget.SeekBar(this);
        seek.setMax(100); seek.setProgress(Math.round((ovAlpha - 0.30f) / 0.70f * 100));   // 30%→0, 100%→100
        seek.setOnSeekBarChangeListener(new android.widget.SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(android.widget.SeekBar s, int p, boolean u) {
                ovAlpha = 0.30f + (p / 100f) * 0.70f; applyCardBg();
            }
            @Override public void onStartTrackingTouch(android.widget.SeekBar s) { }
            @Override public void onStopTrackingTouch(android.widget.SeekBar s) { ovSavePrefs(); }
        });
        row1.addView(seek, new android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        row1.addView(swatch(0, 0xFF101010, wm));   // nền ĐEN
        row1.addView(swatch(1, 0xFFF4F4F4, wm));   // nền TRẮNG
        overlayCtrl.addView(row1);
        // hàng 2: chỉnh CỠ bằng nút — rộng − +, cao − + (bấm từng nấc, không bị kẹt như kéo)
        android.widget.LinearLayout row2 = new android.widget.LinearLayout(this);
        row2.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        row2.setGravity(android.view.Gravity.CENTER_VERTICAL);
        android.widget.LinearLayout.LayoutParams r2lp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        r2lp.topMargin = dp(6); row2.setLayoutParams(r2lp);
        android.widget.TextView szlb = new android.widget.TextView(this);
        szlb.setText(I18n.t("Cỡ")); szlb.setTextColor(0xFFBFBFBF); szlb.setTextSize(12); szlb.setPadding(0, 0, dp(6), 0);
        row2.addView(szlb);
        row2.addView(sizeBtn("↔−", -dp(28), 0, wm));   // hẹp
        row2.addView(sizeBtn("↔+", dp(28), 0, wm));    // rộng
        row2.addView(sizeBtn("↕−", 0, -dp(28), wm));   // thấp
        row2.addView(sizeBtn("↕+", 0, dp(28), wm));    // cao
        overlayCtrl.addView(row2);
        overlayCtrl.setVisibility(android.view.View.GONE);
        card.addView(overlayCtrl);

        // hàng nút — Mở app & Dừng (cách nhau rõ ràng)
        overlayBtnRow = new android.widget.LinearLayout(this);
        overlayBtnRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        overlayBtnRow.setGravity(android.view.Gravity.CENTER);
        android.widget.LinearLayout.LayoutParams brlp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        brlp.topMargin = dp(8); overlayBtnRow.setLayoutParams(brlp);
        // Nút "Dừng" đã CHUYỂN xuống nút gửi (⏹) ở hàng ô chat — xem overlaySend bên dưới. Hàng này chỉ còn "Mở app".
        android.widget.TextView open = pill(I18n.t("Mở app"), 0xFF3B82F6);
        open.setOnClickListener(v -> bringToFront());
        overlayBtnRow.addView(open);
        card.addView(overlayBtnRow);

        // hàng XÁC NHẬN hủy — "Dừng tác vụ?"  [Dừng]  [Không]
        overlayConfirmRow = new android.widget.LinearLayout(this);
        overlayConfirmRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        overlayConfirmRow.setGravity(android.view.Gravity.CENTER);
        android.widget.LinearLayout.LayoutParams cflp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        cflp.topMargin = dp(8); overlayConfirmRow.setLayoutParams(cflp);
        android.widget.TextView q = new android.widget.TextView(this);
        q.setText(I18n.t("Dừng tác vụ?")); q.setTextColor(0xFFECECEC); q.setTextSize(13); q.setPadding(0, 0, dp(10), 0);
        overlayConfirmRow.addView(q);
        android.widget.TextView yes = pill(I18n.t("Dừng"), 0xFFEF4444);
        yes.setOnClickListener(v -> {
            js("window.__stopRun&&window.__stopRun()");
            ovStatus = I18n.t("⏹ Đã dừng"); overlayText.setText(ovStatus);
            toast(I18n.t("✓ Đã hủy tác vụ"));
            overlayConfirmRow.setVisibility(android.view.View.GONE);
            overlayBtnRow.setVisibility(android.view.View.VISIBLE);
        });
        android.widget.LinearLayout.LayoutParams ylp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        ylp.rightMargin = dp(12); overlayConfirmRow.addView(yes, ylp);
        android.widget.TextView no = pill(I18n.t("Không"), 0xFF555555);
        no.setOnClickListener(v -> {
            overlayConfirmRow.setVisibility(android.view.View.GONE);
            overlayBtnRow.setVisibility(android.view.View.VISIBLE);
        });
        overlayConfirmRow.addView(no);
        overlayConfirmRow.setVisibility(android.view.View.GONE);
        card.addView(overlayConfirmRow);

        // TÍ HON: chỉ vòng xoay + tiến trình kế hoạch (vd 0/6). Chạm để mở lại đầy đủ.
        overlayTiny = new android.widget.LinearLayout(this);
        overlayTiny.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        overlayTiny.setGravity(android.view.Gravity.CENTER_VERTICAL);
        android.widget.ProgressBar spin = new android.widget.ProgressBar(this);
        spin.setIndeterminate(true);
        android.widget.LinearLayout.LayoutParams splp = new android.widget.LinearLayout.LayoutParams(dp(20), dp(20));
        splp.rightMargin = dp(8); overlayTiny.addView(spin, splp);
        overlayTinyText = new android.widget.TextView(this);
        overlayTinyText.setTextColor(0xFFECECEC); overlayTinyText.setTextSize(14);
        overlayTiny.addView(overlayTinyText);
        overlayTiny.setOnTouchListener(moveTapListener(wm, () -> { ovState = 2; renderOverlay(wm); }));   // kéo để DI CHUYỂN, chạm để mở lại đầy đủ
        overlayTiny.setVisibility(android.view.View.GONE);
        card.addView(overlayTiny);

        // khung tin nhắn
        overlayMsgBox = new android.widget.LinearLayout(this);
        overlayMsgBox.setOrientation(android.widget.LinearLayout.VERTICAL);
        android.widget.LinearLayout.LayoutParams mlp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);   // ôm sát nội dung, không chừa khoảng trống
        mlp.topMargin = dp(8); overlayMsgBox.setLayoutParams(mlp);
        card.addView(overlayMsgBox);

        // ── DANH SÁCH PHIÊN (ẩn, bấm ☰ để mở) ──
        overlaySessList = new android.widget.LinearLayout(this);
        overlaySessList.setOrientation(android.widget.LinearLayout.VERTICAL);
        android.widget.LinearLayout.LayoutParams sllp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        sllp.topMargin = dp(6); overlaySessList.setLayoutParams(sllp);
        overlaySessList.setVisibility(android.view.View.GONE);
        card.addView(overlaySessList);

        // (Phiên / Phiên mới đã chuyển thành icon nhỏ cạnh ⚙ ở góc trên — xem phần dưới)

        // ── Ô CHAT: nhập + gửi (gõ ngay trên bong bóng, không cần mở app) ──
        overlayCompose = new android.widget.LinearLayout(this);
        overlayCompose.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        overlayCompose.setGravity(android.view.Gravity.CENTER_VERTICAL);
        android.widget.LinearLayout.LayoutParams cplp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        cplp.topMargin = dp(8); overlayCompose.setLayoutParams(cplp);
        overlayInput = new android.widget.EditText(this);
        overlayInput.setHint(I18n.t("Nhắn Octopus…"));
        overlayInput.setTextSize(13.5f);
        overlayInput.setMaxLines(3);
        overlayInput.setPadding(dp(12), dp(7), dp(12), dp(7));
        android.graphics.drawable.GradientDrawable ib = new android.graphics.drawable.GradientDrawable();
        ib.setCornerRadius(dp(16)); ib.setColor(0x33FFFFFF);
        overlayInput.setBackground(ib);
        overlayInput.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        overlayInput.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_SEND | android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        overlayInput.setOnClickListener(v -> { ovSetFocusable(true); overlayInput.requestFocus(); showOvKeyboard(); });
        overlayInput.setOnEditorActionListener((v, id, ev) -> {
            if (id == android.view.inputmethod.EditorInfo.IME_ACTION_SEND) { doOvSend(); return true; }
            return false;
        });
        overlayCompose.addView(overlayInput, new android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        android.widget.TextView sendBtn = new android.widget.TextView(this);
        overlaySend = sendBtn;
        sendBtn.setText("➤"); sendBtn.setTextSize(19); sendBtn.setTextColor(0xFFFFFFFF);
        sendBtn.setGravity(android.view.Gravity.CENTER);
        android.graphics.drawable.GradientDrawable sb = new android.graphics.drawable.GradientDrawable();
        sb.setCornerRadius(dp(16)); sb.setColor(0xFFD97757);
        sendBtn.setBackground(sb);
        sendBtn.setPadding(dp(12), dp(6), dp(12), dp(6));
        android.widget.LinearLayout.LayoutParams sendlp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        sendlp.leftMargin = dp(8); overlayCompose.addView(sendBtn, sendlp);
        // Đang chạy → bấm nút = DỪNG (hiện hàng xác nhận, chống ấn nhầm); rảnh → GỬI tin
        sendBtn.setOnClickListener(v -> {
            if (ovRunning) { overlayBtnRow.setVisibility(android.view.View.GONE); overlayConfirmRow.setVisibility(android.view.View.VISIBLE); renderOverlay((android.view.WindowManager) getSystemService(WINDOW_SERVICE)); }
            else doOvSend();
        });
        card.addView(overlayCompose);

        // hàng dưới: nút KÉO đổi cỡ ở góc phải (gọn, không nền) — kèm nút ↔↕ trong ⚙ cho chắc
        android.widget.LinearLayout bottom = new android.widget.LinearLayout(this);
        bottom.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        bottom.setGravity(android.view.Gravity.CENTER_VERTICAL);
        android.widget.LinearLayout.LayoutParams botlp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.MATCH_PARENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        botlp.topMargin = dp(2); bottom.setLayoutParams(botlp);
        android.widget.TextView hint = new android.widget.TextView(this);
        hint.setText(I18n.t("kéo ⤡ góc để đổi cỡ")); hint.setTextColor(0x66FFFFFF); hint.setTextSize(10.5f);
        bottom.addView(hint, new android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        overlayResize = new android.widget.TextView(this);
        overlayResize.setText("⤡"); overlayResize.setTextColor(0xCCFFFFFF); overlayResize.setTextSize(22);
        overlayResize.setPadding(dp(14), dp(6), dp(4), dp(4));   // vùng chạm rộng, không nền
        overlayResize.setOnTouchListener(resizeListener(wm));
        bottom.addView(overlayResize);
        overlayBottom = bottom;
        card.addView(bottom);

        // ⚙ BÁNH RĂNG ở góc trên bên phải — bấm để mở bảng chỉnh (màu + độ mờ + cỡ)
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        root.addView(card, new android.widget.FrameLayout.LayoutParams(   // rộng LẤP ĐẦY root (để ⚙ luôn trên nền card); cao ÔM nội dung (không khoảng trống)
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                android.widget.FrameLayout.LayoutParams.WRAP_CONTENT));
        overlayBrand = null;
        // Hàng icon góc trên phải: ＋ (phiên mới) · ☰ (danh sách phiên) · ⚙ (chỉnh)
        android.widget.LinearLayout topIcons = new android.widget.LinearLayout(this);
        topIcons.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        topIcons.setGravity(android.view.Gravity.CENTER_VERTICAL);
        android.widget.TextView newIc = new android.widget.TextView(this);
        newIc.setText("＋"); newIc.setTextSize(17); newIc.setTextColor(0xFF0B3B2E);
        newIc.setGravity(android.view.Gravity.CENTER);
        newIc.setPadding(dp(9), dp(3), dp(9), dp(3));
        android.graphics.drawable.GradientDrawable newBg = new android.graphics.drawable.GradientDrawable();   // chip phiên-mới nổi bật
        newBg.setCornerRadius(dp(13)); newBg.setColor(0xFF34D399);
        newIc.setBackground(newBg);
        android.widget.LinearLayout.LayoutParams newLp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        newLp.rightMargin = dp(4); newIc.setLayoutParams(newLp);
        newIc.setOnClickListener(v -> {
            js("window.__ovNewSession&&window.__ovNewSession()");
            ovMsgs.clear(); ovStatus = ""; ovSessOpen = false;
            renderOverlay((android.view.WindowManager) getSystemService(WINDOW_SERVICE));
        });
        topIcons.addView(newIc);
        android.widget.TextView listIc = new android.widget.TextView(this);
        listIc.setText("☰"); listIc.setTextSize(18); listIc.setTextColor(0xFFECECEC);
        listIc.setPadding(dp(7), dp(6), dp(7), dp(6));
        listIc.setOnClickListener(v -> {
            ovSessOpen = !ovSessOpen;
            if (ovSessOpen) refreshSessions();
            renderOverlay((android.view.WindowManager) getSystemService(WINDOW_SERVICE));
        });
        topIcons.addView(listIc);
        overlayGear = new android.widget.TextView(this);
        overlayGear.setText("⚙"); overlayGear.setTextSize(20); overlayGear.setTextColor(0xFFECECEC);
        overlayGear.setPadding(dp(7), dp(6), dp(8), dp(6));
        overlayGear.setOnClickListener(v -> {
            ovCtrlOpen = !ovCtrlOpen;
            if (ovCtrlOpen) ovState = 2;   // mở bảng chỉnh thì bung về đầy đủ để thấy
            renderOverlay(wm);
        });
        topIcons.addView(overlayGear);
        overlayTopIcons = topIcons;
        android.widget.FrameLayout.LayoutParams blp = new android.widget.FrameLayout.LayoutParams(
                android.widget.FrameLayout.LayoutParams.WRAP_CONTENT, android.widget.FrameLayout.LayoutParams.WRAP_CONTENT);
        blp.gravity = android.view.Gravity.TOP | android.view.Gravity.END;
        blp.topMargin = dp(4); blp.rightMargin = dp(6);
        root.addView(topIcons, blp);

        overlayView = root;
        try { wm.addView(overlayView, overlayLp); } catch (Exception ignored) { }
    }

    /** Cho phép/không cho phép cửa sổ nổi nhận bàn phím (để gõ ô chat). */
    private void ovSetFocusable(boolean f) {
        if (overlayLp == null || overlayView == null) return;
        if (f) overlayLp.flags &= ~android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        else overlayLp.flags |= android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        try { ((android.view.WindowManager) getSystemService(WINDOW_SERVICE)).updateViewLayout(overlayView, overlayLp); } catch (Exception ignored) { }
    }
    private void showOvKeyboard() {
        try {
            android.view.inputmethod.InputMethodManager imm = (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null && overlayInput != null) imm.showSoftInput(overlayInput, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
        } catch (Exception ignored) { }
    }
    private void hideOvKeyboard() {
        try {
            android.view.inputmethod.InputMethodManager imm = (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null && overlayInput != null) imm.hideSoftInputFromWindow(overlayInput.getWindowToken(), 0);
        } catch (Exception ignored) { }
    }
    /** Gửi tin từ ô chat của bong bóng → vào JS (send) → agent chạy ngầm; tin stream hiện lại trên bong bóng. */
    private void doOvSend() {
        if (overlayInput == null) return;
        String t = overlayInput.getText().toString().trim();
        if (t.isEmpty()) return;
        js("window.__ovSend&&window.__ovSend(" + org.json.JSONObject.quote(t) + ")");
        overlayInput.setText("");
        overlayInput.clearFocus();
        hideOvKeyboard();
        ovSetFocusable(false);
    }
    /** Nạp danh sách phiên từ JS rồi dựng nút chọn phiên trong bong bóng. */
    private void refreshSessions() {
        if (ui == null || overlaySessList == null) return;
        ui.evaluateJavascript("(window.__ovSessions&&window.__ovSessions())||'[]'", value -> {
            final String json = jsStr(value);
            main.post(() -> {
                if (overlaySessList == null) return;
                overlaySessList.removeAllViews();
                boolean light = ovLight();
                int cText = light ? 0xFF161616 : 0xFFECECEC;
                try {
                    org.json.JSONArray a = new org.json.JSONArray(json == null ? "[]" : json);
                    for (int i = 0; i < a.length(); i++) {
                        org.json.JSONObject o = a.optJSONObject(i); if (o == null) continue;
                        final String id = o.optString("id");
                        android.widget.TextView row = new android.widget.TextView(this);
                        row.setText((o.optBoolean("active") ? "● " : (o.optBoolean("running") ? "⟳ " : "○ ")) + o.optString("title"));
                        row.setTextColor(cText); row.setTextSize(13);
                        row.setMaxLines(1); row.setEllipsize(android.text.TextUtils.TruncateAt.END);
                        row.setPadding(dp(4), dp(7), dp(4), dp(7));
                        row.setOnClickListener(v -> {
                            js("window.__ovSwitch&&window.__ovSwitch(" + org.json.JSONObject.quote(id) + ")");
                            ovSessOpen = false; ovMsgs.clear();
                            renderOverlay((android.view.WindowManager) getSystemService(WINDOW_SERVICE));
                        });
                        overlaySessList.addView(row);
                    }
                } catch (Exception ignored) { }
            });
        });
    }

    /** ô vuông chọn màu nền (Đen/Trắng) trong bảng chỉnh. */
    private android.widget.TextView swatch(int idx, int fill, android.view.WindowManager wm) {
        android.widget.TextView s = new android.widget.TextView(this);
        s.setWidth(dp(26)); s.setHeight(dp(26));
        android.graphics.drawable.GradientDrawable g = new android.graphics.drawable.GradientDrawable();
        g.setColor(fill); g.setCornerRadius(dp(7));
        g.setStroke(dp(ovBgIdx == idx ? 2 : 1), ovBgIdx == idx ? 0xFF8AB4F8 : 0x66888888);
        s.setBackground(g);
        android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(dp(26), dp(26));
        lp.leftMargin = dp(8); s.setLayoutParams(lp);
        s.setOnClickListener(v -> {
            ovBgIdx = idx; applyCardBg(); ovSavePrefs(); renderOverlay(wm);
            toast(I18n.t("Nền:") + " " + I18n.t(OV_BG_NAME[idx]));
        });
        overlaySwatch[idx] = s;
        return s;
    }

    /** nút chỉnh cỡ theo nấc (đáng tin hơn kéo): dw/dh là lượng thay đổi px. */
    private android.widget.TextView sizeBtn(String label, int dw, int dh, android.view.WindowManager wm) {
        android.widget.TextView b = new android.widget.TextView(this);
        b.setText(label); b.setTextColor(0xFFFFFFFF); b.setTextSize(13);
        b.setPadding(dp(11), dp(6), dp(11), dp(6));
        android.graphics.drawable.GradientDrawable g = new android.graphics.drawable.GradientDrawable();
        g.setColor(0x33FFFFFF); g.setCornerRadius(dp(9)); b.setBackground(g);
        android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(5); b.setLayoutParams(lp);
        b.setOnClickListener(v -> {
            ovW = Math.max(dp(170), Math.min(dp(400), ovW + dw));
            ovH = Math.max(dp(200), Math.min(dp(520), ovH + dh));
            renderOverlay(wm);
        });
        return b;
    }

    /** kéo để DI CHUYỂN cửa sổ; chạm (không kéo) thì chạy onTap. */
    private android.view.View.OnTouchListener moveTapListener(android.view.WindowManager wm, Runnable onTap) {
        return new android.view.View.OnTouchListener() {
            float dx, dy; int ox, oy; boolean moved;
            @Override public boolean onTouch(android.view.View v, android.view.MotionEvent e) {
                switch (e.getAction()) {
                    case android.view.MotionEvent.ACTION_DOWN:
                        dx = e.getRawX(); dy = e.getRawY(); ox = overlayLp.x; oy = overlayLp.y; moved = false; return true;
                    case android.view.MotionEvent.ACTION_MOVE:
                        float mx = e.getRawX() - dx, my = e.getRawY() - dy;
                        if (Math.abs(mx) + Math.abs(my) > dp(8)) moved = true;
                        overlayLp.x = (int) (ox + mx); overlayLp.y = (int) (oy + my);
                        try { wm.updateViewLayout(overlayView, overlayLp); } catch (Exception ignored) { }
                        return true;
                    case android.view.MotionEvent.ACTION_UP:
                        if (!moved && onTap != null) onTap.run();
                        return true;
                }
                return false;
            }
        };
    }

    private android.view.View.OnTouchListener dragOpenListener(android.view.WindowManager wm) {
        return new android.view.View.OnTouchListener() {
            float dx, dy; int ox, oy; boolean moved;
            @Override public boolean onTouch(android.view.View v, android.view.MotionEvent e) {
                switch (e.getAction()) {
                    case android.view.MotionEvent.ACTION_DOWN:
                        dx = e.getRawX(); dy = e.getRawY(); ox = overlayLp.x; oy = overlayLp.y; moved = false; return true;
                    case android.view.MotionEvent.ACTION_MOVE:
                        float mx = e.getRawX() - dx, my = e.getRawY() - dy;
                        if (Math.abs(mx) + Math.abs(my) > dp(8)) moved = true;
                        overlayLp.x = (int) (ox + mx); overlayLp.y = (int) (oy + my);
                        try { wm.updateViewLayout(overlayView, overlayLp); } catch (Exception ignored) { }
                        return true;
                    case android.view.MotionEvent.ACTION_UP:
                        if (!moved) bringToFront();   // kéo = di chuyển, chạm = mở app
                        return true;
                }
                return false;
            }
        };
    }

    private android.view.View.OnTouchListener resizeListener(android.view.WindowManager wm) {
        return new android.view.View.OnTouchListener() {
            @Override public boolean onTouch(android.view.View v, android.view.MotionEvent e) {
                switch (e.getAction()) {   // kéo đổi cỡ ở MỌI trạng thái (mini/thanh chỉ đổi bề rộng, đầy đủ đổi cả cao)
                    case android.view.MotionEvent.ACTION_DOWN:
                        v.getParent().requestDisallowInterceptTouchEvent(true);
                        return true;
                    case android.view.MotionEvent.ACTION_MOVE:
                        // BÁM NGÓN TAY: góc dưới-phải chạy đúng tới chỗ chạm (toạ độ tuyệt đối trên màn hình)
                        int[] loc = new int[2]; overlayView.getLocationOnScreen(loc);
                        ovW = Math.max(dp(170), Math.min(dp(420), (int) (e.getRawX() - loc[0])));
                        int wantMsgs = ovShown;
                        if (ovState == 2) {   // kéo dọc: đổi SỐ tin hiện; cửa sổ luôn ôm sát nội dung (không khoảng trống)
                            ovH = Math.max(dp(200), Math.min(dp(640), (int) (e.getRawY() - loc[1])));
                            wantMsgs = Math.max(1, Math.min(5, (ovH - dp(92)) / dp(58)));
                        }
                        if (wantMsgs != ovShown) {
                            renderOverlay(wm);   // số tin đổi → dựng lại
                        } else {
                            overlayLp.width = ovW;   // chỉ đổi bề rộng → cập nhật nhẹ, không dựng lại tin (đỡ giật)
                            try { wm.updateViewLayout(overlayView, overlayLp); } catch (Exception ignored) { }
                        }
                        return true;
                    case android.view.MotionEvent.ACTION_UP:
                    case android.view.MotionEvent.ACTION_CANCEL:
                        renderOverlay(wm);   // dựng lại số khối hợp với chiều cao mới, 1 lần khi thả
                        return true;
                }
                return false;
            }
        };
    }

    private void renderOverlay(android.view.WindowManager wm) {
        boolean light = ovLight();
        int cText = light ? 0xFF161616 : 0xFFECECEC;     // chữ chính
        int cMsg = light ? 0xFF2A2A2A : 0xFFDADADA;      // chữ tin nhắn
        int cDim = light ? 0x66000000 : 0x66FFFFFF;      // chữ mờ / gợi ý
        int cDiv = light ? 0x22000000 : 0x1AFFFFFF;      // đường kẻ ngăn cách
        overlayText.setText(ovStatus == null || ovStatus.isEmpty() ? I18n.t("Octopus — nhắn hoặc chọn phiên") : ovStatus);
        overlayText.setTextColor(cText);
        if (overlayGear != null) overlayGear.setTextColor(ovCtrlOpen ? 0xFF8AB4F8 : cText);
        if (overlayResize != null) overlayResize.setTextColor(cText);
        boolean full = ovState == 2, tiny = ovState == 0;   // chỉ 2 trạng thái: ĐẦY ĐỦ và TÍ HON
        // TÍ HON: chỉ vòng xoay + tiến trình kế hoạch (vd 0/6); mọi thứ khác ẩn
        if (overlayTiny != null) {
            overlayTiny.setVisibility(tiny ? android.view.View.VISIBLE : android.view.View.GONE);
            if (tiny && overlayTinyText != null) {
                String pr = planFraction(ovStatus);
                overlayTinyText.setText(pr.isEmpty() ? I18n.t("Đang chạy") : pr);
                overlayTinyText.setTextColor(cText);
            }
        }
        if (overlayHeader != null) overlayHeader.setVisibility(tiny ? android.view.View.GONE : android.view.View.VISIBLE);
        if (overlayGear != null) overlayGear.setVisibility(tiny ? android.view.View.GONE : android.view.View.VISIBLE);
        if (overlayTopIcons != null) overlayTopIcons.setVisibility(tiny ? android.view.View.GONE : android.view.View.VISIBLE);   // thu nhỏ → ẩn cả ＋ và ☰ (và ⚙)
        if (overlayBrand != null) overlayBrand.setVisibility(android.view.View.GONE);
        if (overlayCtrl != null) {
            overlayCtrl.setVisibility(full && ovCtrlOpen ? android.view.View.VISIBLE : android.view.View.GONE);
            for (int k = 0; k < 2; k++) {   // cập nhật viền ô chọn nền
                if (overlaySwatch[k] != null && overlaySwatch[k].getBackground() instanceof android.graphics.drawable.GradientDrawable)
                    ((android.graphics.drawable.GradientDrawable) overlaySwatch[k].getBackground())
                            .setStroke(dp(k == ovBgIdx ? 2 : 1), k == ovBgIdx ? 0xFF8AB4F8 : 0x66888888);
            }
        }
        if (!full) {                 // tí hon: ẩn nút & hàng xác nhận
            overlayBtnRow.setVisibility(android.view.View.GONE);
            overlayConfirmRow.setVisibility(android.view.View.GONE);
        } else if (overlayConfirmRow.getVisibility() == android.view.View.VISIBLE) {
            overlayBtnRow.setVisibility(android.view.View.GONE);   // đang hỏi xác nhận → giữ hàng xác nhận
        } else {
            overlayBtnRow.setVisibility(android.view.View.VISIBLE);
            overlayConfirmRow.setVisibility(android.view.View.GONE);
        }
        if (overlayBottom != null) overlayBottom.setVisibility(full ? android.view.View.VISIBLE : android.view.View.GONE);   // nút kéo chỉ khi đầy đủ
        // Mở danh sách phiên (☰) thì ẨN khung tin nhắn & ô chat để chỉ thấy danh sách (gọn, khỏi tràn — nhất là màn ngang).
        overlayMsgBox.setVisibility(full && !ovSessOpen ? android.view.View.VISIBLE : android.view.View.GONE);
        if (overlaySessList != null) overlaySessList.setVisibility(full && ovSessOpen ? android.view.View.VISIBLE : android.view.View.GONE);
        if (overlayCompose != null) overlayCompose.setVisibility(full && !ovSessOpen ? android.view.View.VISIBLE : android.view.View.GONE);
        if (overlayInput != null) { overlayInput.setTextColor(cText); overlayInput.setHintTextColor(cDim); }
        if (overlaySend != null) {   // nút gửi: đang chạy → ⏹ (đỏ) để DỪNG; rảnh → ➤ (cam) để GỬI
            overlaySend.setText(ovRunning ? "⏹" : "➤");
            if (overlaySend.getBackground() instanceof android.graphics.drawable.GradientDrawable)
                ((android.graphics.drawable.GradientDrawable) overlaySend.getBackground()).setColor(ovRunning ? 0xFFEF4444 : 0xFFD97757);
        }
        if (!full) { ovSessOpen = false; ovSetFocusable(false); }   // thu nhỏ → tắt bàn phím/focus
        if (full) {
            int maxMsgs = Math.max(1, Math.min(5, (ovH - dp(92)) / dp(58)));   // theo chiều cao (luôn ≥1)
            ovShown = maxMsgs;
            overlayMsgBox.removeAllViews();
            int start = Math.max(0, ovMsgs.size() - maxMsgs);
            for (int i = start; i < ovMsgs.size(); i++) {
                if (i > start) {   // đường kẻ ngăn cách giữa các tin cho dễ đọc
                    android.view.View div = new android.view.View(this);
                    android.widget.LinearLayout.LayoutParams dl = new android.widget.LinearLayout.LayoutParams(
                            android.widget.LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, dp(1) / 2));
                    div.setLayoutParams(dl); div.setBackgroundColor(cDiv);
                    overlayMsgBox.addView(div);
                }
                String msg = ovMsgs.get(i);
                int nl = msg.indexOf('\n');
                if (nl >= 0) {   // khối "mô tả + lệnh": tách 2 dòng, chừa KHOẢNG NHỎ giữa cho dễ nhìn
                    android.widget.TextView d = new android.widget.TextView(this);
                    d.setText(msg.substring(0, nl)); d.setTextColor(cMsg); d.setTextSize(12.5f);   // cùng màu với lệnh, không làm mờ
                    d.setLineSpacing(0, 1.1f); d.setMaxLines(2); d.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    d.setPadding(dp(2), dp(6), dp(2), dp(2));
                    overlayMsgBox.addView(d);
                    android.widget.TextView c = new android.widget.TextView(this);
                    c.setText(msg.substring(nl + 1)); c.setTextColor(cMsg); c.setTextSize(12.5f);
                    c.setLineSpacing(0, 1.1f); c.setMaxLines(2); c.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    c.setPadding(dp(2), dp(4), dp(2), dp(6));   // topMargin nhỏ = khoảng cách với dòng mô tả
                    overlayMsgBox.addView(c);
                } else {
                    android.widget.TextView t = new android.widget.TextView(this);
                    t.setText(msg); t.setTextColor(cMsg); t.setTextSize(12.5f);
                    t.setLineSpacing(0, 1.12f);
                    t.setMaxLines(4); t.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    t.setPadding(dp(2), dp(6), dp(2), dp(6));
                    overlayMsgBox.addView(t);
                }
            }
            if (ovMsgs.isEmpty()) {
                android.widget.TextView t = new android.widget.TextView(this);
                t.setText(I18n.t("(chưa có tin nhắn)")); t.setTextColor(cDim); t.setTextSize(12);
                overlayMsgBox.addView(t);
            }
        }
        overlayLp.width = tiny ? android.view.WindowManager.LayoutParams.WRAP_CONTENT : ovW;   // tí hon ôm sát; đầy đủ theo bề rộng đã chọn
        overlayLp.height = android.view.WindowManager.LayoutParams.WRAP_CONTENT;   // LUÔN ôm sát nội dung — không khoảng trống thừa
        try { wm.updateViewLayout(overlayView, overlayLp); } catch (Exception ignored) { }
    }

    /** Người dùng đổi ngôn ngữ giao diện: cập nhật chữ cố định của trình duyệt; cửa sổ nổi dựng lại theo ngôn ngữ mới. */
    void onI18nChanged() {
        try { if (browser != null) browser.relabel(); } catch (Exception ignored) { }
        try { if (overlayView != null && !FG) { String keep = ovStatus; hideOverlay(); ovStatus = keep; } } catch (Exception ignored) { }
    }

    void hideOverlay() {
        main.post(() -> {
            if (overlayView == null) return;
            try { ((android.view.WindowManager) getSystemService(WINDOW_SERVICE)).removeView(overlayView); } catch (Exception ignored) { }
            overlayView = null; overlayText = null; overlayBrand = null; overlayGear = null; overlaySend = null; overlayHeader = null; overlayTiny = null; overlayTopIcons = null; overlayTinyText = null; overlayMsgBox = null; overlayBtnRow = null; overlayConfirmRow = null; overlayResize = null; overlayBottom = null; overlayCtrl = null; overlayCard = null; overlayCardBg = null;
        });
    }

    void bringToFront() {
        try {
            startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        } catch (Exception ignored) { }
    }

    // ── Native tự kéo overlay khi chạy NỀN (timer JS của WebView bị bóp sau một lúc → overlay đứng) ──
    private final Runnable ovPollR = new Runnable() {
        @Override public void run() {
            if (!ovPolling) return;
            try {
                ui.evaluateJavascript("(window.__ovPayload&&window.__ovPayload())||''", value -> {
                    String p = jsStr(value);
                    boolean running = p != null && p.contains("\"running\":true");
                    boolean always = ovAlways || (p != null && p.contains("\"always\":true"));   // native tự nhớ (JS có thể treo khi nền)
                    if (!running && !always) { stopOvPoll(); hideOverlay(); return; }   // rảnh & không bật luôn-hiện → tắt
                    if (p == null || p.isEmpty()) p = "{\"status\":\"\",\"running\":false,\"always\":true,\"msgs\":[]}";   // JS treo → vẫn hiện bong bóng rảnh
                    // thông báo tiến độ (hiện cả ở màn Cài đặt / app chặn bong bóng nổi)
                    String st = ""; try { st = new org.json.JSONObject(p).optString("status", ""); } catch (Exception ignored) {}
                    progressNotif(st, running && !uiForeground);
                    if (overlayInput != null && overlayInput.hasFocus()) return;   // đang gõ chat → đừng vẽ lại kẻo rớt bàn phím
                    if (!uiForeground) showOverlay(p); else hideOverlay();   // chỉ hiện khi app ở nền
                });
            } catch (Exception ignored) { }
            if (ovPolling) main.postDelayed(this, 700);   // nhịp cố định, không bị throttle như timer JS
        }
    };
    private void startOvPoll() { if (ovPolling) return; ovPolling = true; main.post(ovPollR); }
    private void stopOvPoll() { ovPolling = false; main.removeCallbacks(ovPollR); }
    /** Giải mã chuỗi JSON mà evaluateJavascript trả về (bị bọc nháy + escape). */
    private String jsStr(String v) {
        if (v == null || v.equals("null")) return "";
        try { Object o = new org.json.JSONTokener(v).nextValue(); return (o instanceof String) ? (String) o : v; }
        catch (Exception e) { return v; }
    }

    private android.widget.TextView pill(String label, int color) {
        android.widget.TextView t = new android.widget.TextView(this);
        t.setText(label);
        t.setTextColor(0xFFFFFFFF);
        t.setTextSize(12);
        t.setPadding(dp(12), dp(6), dp(12), dp(6));
        android.graphics.drawable.GradientDrawable g = new android.graphics.drawable.GradientDrawable();
        g.setColor(color); g.setCornerRadius(dp(16));
        t.setBackground(g);
        android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(
                android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(6);
        t.setLayoutParams(lp);
        return t;
    }

    /** Thông báo cho người dùng (xong việc dài, hoặc cần quyết định) — hiện cả khi app chạy nền. */
    static final int PROGRESS_NOTIF_ID = 0x0C701;
    /** Thông báo TIẾN ĐỘ đang chạy — hiện ở MỌI nơi (kể cả màn Cài đặt / app chặn bong bóng nổi). */
    void progressNotif(String status, boolean show) {
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (!show) { nm.cancel(PROGRESS_NOTIF_ID); return; }
            String ch = "octopus-progress";
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                android.app.NotificationChannel c = new android.app.NotificationChannel(ch, I18n.t("Octopus tiến độ"), android.app.NotificationManager.IMPORTANCE_LOW);
                c.setShowBadge(false);
                nm.createNotificationChannel(c);
            }
            String txt = status == null || status.isEmpty() ? I18n.t("Đang làm việc…") : status;
            Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            android.app.PendingIntent pi = android.app.PendingIntent.getActivity(this, 1, open,
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);
            android.app.Notification n = new android.app.Notification.Builder(this, ch)
                    .setSmallIcon(android.R.drawable.ic_popup_sync)
                    .setContentTitle(I18n.t("🐙 Octopus đang điều khiển"))
                    .setContentText(txt)
                    .setStyle(new android.app.Notification.BigTextStyle().bigText(txt))
                    .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(pi).build();
            nm.notify(PROGRESS_NOTIF_ID, n);
        } catch (Exception ignored) { }
    }

    void notifyUser(String title, String text) {
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            String ch = "octopus-alerts";
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                android.app.NotificationChannel c = new android.app.NotificationChannel(ch, I18n.t("Octopus thông báo"), android.app.NotificationManager.IMPORTANCE_HIGH);
                nm.createNotificationChannel(c);
            }
            Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            android.app.PendingIntent pi = android.app.PendingIntent.getActivity(this, 0, open,
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);
            android.app.Notification n = new android.app.Notification.Builder(this, ch)
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title == null || title.isEmpty() ? "Octopus" : title)
                    .setContentText(text == null ? "" : text)
                    .setStyle(new android.app.Notification.BigTextStyle().bigText(text == null ? "" : text))
                    .setAutoCancel(true).setContentIntent(pi).build();
            nm.notify((int) (System.currentTimeMillis() & 0x7fffffff), n);
        } catch (Exception ignored) {
        }
    }

    // ── chế độ hiển thị trình duyệt: hidden | half | full ───────────────
    void applyMode(String mode) {
        browserMode = mode;
        LinearLayout.LayoutParams up = (LinearLayout.LayoutParams) ui.getLayoutParams();
        switch (mode) {
            case "full":
                ui.setVisibility(View.GONE);
                divider.setVisibility(View.GONE);
                browser.setVisibility(View.VISIBLE);
                break;
            case "half":
                ui.setVisibility(View.VISIBLE);
                divider.setVisibility(View.VISIBLE);
                browser.setVisibility(View.VISIBLE);
                up.weight = 1f;
                break;
            default:
                browserMode = "hidden";
                ui.setVisibility(View.VISIBLE);
                divider.setVisibility(View.GONE);
                browser.setVisibility(View.GONE);
                up.weight = 1f;
        }
        ui.setLayoutParams(up);
        browser.setModeIcon(browserMode);
        js("window.__browserMode&&window.__browserMode(" + JSONObject.quote(browserMode) + ")");
    }

    void setBrowserMode(String mode) {
        main.post(() -> {
            if ("toggle".equals(mode)) applyMode("hidden".equals(browserMode) ? "half" : "hidden");
            else applyMode(mode);
        });
    }

    void toggleFull() {
        applyMode("full".equals(browserMode) ? "half" : "full");
    }

    void openInBrowser(String url) {
        main.post(() -> {
            if ("hidden".equals(browserMode)) applyMode("half");
            browser.load(BrowserPane.normalize(url));
        });
    }

    /**
     * Agent bắt đầu dùng trình duyệt. show=false khi người dùng đã bấm ✕ trong đoạn chat này:
     * trình duyệt chạy ngầm, chỉ hiện lại khi người dùng tự bấm biểu tượng 🌐.
     */
    void agentUsingBrowser(boolean show) {
        main.post(() -> {
            if (!show) {
                if ("hidden".equals(browserMode)) js("window.__browserBg&&window.__browserBg(true)");
                return;
            }
            if ("hidden".equals(browserMode)) applyMode("half");
            browser.showAgentBanner();
        });
    }

    /** Người dùng tự ẩn trình duyệt (✕ hoặc nút Quay lại) → báo giao diện để đoạn chat hiện tại chạy trình duyệt ngầm. */
    void userHidBrowser() {
        applyMode("hidden");
        js("window.__browserUser&&window.__browserUser('hidden')");
    }

    /** Nút 🐙 trên thanh trình duyệt: đưa trang hiện tại vào ô chat Home. */
    void askAboutPage() {
        if (browser.agentBlocked()) { toast(I18n.t("Thẻ đang khoá 🔒 — mở khoá thẻ nếu muốn hỏi AI về trang này")); return; }
        String title = browser.web.getTitle();
        String url = browser.web.getUrl();
        if (url == null || url.equals("about:blank")) return;
        if ("full".equals(browserMode)) applyMode("half");
        String text = "Về trang đang mở (" + (title == null ? "" : title) + " — " + url + "): ";
        js("window.__prefill&&window.__prefill(" + JSONObject.quote(text) + ")");
    }

    // ── chia sẻ từ app khác ─────────────────────────────────────────────
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleShare(intent);
        handleScheduled(intent);
    }

    volatile String pendingScheduled;   // JS đọc qua Host.pendingScheduled() khi khởi động

    /** Nhận yêu cầu chạy theo lịch: chạy ngay nếu giao diện đã sẵn sàng, nếu chưa thì để JS đọc lúc khởi động. */
    private void handleScheduled(Intent intent) {
        if (intent == null) return;
        String prompt = intent.getStringExtra("sched_prompt");
        if (prompt == null || prompt.isEmpty()) return;
        String name = intent.getStringExtra("sched_name");
        String sid = intent.getStringExtra("sched_id");
        intent.removeExtra("sched_prompt");
        try {
            pendingScheduled = new JSONObject().put("id", sid == null ? "" : sid).put("name", name == null ? "" : name).put("prompt", prompt).toString();
        } catch (Exception ignored) {
        }
        // JS tự đọc (và xoá) qua Host.pendingScheduled() lúc khởi động và khi app hiện lại
        js("document.dispatchEvent(new Event('visibilitychange'))");
    }

    /** JS lấy yêu cầu chạy-theo-lịch còn treo, rồi xoá để không chạy lại. */
    String takePendingScheduled() {
        String s = pendingScheduled;
        pendingScheduled = null;
        return s;
    }

    private void handleShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (text == null) return;
        String t = text.trim();
        if (t.matches("^https?://\\S+$")) openInBrowser(t);
        main.postDelayed(() -> js("window.__prefill&&window.__prefill(" + JSONObject.quote(t + "\n") + ")"), 900);
    }

    // ── quyền bộ nhớ (để Linux thấy /sdcard) ────────────────────────────
    void requestStorage() {
        main.post(() -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                try {
                    startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName())));
                    return;
                } catch (Exception ignored) {
                }
            }
            requestPermissions(new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE, android.Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        uiForeground = true; FG = true;
        stopOvPoll();       // về app → không cần cửa sổ nổi nữa
        hideOverlay();
        progressNotif(null, false);   // về app → gỡ thông báo tiến độ
        js("window.__resumed&&window.__resumed()");
    }

    @Override
    protected void onPause() {
        super.onPause();
        uiForeground = false; FG = false;
        if (canOverlay()) startOvPoll();   // ra nền → native tự kéo tin mới nhất (tự tắt nếu không còn tác vụ chạy)
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_STORAGE) {
            boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            toast(I18n.t(ok ? "Linux đã có thể truy cập bộ nhớ máy (/sdcard)" : "Chưa cấp quyền bộ nhớ"));
            js("window.__resumed&&window.__resumed()");
        }
    }

    // ── giọng nói ───────────────────────────────────────────────────────
    void listen(String lang) {
        main.post(() -> {
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang == null || lang.isEmpty() ? "vi-VN" : lang);
            i.putExtra(RecognizerIntent.EXTRA_PROMPT, I18n.t("Nói với Octopus…"));
            try {
                startActivityForResult(i, REQ_SPEECH);
            } catch (ActivityNotFoundException e) {
                toast(I18n.t("Thiết bị chưa có dịch vụ nhận dạng giọng nói"));
            }
        });
    }

    void speak(String text) {
        if (!ttsReady || text == null) return;
        String t = text.length() > 3500 ? text.substring(0, 3500) : text;
        tts.speak(t, TextToSpeech.QUEUE_FLUSH, null, "octo");
    }

    void stopSpeaking() {
        if (ttsReady) tts.stop();
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == BrowserFiles.REQ_FILE) files.onResult(res, data);
        if (req == REQ_SPEECH && res == RESULT_OK && data != null) {
            ArrayList<String> r = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (r != null && !r.isEmpty()) js("window.__speech&&window.__speech(" + JSONObject.quote(r.get(0)) + ")");
        }
        if (req == REQ_PROJECTION) {
            String id = pendingCapReqId; pendingCapReqId = null;
            boolean ok = res == RESULT_OK && data != null;
            if (ok) { CaptureService.start(this); screenCap.setToken(res, data); }   // FGS mediaProjection chạy TRƯỚC để projection sống khi ra nền
            if (id != null) js("__native.capPerm(" + JSONObject.quote(id) + ",{\"ok\":" + ok + "})");
        }
    }

    void openExternal(String url) {
        main.post(() -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (Exception e) {
                toast(I18n.t("Không mở được:") + " " + url);
            }
        });
    }

    /** Mở một app hoặc màn hình Cài đặt bằng Intent của chính app — CHẠY ĐƯỢC KHÔNG CẦN ROOT
     *  (khác với `am start`/`monkey` qua android_shell vốn bị chặn quyền ở uid app).
     *  target: tên gói (com.x.y), một action (android.settings.X), hoặc từ khoá (bluetooth/wifi/settings/tên app). */
    boolean launchApp(String target) {
        if (target == null) return false;
        final String t = target.trim();
        if (t.isEmpty()) return false;
        try {
            String action = settingsAction(t);
            if (action != null) { startActivity(new Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return true; }
            if (t.contains(".") && !t.contains(" ")) {   // tên gói
                Intent i = getPackageManager().getLaunchIntentForPackage(t);
                if (i != null) { i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); startActivity(i); return true; }
            }
            // theo TÊN hiển thị của app
            Intent main0 = new Intent(Intent.ACTION_MAIN); main0.addCategory(Intent.CATEGORY_LAUNCHER);
            java.util.List<android.content.pm.ResolveInfo> apps = getPackageManager().queryIntentActivities(main0, 0);
            String tl = t.toLowerCase();
            android.content.pm.ResolveInfo best = null;
            for (android.content.pm.ResolveInfo ri : apps) {
                String label = ri.loadLabel(getPackageManager()).toString().toLowerCase();
                if (label.equals(tl)) { best = ri; break; }
                if (best == null && label.contains(tl)) best = ri;
            }
            if (best != null) {
                Intent i = getPackageManager().getLaunchIntentForPackage(best.activityInfo.packageName);
                if (i != null) { i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); startActivity(i); return true; }
            }
        } catch (Exception ignored) { }
        return false;
    }

    /** Ánh xạ từ khoá → action màn hình Cài đặt (mở trực tiếp được, không cần root). */
    private String settingsAction(String t) {
        String s = t.toLowerCase();
        if (s.startsWith("android.settings.")) return s;
        switch (s) {
            case "settings": case "cài đặt": case "cai dat": return android.provider.Settings.ACTION_SETTINGS;
            case "bluetooth": return android.provider.Settings.ACTION_BLUETOOTH_SETTINGS;
            case "wifi": case "wi-fi": return android.provider.Settings.ACTION_WIFI_SETTINGS;
            case "mạng": case "network": case "wireless": return android.provider.Settings.ACTION_WIRELESS_SETTINGS;
            case "location": case "vị trí": case "gps": return android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS;
            case "display": case "màn hình": return android.provider.Settings.ACTION_DISPLAY_SETTINGS;
            case "sound": case "âm thanh": return android.provider.Settings.ACTION_SOUND_SETTINGS;
            case "apps": case "ứng dụng": return android.provider.Settings.ACTION_APPLICATION_SETTINGS;
            case "data": case "dữ liệu": return android.provider.Settings.ACTION_DATA_ROAMING_SETTINGS;
            case "nfc": return android.provider.Settings.ACTION_NFC_SETTINGS;
            case "airplane": case "máy bay": return android.provider.Settings.ACTION_AIRPLANE_MODE_SETTINGS;
            default: return null;
        }
    }

    // ── Điều khiển điện thoại không cần root ────────────────────────────
    /** Mở màn hình Cài đặt › Trợ năng để người dùng bật dịch vụ Octopus. */
    void openA11ySettings() {
        main.post(() -> {
            try {
                startActivity(new Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception e) {
                toast(I18n.t("Mở Cài đặt › Trợ năng để bật Octopus"));
            }
        });
    }

    /** Xin quyền chụp màn hình (hộp hệ thống). Kết quả: __native.capPerm(id, {ok}). */
    void requestProjection(String reqId) {
        main.post(() -> {
            try {
                android.media.projection.MediaProjectionManager mpm =
                        (android.media.projection.MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                if (mpm == null) { js("__native.capPerm(" + JSONObject.quote(reqId) + ",{\"ok\":false})"); return; }
                pendingCapReqId = reqId;
                bringToFront();   // đưa Octopus ra trước để hộp xin quyền CHẮC CHẮN hiện (kể cả khi đang ở trong game)
                main.postDelayed(() -> {
                    try { startActivityForResult(mpm.createScreenCaptureIntent(), REQ_PROJECTION); }
                    catch (Exception e) { js("__native.capPerm(" + JSONObject.quote(reqId) + ",{\"ok\":false})"); }
                }, 280);
            } catch (Exception e) {
                js("__native.capPerm(" + JSONObject.quote(reqId) + ",{\"ok\":false})");
            }
        });
    }

    @Override
    public void onBackPressed() {
        if (!"hidden".equals(browserMode)) {
            if (browser.web.canGoBack()) browser.web.goBack();
            else userHidBrowser();
            return;
        }
        ui.evaluateJavascript("window.__onBack?window.__onBack():false", v -> {
            if (!"true".equals(v)) moveTaskToBack(true);   // giữ app sống để agent đang chạy không bị dừng
        });
    }

    android.net.wifi.WifiManager.MulticastLock mcast;

    /** Android lọc gói multicast trên Wi-Fi nếu app không giữ khoá này → công cụ tìm thiết bị LAN (ONVIF, SSDP, mDNS) không nhận được trả lời. */
    void acquireMulticast() {
        try {
            android.net.wifi.WifiManager wm = (android.net.wifi.WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            if (wm == null) return;
            mcast = wm.createMulticastLock("octopus-lan");
            mcast.setReferenceCounted(false);
            mcast.acquire();
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onDestroy() {
        try { if (mcast != null && mcast.isHeld()) mcast.release(); } catch (Exception ignored) { }
        try { if (screenCap != null) screenCap.revoke(); } catch (Exception ignored) { }
        hideOverlay();
        if (instance == this) instance = null;
        if (tts != null) tts.shutdown();
        super.onDestroy();
    }
}
