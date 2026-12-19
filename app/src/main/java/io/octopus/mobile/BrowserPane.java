package io.octopus.mobile;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.text.InputType;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Trình duyệt tích hợp đa THẺ.
 *  - Thẻ #1 (chính): của agent, KHÔNG khoá, KHÔNG đóng được.
 *  - Thẻ người dùng tạo (nút ＋) mặc định KHOÁ (riêng tư) — agent không đọc/đóng/khoá được.
 *  - Agent tự mở/đóng/chuyển thẻ (tối đa 10 thẻ), trừ thẻ khoá; agent luôn làm việc trên thẻ không khoá. */
@SuppressLint("SetJavaScriptEnabled")
public class BrowserPane extends LinearLayout {
    static final int MAX_TABS = 10;
    final MainActivity act;
    WebView web;                 // thẻ đang HIỂN THỊ (thanh địa chỉ thao tác trên thẻ này)
    WebView mainTab;             // thẻ #1 của agent — không khoá, không đóng
    WebView agentTab;            // thẻ agent đang làm việc (mặc định = mainTab)
    final EditText url;
    final ProgressBar progress;
    final TextView banner;
    final TextView modeBtn;
    final String agentJs;
    final LinearLayout bar;
    final GradientDrawable urlBg;
    final java.util.List<TextView> buttons = new ArrayList<>();
    final FrameLayout webHolder;
    final LinearLayout tabStrip;
    final HorizontalScrollView tabScroll;
    final List<WebView> tabs = new ArrayList<>();
    final java.util.Set<WebView> locked = new java.util.HashSet<>();
    final java.util.Set<WebView> desktop = new java.util.HashSet<>();   // thẻ đang xem bản "trang web cho máy tính"
    final java.util.Map<WebView, Integer> tabNo = new java.util.HashMap<>();
    static final String DESKTOP_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
    TextView deskBtn;
    int nextNo = 1;
    volatile boolean loading = false;
    volatile int finished = 0;
    volatile String curUrl = "about:blank";
    volatile String userAgent = "";
    volatile String curTitle = "";
    private final Runnable hideBanner;

    BrowserPane(MainActivity a) {
        super(a);
        act = a;
        setOrientation(VERTICAL);

        tabStrip = new LinearLayout(a);
        tabStrip.setOrientation(HORIZONTAL);
        tabStrip.setGravity(Gravity.CENTER_VERTICAL);
        tabScroll = new HorizontalScrollView(a);
        tabScroll.setHorizontalScrollBarEnabled(false);
        tabScroll.addView(tabStrip, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        tabScroll.setPadding(0, a.dp(4), 0, a.dp(2));
        addView(tabScroll, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, a.dp(40)));

        bar = new LinearLayout(a);
        bar.setOrientation(HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(a.dp(4), a.dp(2), a.dp(4), a.dp(2));
        bar.addView(button("←", v -> nav(-1)));
        bar.addView(button("→", v -> nav(1)));

        url = new EditText(a);
        url.setSingleLine(true);
        url.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        url.setHint(I18n.t("Tìm kiếm hoặc nhập địa chỉ"));
        url.setSelectAllOnFocus(true);
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setImeOptions(EditorInfo.IME_ACTION_GO);
        url.setPadding(a.dp(12), 0, a.dp(12), 0);
        urlBg = new GradientDrawable();
        urlBg.setCornerRadius(a.dp(18));
        url.setBackground(urlBg);
        url.setOnEditorActionListener((v, id, ev) -> {
            if (id == EditorInfo.IME_ACTION_GO || (ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER)) {
                load(normalize(url.getText().toString()));
                url.clearFocus();
                InputMethodManager imm = (InputMethodManager) a.getSystemService(Context.INPUT_METHOD_SERVICE);
                imm.hideSoftInputFromWindow(url.getWindowToken(), 0);
                return true;
            }
            return false;
        });
        url.setOnFocusChangeListener((v, has) -> { if (has) { url.setText("about:blank".equals(curUrl) ? "" : curUrl); url.selectAll(); } else showUrl(curUrl); });
        LayoutParams ulp = new LayoutParams(0, a.dp(36), 1f);
        ulp.setMargins(a.dp(4), 0, a.dp(4), 0);
        bar.addView(url, ulp);
        bar.addView(button("↻", v -> nav(0)));
        deskBtn = button("🖥", v -> toggleDesktop(web));   // bật/tắt "trang web cho máy tính"
        bar.addView(deskBtn);
        bar.addView(button("🐙", v -> act.askAboutPage()));
        modeBtn = button("⤢", v -> act.toggleFull());
        bar.addView(modeBtn);
        bar.addView(button("✕", v -> closeByUser()));
        addView(bar, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        progress = new ProgressBar(a, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setVisibility(INVISIBLE);
        addView(progress, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, a.dp(3)));

        banner = new TextView(a);
        banner.setText("🐙  " + I18n.t("Octopus đang dùng trình duyệt"));
        banner.setTextColor(0xFFFFFFFF);
        banner.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        banner.setBackgroundColor(0xFFD97757);
        banner.setPadding(a.dp(12), a.dp(5), a.dp(12), a.dp(5));
        banner.setVisibility(GONE);
        addView(banner, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        hideBanner = () -> banner.setVisibility(GONE);

        webHolder = new FrameLayout(a);
        addView(webHolder, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        agentJs = readAsset(a, "browser/oc_agent.js");
        mainTab = newTab("about:blank", false);   // thẻ #1 của agent
        agentTab = mainTab;
        applyTheme(a.dark);
    }

    // ───────────────────────── Quản lý THẺ ─────────────────────────
    private WebView makeWeb() {
        final WebView w = new WebView(act);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setMediaPlaybackRequiresUserGesture(true);
        if (userAgent.isEmpty()) userAgent = s.getUserAgentString();
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, true);
        w.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme();
                if (scheme.equals("http") || scheme.equals("https") || scheme.equals("about") || scheme.equals("data") || scheme.equals("blob")) return false;
                // Bản 232: KHÔNG cho trang web tự chuyển sang ứng dụng khác (vd tiktok.com tự mở app TikTok).
                // intent:// có link dự phòng http(s) → mở link đó ngay trong trình duyệt; còn lại thì chặn.
                if (scheme.equals("intent")) {
                    try {
                        Intent i = Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME);
                        String fb = i.getStringExtra("browser_fallback_url");
                        if (fb != null && (fb.startsWith("http://") || fb.startsWith("https://"))) { view.loadUrl(fb); return true; }
                    } catch (Exception ignored) {
                    }
                    blockedExternal(scheme);
                    return true;
                }
                // Gọi điện / email / SMS / bản đồ: chỉ khi CHÍNH người dùng bấm (không cho trang tự mở)
                boolean basic = scheme.equals("tel") || scheme.equals("mailto") || scheme.equals("sms") || scheme.equals("smsto") || scheme.equals("geo");
                if (basic && req.hasGesture()) {
                    try { act.startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {
                    }
                    return true;
                }
                blockedExternal(scheme);
                return true;
            }
            @Override
            public void onPageStarted(WebView view, String u, Bitmap favicon) {
                if (view != web) return;
                loading = true; curUrl = u;
                showUrl(u);
            }
            @Override
            public void onPageCommitVisible(WebView view, String u) { view.evaluateJavascript(BrowserFiles.PAGE_HOOK, null); if (desktop.contains(view)) view.evaluateJavascript(DESKTOP_VIEWPORT, null); }
            @Override
            public void onPageFinished(WebView view, String u) {
                view.evaluateJavascript(BrowserFiles.PAGE_HOOK, null);
                if (desktop.contains(view)) view.evaluateJavascript(DESKTOP_VIEWPORT, null);
                if (view == web) { loading = false; curUrl = u; curTitle = view.getTitle() == null ? "" : view.getTitle(); finished++; showUrl(u); }
                renderTabs();
            }
        });
        w.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int p) {
                if (view != web) return;
                progress.setProgress(p);
                progress.setVisibility(p >= 100 ? INVISIBLE : VISIBLE);
            }
            @Override
            public void onReceivedTitle(WebView view, String title) {
                if (view == web) curTitle = title == null ? "" : title;
                renderTabs();
            }
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                return act.files.onChooser(cb, params);
            }
        });
        w.setDownloadListener((u, ua, cd, mime, len) -> act.files.start(u, ua, cd, mime, null));
        w.addJavascriptInterface(act.files.blobSink, "__octoBlob");
        return w;
    }

    /** Mở một THẺ mới (nếu chưa đạt 10). locked=true → thẻ riêng tư. Trả WebView thẻ, hoặc null nếu đầy. */
    WebView newTab(String u, boolean lock) {
        if (tabs.size() >= MAX_TABS) return null;
        WebView w = makeWeb();
        tabs.add(w);
        tabNo.put(w, nextNo++);
        if (lock) locked.add(w);
        if (prefDesktop()) { desktop.add(w); w.getSettings().setUserAgentString(DESKTOP_UA); }   // bản 232: thẻ mới theo lựa chọn đã lưu (mặc định: bản máy tính)
        webHolder.addView(w, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setActive(w);
        w.loadUrl(u == null || u.isEmpty() ? "about:blank" : u);
        return w;
    }

    void setActive(WebView w) {
        if (w == null || !tabs.contains(w)) return;
        web = w;
        for (WebView t : tabs) t.setVisibility(t == w ? VISIBLE : GONE);
        curUrl = w.getUrl() == null ? "about:blank" : w.getUrl();
        curTitle = w.getTitle() == null ? "" : w.getTitle();
        showUrl(curUrl);
        updateDeskBtn();
        renderTabs();
    }

    /** Bật/tắt "trang web cho máy tính" (đổi User-Agent desktop + tải lại) cho thẻ w. */
    void toggleDesktop(WebView w) {
        if (w == null) return;
        boolean on = !desktop.contains(w);
        if (on) { desktop.add(w); w.getSettings().setUserAgentString(DESKTOP_UA); }
        else { desktop.remove(w); w.getSettings().setUserAgentString(null); }   // null → về UA mặc định (bản di động)
        try { act.getSharedPreferences(PREFS, 0).edit().putBoolean("desktop", on).apply(); } catch (Exception ignored) {
        }   // nhớ lựa chọn cho các thẻ mở sau
        w.getSettings().setUseWideViewPort(true);
        w.getSettings().setLoadWithOverviewMode(true);
        updateDeskBtn();
        w.reload();
    }
    static final String PREFS = "octopus_browser";
    /** Chế độ trang cho máy tính mặc định cho thẻ mới (đã lưu; lần đầu = BẬT). */
    boolean prefDesktop() {
        try { return act.getSharedPreferences(PREFS, 0).getBoolean("desktop", true); } catch (Exception e) { return true; }
    }
    /** Trang thiết kế cho di động khai báo viewport width=device-width → ở chế độ máy tính bị cắt/vỡ bố cục.
     *  Ép viewport rộng 1280px để WebView thu nhỏ vừa màn hình, hiện ĐỦ trang (vẫn phóng to được). */
    static final String DESKTOP_VIEWPORT = "(function(){try{var m=document.querySelector('meta[name=viewport]');"
        + "if(!m){m=document.createElement('meta');m.name='viewport';(document.head||document.documentElement).appendChild(m);}"
        + "var c='width=1280, minimum-scale=0.1, maximum-scale=5, user-scalable=yes';if(m.getAttribute('content')!==c)m.setAttribute('content',c);}catch(e){}})();";
    private long lastBlockToast = 0;
    /** Báo ngắn khi chặn trang tự mở ứng dụng ngoài. */
    void blockedExternal(String scheme) {
        long now = System.currentTimeMillis();
        if (now - lastBlockToast < 3000) return;
        lastBlockToast = now;
        try { android.widget.Toast.makeText(act, I18n.t("Đã chặn trang tự mở ứng dụng ngoài (") + scheme + ")", android.widget.Toast.LENGTH_SHORT).show(); } catch (Exception ignored) {
        }
    }
    private void updateDeskBtn() {
        if (deskBtn != null) deskBtn.setText(web != null && desktop.contains(web) ? "📱" : "🖥");
    }

    /** Đóng thẻ. byAgent=true: agent KHÔNG được đóng thẻ chính hoặc thẻ khoá. */
    boolean closeTab(WebView w, boolean byAgent) {
        if (w == null || !tabs.contains(w)) return false;
        if (w == mainTab) return false;                       // thẻ chính không đóng được
        if (byAgent && locked.contains(w)) return false;      // agent không đóng thẻ khoá của người dùng
        int i = tabs.indexOf(w);
        tabs.remove(w); locked.remove(w); desktop.remove(w); tabNo.remove(w);
        webHolder.removeView(w);
        try { w.loadUrl("about:blank"); w.destroy(); } catch (Exception ignored) {}
        if (agentTab == w) agentTab = mainTab;
        if (web == w) setActive(tabs.get(Math.max(0, i - 1)));
        else renderTabs();
        return true;
    }

    void toggleLock(WebView w) {
        if (w == mainTab) return;                             // thẻ chính không khoá
        if (locked.contains(w)) locked.remove(w); else locked.add(w);
        if (agentTab == w && locked.contains(w)) agentTab = mainTab;
        renderTabs();
    }

    /** Bảo đảm agent đang ở một thẻ KHÔNG khoá (thẻ làm việc của agent); nếu không hợp lệ → về thẻ chính. */
    void ensureAgentTab() {
        if (agentTab == null || !tabs.contains(agentTab) || locked.contains(agentTab)) agentTab = mainTab;
        if (web != agentTab) setActive(agentTab);
    }

    /** Số thẻ = vị trí trên thanh thẻ (1 = thẻ chính bên trái), giống hệt số hiện trên giao diện. */
    WebView byLabel(int n) { return n >= 1 && n <= tabs.size() ? tabs.get(n - 1) : null; }
    int labelOf(WebView w) { return tabs.indexOf(w) + 1; }

    /** Thẻ ĐANG HIỂN THỊ có bị khoá không (để che browserState / chặn nút 🐙 hỏi-về-trang). */
    boolean agentBlocked() { return web != null && locked.contains(web); }

    // ── API cho AGENT (gọi trên luồng UI qua BrowserController) ──
    /** Agent mở thẻ mới (KHÔNG khoá), đặt làm thẻ làm việc. null nếu đã đủ 10 thẻ. */
    WebView newAgentTab(String u) {
        WebView w = newTab(u, false);
        if (w != null) agentTab = w;
        return w;
    }
    /** Agent chuyển sang thẻ #n (chỉ thẻ KHÔNG khoá). */
    boolean agentSwitch(int n) {
        WebView w = byLabel(n);
        if (w == null || locked.contains(w)) return false;
        agentTab = w; setActive(w); return true;
    }
    /** Agent đóng thẻ #n (không phải thẻ chính, không phải thẻ khoá). */
    boolean agentClose(int n) {
        WebView w = byLabel(n);
        if (w == null) return false;
        return closeTab(w, true);
    }

    /** Thông tin thẻ cho agent (thẻ khoá: ẩn url/tiêu đề). */
    /** Danh sách thẻ. PHẢI gọi trên luồng giao diện (getTitle/getUrl của WebView chỉ chạy trên luồng UI —
     *  bản cũ gọi từ luồng nền nên lỗi ngay thẻ đầu và trả danh sách rỗng/thiếu). */
    String tabsJson() {
        JSONArray arr = new JSONArray();
        for (WebView w : new java.util.ArrayList<>(tabs)) {
            try {
                JSONObject o = new JSONObject();
                boolean lk = locked.contains(w);
                o.put("label", labelOf(w));
                o.put("locked", lk);
                o.put("main", w == mainTab);
                o.put("active", w == agentTab);
                o.put("shown", w == web);
                String t = "", u = "";
                try { t = w.getTitle() == null ? "" : w.getTitle(); u = w.getUrl() == null ? "" : w.getUrl(); } catch (Exception ignored) {}
                o.put("title", lk ? "(thẻ khoá)" : t);
                o.put("url", lk ? "" : u);
                arr.put(o);
            } catch (Exception ignored) {}
        }
        return arr.toString();
    }

    private void renderTabs() {
        act.main.post(() -> {
            tabStrip.removeAllViews();
            boolean dark = act.dark;
            int accent = dark ? 0xFFD97757 : 0xFFC96442, text = dark ? 0xFFF5F4EF : 0xFF141413, text2 = dark ? 0xFFC2C0B6 : 0xFF3D3D3A,
                muted = dark ? 0xFF9C9A92 : 0xFF73726C, line = dark ? 0xFF3E3D39 : 0xFFE6E3D8, surface = dark ? 0xFF30302E : 0xFFFFFFFF;
            for (int i = 0; i < tabs.size(); i++) {
                final WebView w = tabs.get(i);
                boolean on = (w == web), lk = locked.contains(w), main = (w == mainTab);
                LinearLayout chip = new LinearLayout(act);
                chip.setOrientation(HORIZONTAL);
                chip.setGravity(Gravity.CENTER_VERTICAL);
                chip.setPadding(act.dp(5), 0, act.dp(main ? 12 : 6), 0);
                GradientDrawable cbg = new GradientDrawable();
                cbg.setCornerRadius(act.dp(15));
                cbg.setColor(on ? surface : 0x00000000);
                cbg.setStroke(act.dp(1), on ? (lk ? accent : line) : (lk ? (accent & 0x66FFFFFF) : 0x00000000));
                chip.setBackground(cbg);
                chip.setOnClickListener(v -> setActive(w));
                // GÓC TRÁI: khoá / mở khoá (thẻ riêng tư: agent không đọc được) — đặt xa nút ✕ ở góc phải để không bấm nhầm
                if (!main) {
                    TextView lock = new TextView(act);
                    lock.setText(lk ? "🔒" : "🔓");
                    lock.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    lock.setGravity(Gravity.CENTER);
                    lock.setAlpha(lk ? 1f : 0.6f);
                    lock.setOnClickListener(v -> toggleLock(w));
                    LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(act.dp(26), act.dp(30));
                    llp.setMargins(0, 0, act.dp(2), 0);
                    chip.addView(lock, llp);
                }
                // SỐ THẺ trong ô tròn (agent dùng đúng số này)
                TextView no = new TextView(act);
                no.setText(String.valueOf(i + 1));
                no.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                no.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
                no.setGravity(Gravity.CENTER);
                no.setTextColor(on ? 0xFFFFFFFF : muted);
                GradientDrawable nbg = new GradientDrawable();
                nbg.setShape(GradientDrawable.OVAL);
                nbg.setColor(on ? accent : (dark ? 0xFF3A3935 : 0xFFE9E6DD));
                no.setBackground(nbg);
                chip.addView(no, new LinearLayout.LayoutParams(act.dp(20), act.dp(20)));
                // tiêu đề (chạm = chuyển thẻ)
                TextView t = new TextView(act);
                String ti = main ? "Agent" : (lk ? I18n.t("Riêng tư") : (w.getTitle() == null || w.getTitle().isEmpty() || "about:blank".equals(w.getTitle()) ? I18n.t("Thẻ mới") : w.getTitle()));
                if (ti.length() > 16) ti = ti.substring(0, 16) + "…";
                t.setText(ti);
                t.setSingleLine(true);
                t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                t.setTextColor(on ? text : text2);
                if (on) t.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
                t.setPadding(act.dp(7), 0, act.dp(4), 0);
                t.setOnClickListener(v -> setActive(w));
                chip.addView(t);
                if (!main) {
                    TextView x = new TextView(act);
                    x.setText("✕");
                    x.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    x.setTextColor(muted);
                    x.setGravity(Gravity.CENTER);
                    x.setPadding(act.dp(10), act.dp(6), act.dp(4), act.dp(6));
                    x.setOnClickListener(v -> closeTab(w, false));
                    chip.addView(x);
                }
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, act.dp(30));
                clp.setMargins(act.dp(i == 0 ? 8 : 3), 0, act.dp(3), 0);
                tabStrip.addView(chip, clp);
            }
            if (tabs.size() < MAX_TABS) {
                TextView add = new TextView(act);
                add.setText("+");
                add.setGravity(Gravity.CENTER);
                add.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
                add.setTextColor(text2);
                GradientDrawable abg = new GradientDrawable();
                abg.setShape(GradientDrawable.OVAL);
                abg.setColor(dark ? 0xFF30302E : 0xFFF3F1EA);
                add.setBackground(abg);
                add.setOnClickListener(v -> newTab("about:blank", true));   // người dùng tạo → KHOÁ sẵn
                LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(act.dp(30), act.dp(30));
                alp.setMargins(act.dp(4), 0, act.dp(10), 0);
                tabStrip.addView(add, alp);
            }
        });
    }

    private void nav(int dir) {
        if (dir < 0 && web.canGoBack()) web.goBack();
        else if (dir > 0 && web.canGoForward()) web.goForward();
        else if (dir == 0) web.reload();
    }

    private TextView button(String label, OnClickListener l) {
        TextView b = new TextView(act);
        b.setText(label);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        buttons.add(b);
        b.setGravity(Gravity.CENTER);
        b.setOnClickListener(l);
        TypedValue tv = new TypedValue();
        act.getTheme().resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, tv, true);
        b.setBackgroundResource(tv.resourceId);
        b.setLayoutParams(new LayoutParams(act.dp(34), act.dp(38)));
        return b;
    }

    void applyTheme(boolean dark) {
        int bg = dark ? 0xFF262624 : 0xFFFAF9F5;   // cùng màu nền với app (--bg)
        setBackgroundColor(bg);
        bar.setBackgroundColor(bg);
        tabScroll.setBackgroundColor(bg);
        urlBg.setColor(dark ? 0xFF1F1E1D : 0xFFF3F1EA);   // --bg2
        urlBg.setStroke(act.dp(1), dark ? 0xFF3E3D39 : 0xFFE6E3D8);   // --line
        url.setTextColor(dark ? 0xFFF5F4EF : 0xFF141413);
        url.setHintTextColor(dark ? 0xFF9C9A92 : 0xFF73726C);
        for (TextView b : buttons) b.setTextColor(dark ? 0xFFC2C0B6 : 0xFF3D3D3A);
        renderTabs();
    }

    /** Ô địa chỉ khi không gõ: chỉ tên trang + đường dẫn ngắn (bỏ https://, www.), giống thanh địa chỉ của trình duyệt điện thoại. */
    void showUrl(String u) {
        if (url.hasFocus()) return;
        url.setText(shortUrl(u));
    }
    static String shortUrl(String u) {
        if (u == null || u.isEmpty() || "about:blank".equals(u)) return "";
        if (u.startsWith("data:")) return "data:…";
        String s = u.replaceFirst("^https?://", "").replaceFirst("^www\\.", "");
        if (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s.length() > 60 ? s.substring(0, 60) + "…" : s;
    }

    void setModeIcon(String mode) { modeBtn.setText("full".equals(mode) ? "⤡" : "⤢"); }

    void closeByUser() { act.userHidBrowser(); }

    void showAgentBanner() {
        banner.setVisibility(VISIBLE);
        removeCallbacks(hideBanner);
        postDelayed(hideBanner, 4000);
    }

    void load(String u) { ensureLaidOut(); web.loadUrl(u); }

    void eval(String expression, ValueCallback<String> cb) { evalOn(web, expression, cb); }
    /** Chạy JS của agent trên một thẻ cụ thể (vd đọc thẻ khác mà không chuyển thẻ đang hiện). */
    void evalOn(WebView w, String expression, ValueCallback<String> cb) {
        ensureLaidOut(w);
        w.evaluateJavascript(BrowserFiles.PAGE_HOOK + "\n" + agentJs + "\n;" + expression, cb);
    }

    void ensureLaidOut() { ensureLaidOut(web); }
    void ensureLaidOut(WebView web) {
        if (web.getWidth() > 0 && web.getHeight() > 0) return;
        int tw = (act.rootView != null && act.rootView.getWidth() > 0) ? act.rootView.getWidth() : getWidth();
        int th = (act.rootView != null && act.rootView.getHeight() > 0) ? act.rootView.getHeight() : getHeight();
        if (tw <= 0) tw = getResources().getDisplayMetrics().widthPixels;
        if (th <= 0) th = getResources().getDisplayMetrics().heightPixels;
        web.measure(View.MeasureSpec.makeMeasureSpec(tw, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(th, View.MeasureSpec.EXACTLY));
        web.layout(0, 0, tw, th);
    }

    void screenshot(ValueCallback<String> cb) {
        int tw = (act.rootView != null && act.rootView.getWidth() > 0) ? act.rootView.getWidth() : getWidth();
        int th = (act.rootView != null && act.rootView.getHeight() > 0) ? act.rootView.getHeight() : getHeight();
        if (tw <= 0) tw = getResources().getDisplayMetrics().widthPixels;
        if (th <= 0) th = getResources().getDisplayMetrics().heightPixels;
        final int fw = tw, fh = th;
        final boolean restore = !"full".equals(act.browserMode);
        web.measure(View.MeasureSpec.makeMeasureSpec(fw, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(fh, View.MeasureSpec.EXACTLY));
        web.layout(0, 0, fw, fh);
        act.main.postDelayed(() -> {
            cb.onReceiveValue(drawWeb());
            if (restore && act.rootView != null) act.rootView.requestLayout();
        }, 350);
    }

    private String drawWeb() {
        int w = Math.max(1, web.getWidth()), h = Math.max(1, web.getHeight());
        Bitmap bm = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        web.draw(new Canvas(bm));
        return encode(bm);
    }

    private static String encode(Bitmap bm) {
        Bitmap out = bm;
        if (bm.getWidth() > 720) {
            int nh = Math.round(bm.getHeight() * (720f / bm.getWidth()));
            out = Bitmap.createScaledBitmap(bm, 720, nh, true);
        }
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        out.compress(Bitmap.CompressFormat.JPEG, 65, bos);
        return out.getWidth() + "x" + out.getHeight() + ":" + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
    }

    static String normalize(String s) {
        s = s == null ? "" : s.trim();
        if (s.isEmpty()) return "about:blank";
        if (s.matches("^[a-zA-Z][a-zA-Z0-9+.-]*:.*") && !s.matches("^[^/]+:\\d+.*")) return s;
        if (!s.contains(" ") && (s.contains(".") || s.startsWith("localhost")) ) {
            return (s.startsWith("localhost") || s.startsWith("127.") ? "http://" : "https://") + s;
        }
        try {
            return "https://www.google.com/search?q=" + URLEncoder.encode(s, "UTF-8");
        } catch (Exception e) {
            return "https://www.google.com/search?q=" + s;
        }
    }

    static String readAsset(Context c, String path) {
        try (InputStream in = c.getAssets().open(path)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    /** Đổi ngôn ngữ giao diện: cập nhật chữ cố định. */
    void relabel() {
        try { url.setHint(I18n.t("Tìm kiếm hoặc nhập địa chỉ")); } catch (Exception ignored) { }
        try { banner.setText("🐙  " + I18n.t("Octopus đang dùng trình duyệt")); } catch (Exception ignored) { }
    }
}
