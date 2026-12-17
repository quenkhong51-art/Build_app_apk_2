package io.octopus.mobile;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/**
 * Chữ giao diện của phần Android (thông báo, bong bóng nổi, trình duyệt, hộp thoại).
 * Bảng dịch do giao diện web gửi sang (JsBridge.setI18n) theo ngôn ngữ người dùng chọn, được lưu lại để
 * các dịch vụ chạy nền (thông báo lịch hẹn, giữ app sống…) dùng đúng ngôn ngữ cả khi giao diện web chưa mở.
 * Chữ gốc trong mã là tiếng Việt; không có bản dịch thì giữ nguyên.
 */
final class I18n {
    private static final String PREF = "octo_i18n";
    private static volatile Map<String, String> map = new HashMap<>();
    private static volatile boolean loaded = false;
    static volatile String lang = "vi";

    private I18n() {}

    static void ensure(Context c) {
        if (loaded || c == null) return;
        try {
            SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
            parse(p.getString("lang", "vi"), p.getString("map", "{}"));
        } catch (Exception ignored) {
        }
        loaded = true;
    }

    static void set(Context c, String lng, String json) {
        parse(lng, json);
        loaded = true;
        try {
            c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
                    .putString("lang", lng == null ? "vi" : lng).putString("map", json == null ? "{}" : json).apply();
        } catch (Exception ignored) {
        }
    }

    private static void parse(String lng, String json) {
        Map<String, String> m = new HashMap<>();
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            Iterator<String> it = o.keys();
            while (it.hasNext()) { String k = it.next(); m.put(k, o.optString(k, k)); }
        } catch (Exception ignored) {
        }
        map = m;
        lang = lng == null ? "vi" : lng;
    }

    /** Dịch một câu gốc tiếng Việt; không có thì trả lại nguyên văn. */
    static String t(String s) {
        if (s == null) return null;
        Map<String, String> m = map;
        if (m.isEmpty()) return s;
        String k = s.trim(), v = m.get(k);
        if (v == null) return s;
        int a = s.indexOf(k);
        return s.substring(0, a) + v + s.substring(a + k.length());
    }

    /** Câu có một chỗ thay đổi: key dạng "… {} …". */
    static String f(String key, Object... vals) {
        String tpl = t(key);
        StringBuilder sb = new StringBuilder();
        int i = 0, from = 0, at;
        while ((at = tpl.indexOf("{}", from)) >= 0) {
            sb.append(tpl, from, at).append(i < vals.length ? String.valueOf(vals[i]) : "");
            i++; from = at + 2;
        }
        return sb.append(tpl.substring(from)).toString();
    }
}
