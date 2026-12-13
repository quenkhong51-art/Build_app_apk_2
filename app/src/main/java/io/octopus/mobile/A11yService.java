package io.octopus.mobile;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Dịch vụ Trợ năng — cho agent "đọc" cây giao diện và thao tác (chạm/vuốt/gõ/phím toàn cục)
 * trên TOÀN máy mà KHÔNG cần root. Người dùng tự bật trong Cài đặt → Trợ năng.
 * Mọi thao tác chỉ thực hiện khi người dùng đã bật năng lực này trong app (JsBridge kiểm tra).
 */
public class A11yService extends AccessibilityService {
    static volatile A11yService instance;

    @Override public void onServiceConnected() { instance = this; }
    @Override public void onAccessibilityEvent(AccessibilityEvent e) { }
    @Override public void onInterrupt() { }
    @Override public boolean onUnbind(android.content.Intent i) { if (instance == this) instance = null; return super.onUnbind(i); }
    @Override public void onDestroy() { if (instance == this) instance = null; super.onDestroy(); }

    static boolean isOn() { return instance != null; }

    /**
     * Kích thước màn hình THẬT THEO HƯỚNG HIỆN TẠI [w,h], lấy từ CONTEXT của Service (sống) —
     * khác Activity chạy nền (bị đóng băng cấu hình dọc). Trả null nếu chưa bật dịch vụ.
     * Ưu tiên biên cửa sổ đang hiện (chính xác hướng nhất), rồi tới getRealMetrics.
     */
    static int[] realSize() {
        A11yService s = instance;
        if (s == null) return null;
        int mw = 0, mh = 0;
        try {   // biên các cửa sổ đang hiển thị → cạnh phải/dưới lớn nhất = kích thước màn thật theo hướng hiện tại
            java.util.List<android.view.accessibility.AccessibilityWindowInfo> ws = s.getWindows();
            if (ws != null) for (android.view.accessibility.AccessibilityWindowInfo w : ws) {
                if (w == null) continue;
                Rect r = new Rect(); w.getBoundsInScreen(r);
                if (r.right > mw) mw = r.right;
                if (r.bottom > mh) mh = r.bottom;
            }
        } catch (Exception ignored) {}
        try {
            android.util.DisplayMetrics dm = new android.util.DisplayMetrics();
            android.view.WindowManager wm = (android.view.WindowManager) s.getSystemService(WINDOW_SERVICE);
            if (wm != null) {
                wm.getDefaultDisplay().getRealMetrics(dm);
                // Chọn nguồn cho hướng ĐÚNG: nếu biên cửa sổ cho thấy NGANG (w>h) mà metrics lại DỌC → tin biên cửa sổ
                boolean winLand = mw > mh && mw > 0, metLand = dm.widthPixels > dm.heightPixels;
                if (mw > 0 && mh > 0 && winLand != metLand) return new int[]{ mw, mh };
                return new int[]{ dm.widthPixels, dm.heightPixels };
            }
        } catch (Exception ignored) {}
        return (mw > 0 && mh > 0) ? new int[]{ mw, mh } : null;
    }

    /** Cây node rút gọn: các node có chữ / mô tả / bấm được / nhập được, kèm toạ độ màn hình. */
    String dump(int max) {
        JSONObject out = new JSONObject();
        JSONArray nodes = new JSONArray();
        try {
            // Dùng REAL metrics cho khớp hệ quy chiếu với getBoundsInScreen / dispatchGesture / ảnh chụp
            android.util.DisplayMetrics dm = new android.util.DisplayMetrics();
            android.view.WindowManager wm = (android.view.WindowManager) getSystemService(WINDOW_SERVICE);
            if (wm != null) wm.getDefaultDisplay().getRealMetrics(dm); else dm = getResources().getDisplayMetrics();
            out.put("w", dm.widthPixels);
            out.put("h", dm.heightPixels);
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root != null) { collect(root, nodes, max); root.recycle(); }
        } catch (Exception e) {
            try { out.put("error", e.getMessage() == null ? e.toString() : e.getMessage()); } catch (Exception ignored) {}
        }
        try { out.put("nodes", nodes); } catch (Exception ignored) {}
        return out.toString();
    }

    private void collect(AccessibilityNodeInfo n, JSONArray out, int max) {
        if (n == null || out.length() >= max) return;
        try {
            CharSequence tx = n.getText(), cd = n.getContentDescription();
            String text = tx == null ? "" : tx.toString().trim();
            String desc = cd == null ? "" : cd.toString().trim();
            boolean click = n.isClickable(), edit = n.isEditable(), longClick = n.isLongClickable();
            boolean interesting = click || edit || longClick || !text.isEmpty() || !desc.isEmpty();
            if (interesting && n.isVisibleToUser()) {
                Rect r = new Rect(); n.getBoundsInScreen(r);
                if (r.width() > 0 && r.height() > 0) {
                    JSONObject o = new JSONObject();
                    o.put("i", out.length());
                    if (!text.isEmpty()) o.put("text", text.length() > 120 ? text.substring(0, 120) : text);
                    if (!desc.isEmpty()) o.put("desc", desc.length() > 120 ? desc.substring(0, 120) : desc);
                    CharSequence cls = n.getClassName();
                    if (cls != null) o.put("cls", shortCls(cls.toString()));
                    if (click) o.put("click", true);
                    if (edit) o.put("edit", true);
                    o.put("b", new JSONArray().put(r.left).put(r.top).put(r.right).put(r.bottom));
                    out.put(o);
                }
            }
            for (int k = 0; k < n.getChildCount() && out.length() < max; k++) {
                AccessibilityNodeInfo c = n.getChild(k);
                if (c != null) { collect(c, out, max); c.recycle(); }
            }
        } catch (Exception ignored) {}
    }

    private static String shortCls(String c) {
        int d = c.lastIndexOf('.'); return d >= 0 && d < c.length() - 1 ? c.substring(d + 1) : c;
    }

    boolean tap(int x, int y) { return gesture(x, y, x, y, 60); }

    boolean swipe(int x1, int y1, int x2, int y2, int durMs) { return gesture(x1, y1, x2, y2, Math.max(50, durMs)); }

    private boolean gesture(int x1, int y1, int x2, int y2, int durMs) {
        try {
            Path p = new Path(); p.moveTo(x1, y1); p.lineTo(x2, y2);
            GestureDescription g = new GestureDescription.Builder()
                    .addStroke(new GestureDescription.StrokeDescription(p, 0, durMs)).build();
            return dispatchGesture(g, null, null);
        } catch (Exception e) { return false; }
    }

    /** Gõ chữ vào ô đang có tiêu điểm nhập. append=true → nối thêm vào chữ hiện có. */
    boolean typeText(String s, boolean append) {
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root == null) return false;
            AccessibilityNodeInfo f = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (f == null) { root.recycle(); return false; }
            String val = s == null ? "" : s;
            if (append) { CharSequence cur = f.getText(); if (cur != null) val = cur.toString() + val; }
            Bundle b = new Bundle();
            b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, val);
            boolean ok = f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b);
            f.recycle(); root.recycle();
            return ok;
        } catch (Exception e) { return false; }
    }

    boolean global(String action) {
        int a;
        switch (action == null ? "" : action) {
            case "home": a = GLOBAL_ACTION_HOME; break;
            case "recents": a = GLOBAL_ACTION_RECENTS; break;
            case "notifications": a = GLOBAL_ACTION_NOTIFICATIONS; break;
            case "back": default: a = GLOBAL_ACTION_BACK; break;
        }
        try { return performGlobalAction(a); } catch (Exception e) { return false; }
    }
}
