package io.octopus.mobile;

import android.content.Context;
import android.os.Build;
import android.os.Environment;
import android.system.Os;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

/**
 * Linux tích hợp ngay trong app (thay cho Termux bên ngoài): Alpine Linux minirootfs chạy dưới PRoot.
 * proot + loader + libtalloc được đóng gói trong APK dưới dạng thư viện gốc (lib/<abi>/lib*.so) nên chạy được
 * từ nativeLibraryDir; rootfs được tải về files/linux/rootfs ở lần đầu.
 */
class LinuxEnv {
    interface Progress {
        void on(String stage, int pct, String msg);
    }

    static class Result {
        String stdout = "", stderr = "";
        int exitCode = -1;
        boolean timedOut, truncated, cancelled;
        long stdoutLen, stderrLen;

        JSONObject json() {
            JSONObject o = new JSONObject();
            try {
                o.put("stdout", stdout);
                o.put("stderr", stderr);
                o.put("exitCode", exitCode);
                o.put("timedOut", timedOut);
                o.put("truncated", truncated);
                o.put("cancelled", cancelled);
            } catch (Exception ignored) {
            }
            return o;
        }
    }

    static final String[] MIRRORS = {
            "https://dl-cdn.alpinelinux.org/alpine/",
            "https://mirrors.tuna.tsinghua.edu.cn/alpine/",
            "https://mirror.leaseweb.com/alpine/",
    };
    /** Thư mục Android gắn vào Linux (như proot-distro) để chạy được lệnh Android: ping, getprop, am, pm, cmd, settings… */
    static final String[] ANDROID_BINDS = {"/system", "/apex", "/vendor", "/product", "/system_ext", "/odm",
            "/linkerconfig/ld.config.txt", "/linkerconfig/com.android.art/ld.config.txt", "/data/dalvik-cache", "/data/app", "/plat_property_contexts", "/property_contexts"};
    /** Biến môi trường Android cần cho app_process (am/pm/cmd/settings). */
    static final String[] ANDROID_ENV = {"ANDROID_ROOT", "ANDROID_DATA", "ANDROID_ART_ROOT", "ANDROID_I18N_ROOT", "ANDROID_TZDATA_ROOT",
            "ANDROID_RUNTIME_ROOT", "BOOTCLASSPATH", "DEX2OATBOOTCLASSPATH", "SYSTEMSERVERCLASSPATH", "ANDROID_STORAGE", "EXTERNAL_STORAGE", "ANDROID_ASSETS"};
    /*
     * App Android (kể cả Termux) không có CAP_NET_RAW → không mở được raw socket.
     * Termux chạy với uid thường nên nmap/ping tự chuyển sang chế độ không đặc quyền.
     * Linux trong app chạy "root giả" (proot -0) nên nmap/ping tưởng mình là root, mở raw socket → "Operation not permitted".
     * Sửa: NMAP_UNPRIVILEGED=1 (nmap dùng TCP connect như trên Termux) + ping đi qua /system/bin/ping của Android.
     */
    static final String PING_SHIM = "#!/bin/sh\n# Octopus: app Android không mở được raw socket, nên dùng ping của Android (giống Termux)\n"
            + "if [ -x /system/bin/ping ]; then exec /system/bin/ping \"$@\"; fi\nexec /bin/busybox ping \"$@\"\n";
    static final String PING6_SHIM = "#!/bin/sh\nif [ -x /system/bin/ping6 ]; then exec /system/bin/ping6 \"$@\"; fi\nexec /bin/busybox ping6 \"$@\"\n";
    private volatile boolean shimsOk;

    /** Ghi các lệnh trung gian (ping…) vào /usr/local/bin — chạy mỗi lần mở app để bản cài cũ cũng được sửa. */
    void ensureShims() {
        if (shimsOk || !new File(rootfs, "bin").exists()) return;
        try {
            File bin = new File(rootfs, "usr/local/bin");
            bin.mkdirs();
            File p = new File(bin, "ping"), p6 = new File(bin, "ping6");
            write(p, PING_SHIM);
            write(p6, PING6_SHIM);
            Os.chmod(p.getPath(), 0755);
            Os.chmod(p6.getPath(), 0755);
            // nơi để các "chương trình/driver" agent tự tạo (tự mở rộng), nằm trên PATH và giữ qua các đoạn chat
            new File(rootfs, "root/.local/bin").mkdirs();
            new File(rootfs, "root/bin").mkdirs();
            write(new File(rootfs, "etc/profile.d/octopus.sh"), "export PS1='\\w \\$ '\nexport LANG=C.UTF-8\nexport NMAP_UNPRIVILEGED=1\n");
            shimsOk = true;
        } catch (Exception ignored) {
        }
    }

    static final String BASE_PKGS = "bash coreutils curl ca-certificates grep sed gawk findutils tar xz less file";

    final Context ctx;
    final File base, rootfs, ptmp, libdir;
    final String nativeDir;
    volatile boolean installing;
    volatile String lastProgress = "";

    LinuxEnv(Context c) {
        ctx = c;
        base = new File(c.getFilesDir(), "linux");
        rootfs = new File(base, "rootfs");
        ptmp = new File(base, "ptmp");
        libdir = new File(base, "lib");
        nativeDir = c.getApplicationInfo().nativeLibraryDir;
    }

    static String abi() {
        return Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "";
    }

    static String alpineArch() {
        for (String a : Build.SUPPORTED_ABIS) {
            switch (a) {
                case "arm64-v8a": return "aarch64";
                case "armeabi-v7a": return "armv7";
                case "x86_64": return "x86_64";
                case "x86": return "x86";
            }
        }
        return "aarch64";
    }

    File proot() {
        return new File(nativeDir, "libproot.so");
    }

    boolean installed() {
        return new File(rootfs, ".octopus-ready").exists();
    }

    String shell() {
        return new File(rootfs, "bin/bash").exists() || new File(rootfs, "usr/bin/bash").exists() ? "/bin/bash" : "/bin/sh";
    }

    boolean storageGranted() {
        if (Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager()) return true;
        return ctx.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    JSONObject status() {
        JSONObject o = new JSONObject();
        try {
            o.put("installed", installed());
            o.put("installing", installing);
            o.put("progress", lastProgress);
            o.put("proot", proot().exists());
            o.put("abi", abi());
            o.put("arch", alpineArch());
            o.put("home", "/root");
            o.put("shell", installed() ? shell() : "");
            o.put("release", readText(new File(rootfs, "etc/alpine-release")).trim());
            o.put("storage", storageGranted());
        } catch (Exception ignored) {
        }
        return o;
    }

    // ── cài đặt ─────────────────────────────────────────────────────────
    synchronized void install(Progress p) throws Exception {
        installing = true;
        Progress pr = (s, pct, m) -> { lastProgress = m; p.on(s, pct, m); };
        try {
            if (!proot().exists()) throw new Exception("APK thiếu proot cho kiến trúc " + abi() + " (" + nativeDir + ")");
            String arch = alpineArch();
            pr.on("meta", 2, "Đang tìm bản Alpine Linux mới nhất cho " + arch + "…");
            String mirror = null, file = null, sha = null, ver = null;
            Exception last = null;
            for (int round = 0; round < 4 && file == null; round++) {
              if (round > 0) {
                  pr.on("meta", 2, "Chưa kết nối được máy chủ, thử lại (" + round + "/3)…");
                  Thread.sleep(4000L * round);
              }
              for (String m : MIRRORS) {
                try {
                    String yaml = new String(get(m + "latest-stable/releases/" + arch + "/latest-releases.yaml", null, 0, 0, pr), StandardCharsets.UTF_8);
                    for (String block : yaml.split("\n-")) {
                        if (!block.contains("flavor: alpine-minirootfs")) continue;
                        file = field(block, "file");
                        sha = field(block, "sha256");
                        ver = field(block, "version");
                    }
                    if (file != null) { mirror = m; break; }
                } catch (Exception e) {
                    last = e;
                }
              }
            }
            if (file == null) throw new Exception("Không tải được danh sách bản Alpine: " + (last == null ? "?" : last.getMessage()));

            base.mkdirs();
            File tgz = new File(base, "rootfs.tar.gz");
            pr.on("download", 5, "Đang tải Alpine Linux " + ver + "…");
            byte[] data = get(mirror + "latest-stable/releases/" + arch + "/" + file, tgz, 5, 55, pr);
            String got = sha256(tgz);
            if (sha != null && !sha.equalsIgnoreCase(got)) throw new Exception("Sai mã băm SHA-256 của rootfs — thử lại sau");

            pr.on("extract", 60, "Đang giải nén hệ thống file…");
            deleteRecursive(rootfs);
            rootfs.mkdirs();
            extractTarGz(tgz, rootfs);
            //noinspection ResultOfMethodCallIgnored
            tgz.delete();

            pr.on("config", 75, "Đang cấu hình…");
            write(new File(rootfs, "etc/resolv.conf"), "nameserver 8.8.8.8\nnameserver 1.1.1.1\n");
            write(new File(rootfs, "etc/hosts"), "127.0.0.1 localhost\n::1 localhost ip6-localhost\n");
            write(new File(rootfs, "etc/profile.d/octopus.sh"), "export PS1='\\w \\$ '\nexport LANG=C.UTF-8\n");
            new File(rootfs, "root").mkdirs();
            new File(rootfs, "sdcard").mkdirs();
            new File(rootfs, "tmp").mkdirs();
            Os.chmod(new File(rootfs, "tmp").getPath(), 01777);
            prepareLibs();

            // PROBE: lần chạy proot ĐẦU TIÊN. Nếu môi trường chặn ptrace (hay gặp ở máy ảo lồng nhau
            // như VPhoneGaGa), proot sẽ TREO — probe ngắn giúp báo lỗi rõ thay vì đứng im 15 phút ở bước apk.
            pr.on("probe", 78, "Đang kiểm tra môi trường chạy (proot/ptrace)…");
            Result probe = exec("echo __octo_proot_ok__", new String[0], "/root", 30, "probe");
            if (probe.exitCode != 0 || probe.stdout == null || !probe.stdout.contains("__octo_proot_ok__")) {
                throw new Exception("Môi trường này không chạy được proot (cần ptrace). Thường gặp trên máy ảo lồng nhau như VPhoneGaGa — Linux tích hợp chỉ chạy trên Android thật hoặc máy ảo cho phép ptrace. Chi tiết: " + tail((probe.stderr == null ? "" : probe.stderr) + (probe.stdout == null ? "" : probe.stdout), 200));
            }

            pr.on("pkgs", 80, "Đang cài bash, coreutils, curl… (cần mạng)");
            // timeout ngắn hơn (4 phút): nếu mạng trong proot treo thì rơi về busybox nhanh, không đứng im quá lâu
            Result r = exec("apk update && apk add --no-cache " + BASE_PKGS, new String[0], "/root", 240, "install");
            if (r.exitCode != 0) {
                pr.on("pkgs", 95, "Dùng busybox (không cài được gói phụ — vẫn dùng được terminal): " + tail(r.stderr + r.stdout, 240));
            }
            write(new File(rootfs, ".octopus-ready"), ver + "\n");
            pr.on("done", 100, "Đã cài Alpine Linux " + ver);
        } finally {
            installing = false;
        }
    }

    void prepareLibs() throws IOException {
        libdir.mkdirs();
        ptmp.mkdirs();
        File talloc = new File(nativeDir, "libtalloc.so");
        if (talloc.exists()) copy(talloc, new File(libdir, "libtalloc.so.2"));
    }

    void reset() {
        deleteRecursive(base);
    }

    // ── chạy lệnh ───────────────────────────────────────────────────────
    List<String> command(String script, String[] args, String cwd) {
        List<String> c = new ArrayList<>(Arrays.asList(proot().getPath(), "--kill-on-exit", "--link2symlink", "-0",
                "-r", rootfs.getPath(), "-b", "/dev", "-b", "/proc", "-b", "/sys", "-b", "/dev/urandom:/dev/random"));
        for (String d : ANDROID_BINDS) {
            File f = new File(d);   // chỉ gắn thứ app đọc/duyệt được, nếu không proot in cảnh báo ở mọi lệnh
            if (f.exists() && (f.isDirectory() ? f.canExecute() : f.canRead())) { c.add("-b"); c.add(d); }
        }
        if (storageGranted() && new File("/storage/emulated/0").canRead()) {
            c.add("-b");
            c.add("/storage/emulated/0:/sdcard");
        }
        c.add("-w");
        c.add(cwd == null || cwd.isEmpty() ? "/root" : cwd);
        String sh = shell();
        c.addAll(Arrays.asList("/usr/bin/env", "-i", "HOME=/root", "USER=root", "LOGNAME=root", "LANG=C.UTF-8", "TERM=xterm-256color", "TMPDIR=/tmp",
                // /system/bin ở CUỐI PATH: lệnh Alpine được ưu tiên, lệnh chỉ Android có (am, pm, cmd, getprop, settings…) vẫn gọi được
                "PATH=/root/apps/bin:/root/.local/bin:/root/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/system/bin", "OCTO_SH=" + sh,
                // bản 232: công cụ / SDK / cache tải về nằm gọn trong /root/apps; tệp làm việc nằm trong /root/work
                "XDG_CACHE_HOME=/root/apps/cache", "GRADLE_USER_HOME=/root/apps/gradle", "ANDROID_HOME=/root/apps/android-sdk", "ANDROID_SDK_ROOT=/root/apps/android-sdk",
                "ANDROID_USER_HOME=/root/apps/android", "npm_config_cache=/root/apps/cache/npm", "CARGO_HOME=/root/apps/cargo", "RUSTUP_HOME=/root/apps/rustup", "GOPATH=/root/apps/go",
                "NMAP_UNPRIVILEGED=1", "ANDROID_DEVICE=" + Build.MANUFACTURER + " " + Build.MODEL));
        for (String k : ANDROID_ENV) {
            String v = System.getenv(k);
            if (v != null && !v.isEmpty()) c.add(k + "=" + v);
        }
        c.addAll(Arrays.asList(sh, "-c", script, "octopus"));
        c.addAll(Arrays.asList(args));
        return c;
    }

    Result exec(String script, String[] args, String cwd, int timeoutSec, String id) {
        return exec(script, args, cwd, timeoutSec, id, null);
    }

    Result exec(String script, String[] args, String cwd, int timeoutSec, String id, String stdin) {
        Result r = new Result();
        if (!new File(rootfs, "bin").exists()) {
            r.stderr = "Môi trường Linux chưa được cài. Vào Cài đặt › Linux để cài.";
            r.exitCode = 127;
            return r;
        }
        try {
            prepareLibs();
            ensureShims();
            Map<String, String> env = new java.util.HashMap<>();
            env.put("PROOT_TMP_DIR", ptmp.getPath());
            // Bỏ tối ưu seccomp của proot: trên máy ảo lồng nhau (VPhoneGaGa) seccomp thường hỏng khiến proot TREO;
            // tắt đi, proot dùng ptrace thuần — chậm hơn chút nhưng chạy được ở những môi trường này.
            env.put("PROOT_NO_SECCOMP", "1");
            env.put("PROOT_LOADER", new File(nativeDir, "libproot-loader.so").getPath());
            File l32 = new File(nativeDir, "libproot-loader32.so");
            if (l32.exists()) env.put("PROOT_LOADER_32", l32.getPath());
            env.put("LD_LIBRARY_PATH", libdir.getPath() + ":" + nativeDir);
            env.put("PATH", "/system/bin");
            env.put("HOME", base.getPath());
            return ProcRunner.run(command(script, args, cwd), env, base, timeoutSec, id, stdin);
        } catch (Exception e) {
            r.stderr = "Không chạy được proot: " + e;
            r.exitCode = 126;
        }
        return r;
    }

    void cancel(String id) {
        ProcRunner.cancel(id);
    }

    // ── tải & giải nén ──────────────────────────────────────────────────
    private static String field(String block, String key) {
        Matcher m = Pattern.compile("(?m)^\\s*" + key + ":\\s*(\\S+)").matcher(block);
        return m.find() ? m.group(1) : null;
    }

    /** Tải URL; nếu dest != null thì ghi ra file và báo tiến độ trong [p0, p1]. */
    private static byte[] get(String url, File dest, int p0, int p1, Progress pr) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(60000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "Octopus-Android");
        int code = c.getResponseCode();
        if (code != 200) throw new IOException("HTTP " + code + " " + url);
        long len = c.getContentLength();
        try (InputStream in = new BufferedInputStream(c.getInputStream());
             OutputStream out = dest != null ? new FileOutputStream(dest) : new ByteArrayOutputStream()) {
            byte[] b = new byte[65536];
            long got = 0, lastT = 0;
            int n;
            while ((n = in.read(b)) > 0) {
                out.write(b, 0, n);
                got += n;
                long t = System.currentTimeMillis();
                if (dest != null && len > 0 && t - lastT > 300) {
                    lastT = t;
                    pr.on("download", (int) (p0 + (p1 - p0) * got / len), String.format("Đang tải Alpine Linux… %.1f / %.1f MB", got / 1e6, len / 1e6));
                }
            }
            return dest == null ? ((ByteArrayOutputStream) out).toByteArray() : null;
        } finally {
            c.disconnect();
        }
    }

    private static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] b = new byte[65536];
            int n;
            while ((n = in.read(b)) > 0) md.update(b, 0, n);
        }
        StringBuilder sb = new StringBuilder();
        for (byte x : md.digest()) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    /** Trình đọc tar tối giản (ustar + GNU longname + pax path/linkpath). */
    static void extractTarGz(File tgz, File dest) throws Exception {
        try (InputStream in = new BufferedInputStream(new GZIPInputStream(new FileInputStream(tgz), 65536), 65536)) {
            byte[] hdr = new byte[512];
            String longName = null, longLink = null;
            List<String[]> hardlinks = new ArrayList<>();
            while (true) {
                if (!readFully(in, hdr)) break;
                boolean zero = true;
                for (byte x : hdr) if (x != 0) { zero = false; break; }
                if (zero) break;
                String name = cstr(hdr, 0, 100);
                String prefix = cstr(hdr, 345, 155);
                if (!prefix.isEmpty()) name = prefix + "/" + name;
                int mode = (int) octal(hdr, 100, 8);
                long size = octal(hdr, 124, 12);
                char type = (char) hdr[156];
                String link = cstr(hdr, 157, 100);
                if (type == 'L' || type == 'K' || type == 'x' || type == 'g') {
                    byte[] d = readBytes(in, size);
                    skipPad(in, size);
                    if (type == 'L') longName = cstr(d, 0, d.length);
                    else if (type == 'K') longLink = cstr(d, 0, d.length);
                    else if (type == 'x') {
                        String pax = new String(d, StandardCharsets.UTF_8);
                        for (String line : pax.split("\n")) {
                            int sp = line.indexOf(' ');
                            if (sp < 0) continue;
                            String kv = line.substring(sp + 1);
                            if (kv.startsWith("path=")) longName = kv.substring(5);
                            if (kv.startsWith("linkpath=")) longLink = kv.substring(9);
                        }
                    }
                    continue;
                }
                if (longName != null) { name = longName; longName = null; }
                if (longLink != null) { link = longLink; longLink = null; }
                while (name.startsWith("./")) name = name.substring(2);
                if (name.isEmpty() || name.equals(".")) { skip(in, size); skipPad(in, size); continue; }
                if (name.startsWith("/") || ("/" + name + "/").contains("/../")) throw new IOException("Đường dẫn không hợp lệ trong tar: " + name);
                File f = new File(dest, name);
                File parent = f.getParentFile();
                if (parent != null) parent.mkdirs();
                switch (type) {
                    case '5':
                        f.mkdirs();
                        Os.chmod(f.getPath(), mode & 07777);
                        break;
                    case '2':
                        if (f.exists() || isSymlink(f)) f.delete();
                        Os.symlink(link, f.getPath());
                        break;
                    case '1':
                        hardlinks.add(new String[]{name, link});
                        break;
                    case '0':
                    case '\0':
                    case '7': {
                        if (isSymlink(f)) f.delete();
                        try (OutputStream o = new FileOutputStream(f)) {
                            byte[] b = new byte[65536];
                            long left = size;
                            while (left > 0) {
                                int n = in.read(b, 0, (int) Math.min(b.length, left));
                                if (n < 0) throw new IOException("tar bị cắt cụt");
                                o.write(b, 0, n);
                                left -= n;
                            }
                        }
                        Os.chmod(f.getPath(), mode & 07777);
                        skipPad(in, size);
                        continue;
                    }
                    default:
                        break; // thiết bị, fifo: bỏ qua
                }
                skip(in, size);
                skipPad(in, size);
            }
            for (String[] h : hardlinks) {
                File f = new File(dest, h[0]), target = new File(dest, h[1].replaceFirst("^\\./", ""));
                if (target.exists()) {
                    copy(target, f);
                    Os.chmod(f.getPath(), Os.stat(target.getPath()).st_mode & 07777);
                }
            }
        }
    }

    private static boolean isSymlink(File f) {
        try {
            return android.system.OsConstants.S_ISLNK(Os.lstat(f.getPath()).st_mode);
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean readFully(InputStream in, byte[] b) throws IOException {
        int off = 0;
        while (off < b.length) {
            int n = in.read(b, off, b.length - off);
            if (n < 0) return false;
            off += n;
        }
        return true;
    }

    private static byte[] readBytes(InputStream in, long size) throws IOException {
        byte[] b = new byte[(int) size];
        if (!readFully(in, b)) throw new IOException("tar bị cắt cụt");
        return b;
    }

    private static void skip(InputStream in, long n) throws IOException {
        while (n > 0) {
            long s = in.skip(n);
            if (s <= 0) {
                if (in.read() < 0) return;
                s = 1;
            }
            n -= s;
        }
    }

    private static void skipPad(InputStream in, long size) throws IOException {
        long pad = (512 - (size % 512)) % 512;
        skip(in, pad);
    }

    private static String cstr(byte[] b, int off, int len) {
        int end = off;
        while (end < off + len && end < b.length && b[end] != 0) end++;
        return new String(b, off, end - off, StandardCharsets.UTF_8);
    }

    private static long octal(byte[] b, int off, int len) {
        if ((b[off] & 0x80) != 0) { // base-256
            long v = 0;
            for (int i = off + 1; i < off + len; i++) v = (v << 8) | (b[i] & 0xff);
            return v;
        }
        String s = cstr(b, off, len).trim();
        return s.isEmpty() ? 0 : Long.parseLong(s, 8);
    }

    // ── tiện ích file ───────────────────────────────────────────────────
    static void write(File f, String s) throws IOException {
        File p = f.getParentFile();
        if (p != null) p.mkdirs();
        if (isSymlink(f)) f.delete();
        try (OutputStream o = new FileOutputStream(f)) {
            o.write(s.getBytes(StandardCharsets.UTF_8));
        }
    }

    static String readText(File f) {
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return b.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    static void copy(File a, File b) throws IOException {
        try (InputStream in = new FileInputStream(a); OutputStream o = new FileOutputStream(b)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        }
    }

    static void deleteRecursive(File f) {
        if (f == null) return;
        if (!isSymlink(f)) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    static long du(File f) {
        if (isSymlink(f)) return 0;
        if (f.isFile()) return f.length();
        long s = 0;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) s += du(k);
        return s;
    }

    static String tail(String s, int n) {
        return s.length() <= n ? s : s.substring(s.length() - n);
    }
}
