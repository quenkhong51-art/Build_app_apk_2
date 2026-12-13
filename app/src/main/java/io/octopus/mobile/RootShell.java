package io.octopus.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Shell Android của máy: chạy lệnh bằng /system/bin/sh (quyền của app) hoặc qua `su` (quyền root, Magisk/KernelSU/APatch).
 * Khác với Linux tích hợp (Alpine trong proot), đây là hệ thống thật: pm, am, cmd, settings, dumpsys, /system, /data…
 */
class RootShell {
    static final String[] SU_PATHS = {"/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su", "/system/sbin/su",
            "/vendor/bin/su", "/debug_ramdisk/su", "/product/bin/su", "/data/local/xbin/su", "/data/local/bin/su"};
    static final String[][] MANAGERS = {{"com.topjohnwu.magisk", "Magisk"}, {"io.github.huskydg.magisk", "Magisk Delta"},
            {"me.weishu.kernelsu", "KernelSU"}, {"com.rifsxd.ksunext", "KernelSU Next"}, {"me.bmax.apatch", "APatch"}, {"eu.chainfire.supersu", "SuperSU"}};

    private final Context ctx;
    private final SharedPreferences prefs;

    RootShell(Context c) {
        ctx = c;
        prefs = c.getSharedPreferences("octopus", Context.MODE_PRIVATE);
    }

    static String findSu() {
        for (String p : SU_PATHS) if (new File(p).exists()) return p;
        String path = System.getenv("PATH");
        if (path != null) for (String d : path.split(":")) {
            File f = new File(d, "su");
            if (f.exists()) return f.getPath();
        }
        return null;
    }

    String manager() {
        PackageManager pm = ctx.getPackageManager();
        for (String[] m : MANAGERS) {
            try {
                pm.getPackageInfo(m[0], 0);
                return m[1];
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    boolean granted() {
        return prefs.getBoolean("root_granted", false);
    }

    JSONObject status() {
        JSONObject o = new JSONObject();
        try {
            String su = findSu();
            String mgr = manager();
            o.put("su", su == null ? "" : su);
            o.put("manager", mgr == null ? "" : mgr);
            o.put("rooted", su != null || mgr != null || android.os.Build.TAGS != null && android.os.Build.TAGS.contains("test-keys"));
            o.put("granted", granted() && su != null);
            o.put("checkedAt", prefs.getLong("root_checked", 0));
            o.put("info", prefs.getString("root_info", ""));
        } catch (Exception ignored) {
        }
        return o;
    }

    /** Xin quyền root: chạy `id` qua su (Magisk sẽ hiện hộp thoại cho phép). */
    JSONObject request() {
        JSONObject o = new JSONObject();
        String su = findSu();
        try {
            if (su == null) {
                o.put("ok", false);
                o.put("error", "Không tìm thấy su — máy chưa root (hoặc trình quản lý root đang ẩn su khỏi app này).");
            } else {
                LinuxEnv.Result r = ProcRunner.run(Arrays.asList(su, "-c", "id; getenforce 2>/dev/null; echo \"kernel $(uname -r)\""), null, null, 60, null, null);
                boolean ok = r.exitCode == 0 && r.stdout.contains("uid=0");
                prefs.edit().putBoolean("root_granted", ok).putLong("root_checked", System.currentTimeMillis())
                        .putString("root_info", r.stdout.trim()).apply();
                o.put("ok", ok);
                o.put("output", (r.stdout + r.stderr).trim());
                if (!ok) o.put("error", r.timedOut ? "Hết thời gian chờ — chưa bấm Cho phép trong hộp thoại root?" : "Root bị từ chối: " + (r.stderr + r.stdout).trim());
            }
        } catch (Exception e) {
            try {
                o.put("ok", false);
                o.put("error", e.toString());
            } catch (Exception ignored) {
            }
        }
        return o;
    }

    void revoke() {
        prefs.edit().putBoolean("root_granted", false).apply();
    }

    /** Trích dẫn an toàn cho sh: 'abc' với ' → '\'' */
    static String q(String s) {
        return "'" + s.replace("'", "'\\''") + "'";
    }

    LinuxEnv.Result exec(String script, String[] args, String cwd, int timeoutSec, String id, String stdin, boolean root) {
        String dir = cwd == null || cwd.isEmpty() ? (root ? "/" : ctx.getFilesDir().getPath()) : cwd;
        StringBuilder inner = new StringBuilder("sh -c ").append(q(script)).append(" octopus");
        for (String a : args) inner.append(' ').append(q(a));
        // timeout bên trong để lệnh root cũng bị dừng (huỷ tiến trình su không chắc dừng được tiến trình con)
        String cmd = "cd " + q(dir) + " 2>/dev/null || cd /; export HOME=" + q(root ? "/data/local/tmp" : ctx.getFilesDir().getPath()) + "; " +
                "if command -v timeout >/dev/null 2>&1; then exec timeout " + Math.max(1, timeoutSec) + " " + inner + "; else exec " + inner + "; fi";
        List<String> c = new ArrayList<>();
        Map<String, String> env = null;
        if (root) {
            String su = findSu();
            if (su == null || !granted()) {
                LinuxEnv.Result r = new LinuxEnv.Result();
                r.exitCode = 126;
                r.stderr = su == null ? "Máy chưa root (không có su)." : "Chưa được cấp quyền root. Vào Cài đặt › Quyền root để cấp.";
                return r;
            }
            c.add(su);
            c.add("-c");
            c.add(cmd);
        } else {
            c.add("/system/bin/sh");
            c.add("-c");
            c.add(cmd);
            env = new HashMap<>(System.getenv());
        }
        return ProcRunner.run(c, env, null, timeoutSec + 10, id, stdin);
    }
}
